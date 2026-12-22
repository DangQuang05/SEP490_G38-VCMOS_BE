const PdfPrinter = require('pdfmake');
const vfsFonts = require('pdfmake/build/vfs_fonts');
const { isBlank } = require('../validators/medicalRecord.validator');

const VN_OFFSET_MS = 7 * 60 * 60 * 1000; // UTC+7, giờ Việt Nam
const IMAGE_FETCH_TIMEOUT_MS = 5000;
const MAX_PDF_IMAGE_BYTES = 5 * 1024 * 1024;

// Dùng sẵn font Roboto trong pdfmake để hiển thị chuẩn tiếng Việt có dấu
const pdfPrinter = new PdfPrinter({
  Roboto: {
    normal: Buffer.from(vfsFonts.pdfMake.vfs['Roboto-Regular.ttf'], 'base64'),
    bold: Buffer.from(vfsFonts.pdfMake.vfs['Roboto-Medium.ttf'], 'base64'),
    italics: Buffer.from(vfsFonts.pdfMake.vfs['Roboto-Italic.ttf'], 'base64'),
    bolditalics: Buffer.from(vfsFonts.pdfMake.vfs['Roboto-MediumItalic.ttf'], 'base64'),
  },
});

const RECORD_STATUS_LABELS = {
  Draft: 'Bản nháp (Draft)',
  Finalized: 'Đã hoàn tất (Finalized)',
};

const INPATIENT_STATUS_LABELS = {
  Admitted: 'Đang nội trú (Admitted)',
  Discharged: 'Đã xuất viện (Discharged)',
};

const ORDER_STATUS_LABELS = {
  Booked: 'Đã đặt lịch (Booked)',
  CheckedIn: 'Đã tiếp nhận (CheckedIn)',
  InProgress: 'Đang thực hiện (InProgress)',
  WaitOwner: 'Chờ chủ đón / thanh toán (WaitOwner)',
  Done: 'Hoàn tất (Done)',
  Cancelled: 'Đã hủy (Cancelled)',
  Overdue: 'Quá hạn (Overdue)',
};

const SERVICE_STATUS_LABELS = {
  Booked: 'Đã đặt',
  Waiting: 'Đang chờ',
  InProgress: 'Đang thực hiện',
  Done: 'Hoàn thành',
  Cancelled: 'Đã hủy',
  Overdue: 'Quá hạn',
};

const SERVICE_CATEGORY_LABELS = {
  Examination: 'Khám bệnh',
  Vaccination: 'Tiêm phòng',
  Grooming: 'Spa & Chăm sóc',
  Paraclinical: 'Cận lâm sàng',
  Inpatient: 'Nội trú',
};

const SUBTASK_STATUS_LABELS = {
  Pending: 'Chờ thực hiện',
  InProgress: 'Đang thực hiện',
  Completed: 'Đã hoàn tất',
};

const CAGE_ZONE_LABELS = {
  Holding: 'Khu chờ (Holding)',
  InpatientWard: 'Khu nội trú (InpatientWard)',
};

const PDF_DOC_STYLES = {
  clinicName: { fontSize: 15, bold: true, color: '#0d9488' },
  docTitle: { fontSize: 12, bold: true, margin: [0, 4, 0, 12] },
  sectionTitle: { fontSize: 10.5, bold: true, color: '#0f172a', margin: [0, 8, 0, 4] },
  subTitle: { fontSize: 9.5, bold: true, color: '#334155', margin: [0, 4, 0, 3] },
  serviceHeader: { fontSize: 10, bold: true, color: '#0f766e', margin: [0, 8, 0, 4] },
  labelCell: { bold: true, color: '#334155', fillColor: '#f8fafc' },
  th: { bold: true, fillColor: '#e2e8f0', fontSize: 9 },
};

// Kiểm tra URL ảnh công khai hợp lệ (chỉ http/https và chặn gọi vào địa chỉ nội bộ/localhost chống SSRF)
const isSafePublicHttpUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
};

// pdfmake chỉ nhúng trực tiếp JPEG/PNG; với URL Cloudinary thì thêm f_jpg để tự chuyển WebP sang JPEG
const buildPdfCompatibleImageUrl = (rawUrl) => {
  const cleanUrl = rawUrl.trim();
  if (
    cleanUrl.includes('res.cloudinary.com') &&
    cleanUrl.includes('/image/upload/') &&
    !cleanUrl.includes('/image/upload/f_jpg') &&
    !cleanUrl.includes('/image/upload/f_png')
  ) {
    return cleanUrl.replace('/image/upload/', '/image/upload/f_jpg,q_auto,w_900/');
  }
  return cleanUrl;
};

// Kiểm tra Magic Bytes thực tế để đảm bảo buffer là JPEG hoặc PNG hợp lệ trước khi đưa vào pdfmake
const detectPdfImageMime = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  return null;
};

// Tải 1 ảnh từ URL về dạng data URI; nếu lỗi mạng/timeout/không đúng định dạng thì trả null để fallback sang link
const fetchImageAsDataUri = async (rawUrl) => {
  if (!isSafePublicHttpUrl(rawUrl) || typeof fetch !== 'function') return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(buildPdfCompatibleImageUrl(rawUrl), {
      signal: controller.signal,
    });
    if (!response.ok) return null;

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length === 0 || buffer.length > MAX_PDF_IMAGE_BYTES) return null;

    const mime = detectPdfImageMime(buffer);
    if (!mime) return null;

    return `data:${mime};base64,${buffer.toString('base64')}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

// Tải song song toàn bộ danh sách URL ảnh duy nhất cần nhúng vào PDF
const loadPdfImageMap = async (rawUrls = []) => {
  const uniqueUrls = [...new Set(rawUrls.filter((u) => typeof u === 'string' && u.trim()))].map(
    (u) => u.trim()
  );
  const imageMap = new Map();
  if (uniqueUrls.length === 0) return imageMap;

  const results = await Promise.all(
    uniqueUrls.map(async (url) => [url, await fetchImageAsDataUri(url)])
  );
  for (const [url, dataUri] of results) {
    imageMap.set(url, dataUri);
  }
  return imageMap;
};

// Dựng lưới ảnh 2 cột cho pdfmake; nếu ảnh nào không tải được thì in link dự phòng có thể bấm mở
const buildPdfImageGrid = (imageItems, imageMap) => {
  if (!Array.isArray(imageItems) || imageItems.length === 0) return [];

  const blocks = [];
  for (let i = 0; i < imageItems.length; i += 2) {
    const pair = imageItems.slice(i, i + 2);
    const columns = pair.map((item) => {
      const cleanUrl = typeof item.url === 'string' ? item.url.trim() : '';
      const dataUri = imageMap.get(cleanUrl);
      if (dataUri) {
        return {
          width: '50%',
          stack: [
            { image: dataUri, fit: [240, 165], alignment: 'center' },
            {
              text: item.caption || '',
              alignment: 'center',
              italics: true,
              fontSize: 8.5,
              color: '#475569',
              margin: [0, 3, 0, 0],
            },
          ],
        };
      }

      return {
        width: '50%',
        stack: [
          { text: item.caption || 'Hình ảnh đính kèm', bold: true, fontSize: 8.5 },
          {
            text: cleanUrl,
            link: cleanUrl,
            color: '#0284c7',
            decoration: 'underline',
            fontSize: 8,
            margin: [0, 2, 0, 0],
          },
        ],
      };
    });

    if (columns.length === 1) {
      columns.push({ width: '50%', text: '' });
    }

    blocks.push({
      columns,
      columnGap: 12,
      margin: [0, 4, 0, 8],
    });
  }

  return blocks;
};

const hasGroomingNoteContent = (note) => {
  if (!note || typeof note !== 'object') return false;
  return Boolean(
    !isBlank(note.beforeNote) ||
      !isBlank(note.afterNote) ||
      !isBlank(note.beforePhotoUrl) ||
      !isBlank(note.afterPhotoUrl) ||
      !isBlank(note.recommendations)
  );
};

const pad2 = (num) => String(num).padStart(2, '0');

// Định dạng ngày giờ theo giờ Việt Nam (DD/MM/YYYY HH:mm)
const formatDateTimeVN = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const vnDate = new Date(date.getTime() + VN_OFFSET_MS);
  const dd = pad2(vnDate.getUTCDate());
  const mm = pad2(vnDate.getUTCMonth() + 1);
  const yyyy = vnDate.getUTCFullYear();
  const hh = pad2(vnDate.getUTCHours());
  const mi = pad2(vnDate.getUTCMinutes());
  return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
};

// Định dạng ngày (DD/MM/YYYY) cho cả Date (pet.dob) lẫn chuỗi YYYY-MM-DD (order.date)
const formatDateOnlyVN = (value) => {
  if (!value) return '—';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [yyyy, mm, dd] = value.trim().split('-');
    return `${dd}/${mm}/${yyyy}`;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const vnDate = new Date(date.getTime() + VN_OFFSET_MS);
  return `${pad2(vnDate.getUTCDate())}/${pad2(vnDate.getUTCMonth() + 1)}/${vnDate.getUTCFullYear()}`;
};

const formatDisplayText = (value) => {
  if (value === undefined || value === null) return '—';
  const trimmed = String(value).trim();
  return trimmed || '—';
};

const formatWeightKg = (weight) => {
  if (typeof weight !== 'number' || !Number.isFinite(weight)) return '—';
  return `${weight} kg`;
};

const sanitizePdfFilename = (raw, fallback = 'medical-record') =>
  String(raw || fallback).replace(/[^A-Za-z0-9_-]/g, '');

const renderPdfBuffer = (docDefinition) =>
  new Promise((resolve, reject) => {
    const pdfDoc = pdfPrinter.createPdfKitDocument(docDefinition);
    const chunks = [];
    pdfDoc.on('data', (chunk) => chunks.push(chunk));
    pdfDoc.on('end', () => resolve(Buffer.concat(chunks)));
    pdfDoc.on('error', reject);
    pdfDoc.end();
  });

module.exports = {
  pdfPrinter,
  RECORD_STATUS_LABELS,
  INPATIENT_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  SERVICE_STATUS_LABELS,
  SERVICE_CATEGORY_LABELS,
  SUBTASK_STATUS_LABELS,
  CAGE_ZONE_LABELS,
  PDF_DOC_STYLES,
  loadPdfImageMap,
  buildPdfImageGrid,
  hasGroomingNoteContent,
  formatDateTimeVN,
  formatDateOnlyVN,
  formatDisplayText,
  formatWeightKg,
  sanitizePdfFilename,
  renderPdfBuffer,
};
