const PdfPrinter = require('pdfmake');
const vfsFonts = require('pdfmake/build/vfs_fonts');
const MedicalRecord = require('../models/MedicalRecord');
const AppointmentService = require('../models/AppointmentService');
const AppointmentOrder = require('../models/AppointmentOrder');
const SubtaskRequest = require('../models/SubtaskRequest');
const InpatientRecord = require('../models/InpatientRecord');
const Product = require('../models/Product');
const Pet = require('../models/Pet');
const CageAssignment = require('../models/CageAssignment');
const cloudinary = require('../config/cloudinary');
const { MAX_MEDICAL_RECORD_IMAGES } = require('../middlewares/upload.middleware');
const { createCageAssignment, releaseCageAssignment } = require('./cageAssignment.service');
const { isBlank } = require('../validators/medicalRecord.validator');

const MEDICAL_RECORD_CLOUDINARY_FOLDER = 'medical-records';
const VN_OFFSET_MS = 7 * 60 * 60 * 1000; // UTC+7, giờ Việt Nam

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

const IMAGE_FETCH_TIMEOUT_MS = 5000;
const MAX_PDF_IMAGE_BYTES = 5 * 1024 * 1024;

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

const sanitizePdfFilename = (raw) =>
  String(raw || 'medical-record').replace(/[^A-Za-z0-9_-]/g, '');

const httpError = (statusCode, message, errors) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (errors) err.errors = errors;
  return err;
};

const uploadMedicalImageBuffer = (buffer, folder) =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: 'image' },
      (err, result) => {
        if (err || !result) {
          return reject(err || new Error('Cloudinary upload failed'));
        }
        return resolve(result);
      }
    );
    stream.end(buffer);
  });

const getPublicIdFromUrl = (url) => {
  if (!url || typeof url !== 'string') return null;
  const match = url.match(/\/upload\/(?:[^/]+\/)*?(?:v\d+\/)?(.+)\.[^./]+$/);
  return match ? match[1] : null;
};

const deleteCloudinaryPublicIds = async (publicIds) => {
  if (!Array.isArray(publicIds) || publicIds.length === 0) return;
  await Promise.allSettled(
    publicIds.map((publicId) =>
      cloudinary.uploader.destroy(publicId, { resource_type: 'image' })
    )
  );
};

const deleteCloudinaryUrls = async (urls) => {
  if (!Array.isArray(urls) || urls.length === 0) return;
  const publicIds = urls.map(getPublicIdFromUrl).filter(Boolean);
  await deleteCloudinaryPublicIds(publicIds);
};

/**
 * Chuẩn bị và tải ảnh khám lâm sàng lên Cloudinary:
 * - Nếu client gửi `imageUrls`, kiểm tra mọi URL đều phải thuộc chính bệnh án đang có (chống chèn URL lạ).
 * - Nếu không gửi `imageUrls` mà chỉ upload ảnh mới, tự động giữ lại toàn bộ ảnh cũ và nối thêm ảnh mới.
 * - Kiểm tra tổng (ảnh giữ lại + ảnh mới) <= 10. Nếu upload hỏng bất kỳ ảnh nào -> dọn sạch các ảnh vừa tải và ném 502.
 */
const prepareAndUploadMedicalImages = async (
  existingRecord,
  payloadImageUrls,
  files = [],
  appointmentServiceId
) => {
  const existingUrls = Array.isArray(existingRecord?.imageUrls) ? existingRecord.imageUrls : [];
  const hasNewFiles = Array.isArray(files) && files.length > 0;

  if (payloadImageUrls === undefined && !hasNewFiles) {
    return {
      shouldUpdate: false,
      finalImageUrls: existingUrls,
      uploadedPublicIds: [],
      removedUrls: [],
    };
  }

  let keptUrls = existingUrls;
  let removedUrls = [];

  if (payloadImageUrls !== undefined) {
    const existingSet = new Set(existingUrls);
    const hasUntrustedUrl = payloadImageUrls.some((url) => !existingSet.has(url));
    if (hasUntrustedUrl) {
      throw httpError(400, 'Dữ liệu bệnh án không hợp lệ', {
        imageUrls: 'Chỉ có thể giữ lại ảnh đang có của bệnh án, ảnh mới phải được tải lên',
      });
    }
    keptUrls = payloadImageUrls;
    const keptSet = new Set(keptUrls);
    removedUrls = existingUrls.filter((url) => !keptSet.has(url));
  }

  if (keptUrls.length + (hasNewFiles ? files.length : 0) > MAX_MEDICAL_RECORD_IMAGES) {
    const msg = `Tổng số ảnh khám lâm sàng không được vượt quá ${MAX_MEDICAL_RECORD_IMAGES} ảnh`;
    throw httpError(400, msg, { images: msg });
  }

  const uploadedPublicIds = [];
  const uploadedUrls = [];

  if (hasNewFiles) {
    const folder = `${MEDICAL_RECORD_CLOUDINARY_FOLDER}/${appointmentServiceId}`;
    const results = await Promise.allSettled(
      files.map((file) => uploadMedicalImageBuffer(file.buffer, folder))
    );

    results.forEach((result) => {
      if (result.status === 'fulfilled' && result.value?.public_id) {
        uploadedPublicIds.push(result.value.public_id);
      }
    });

    if (results.some((result) => result.status === 'rejected')) {
      await deleteCloudinaryPublicIds(uploadedPublicIds);
      throw httpError(502, 'Không thể tải ảnh khám lâm sàng lên hệ thống, vui lòng thử lại sau');
    }

    results.forEach((result) => {
      uploadedUrls.push(result.value.secure_url);
    });
  }

  return {
    shouldUpdate: true,
    finalImageUrls: [...keptUrls, ...uploadedUrls],
    uploadedPublicIds,
    removedUrls,
  };
};

/**
 * Trích xuất nguyên văn ghi chú đơn khám (note) từ AppointmentOrder
 * để tự động điền vào mục S (Subjective) của bệnh án và khóa chỉ đọc đối với bác sĩ.
 */
const extractOrderSubjectiveNote = (order) => {
  if (!order) return '';
  return typeof order.note === 'string' ? order.note.trim() : '';
};

/**
 * Kiểm tra danh sách thuốc kê đơn (UC-36, BR-16):
 * - Chỉ cho phép chọn thuốc/sản phẩm đang Active (Còn hàng).
 * - Chụp lại tên thuốc (productNameSnapshot) và đơn vị tính (unitSnapshot).
 */
const buildPrescriptionSnapshots = async (prescriptions) => {
  if (!Array.isArray(prescriptions) || prescriptions.length === 0) {
    return [];
  }

  const productIds = [...new Set(prescriptions.map((item) => String(item.productId)))];
  const products = await Product.find({ _id: { $in: productIds } }).lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));

  const snapshots = [];

  for (let i = 0; i < prescriptions.length; i++) {
    const item = prescriptions[i];
    const product = productMap.get(String(item.productId));

    if (!product) {
      throw httpError(404, `Không tìm thấy thuốc/sản phẩm tại dòng đơn thuốc thứ ${i + 1}`);
    }

    // BR-16: Chặn kê đơn nếu thuốc đã ngừng kinh doanh hoặc hết hàng (Inactive)
    if (product.status !== 'Active') {
      throw httpError(
        400,
        `Thuốc/sản phẩm "${product.name}" hiện đang hết hàng (Inactive), không thể kê đơn`
      );
    }

    snapshots.push({
      productId: product._id,
      productNameSnapshot: product.name,
      unitSnapshot: product.unit,
      dosage: item.dosage,
      frequency: item.frequency,
      instructions: item.instructions || '',
      durationDays: item.durationDays,
    });
  }

  return snapshots;
};

/**
 * Kiểm tra quyền của Bác sĩ phụ trách ca dịch vụ khám
 */
const loadAndVerifyAssignedService = async (staffId, appointmentServiceId) => {
  const appointmentService = await AppointmentService.findById(appointmentServiceId)
    .populate('serviceId')
    .lean();

  if (!appointmentService) {
    throw httpError(404, 'Không tìm thấy dịch vụ trong lịch hẹn');
  }

  if (
    !appointmentService.assignedStaffId ||
    String(appointmentService.assignedStaffId) !== String(staffId)
  ) {
    throw httpError(403, 'Bạn không phải là bác sĩ được phân công phụ trách ca khám này');
  }

  const order = await AppointmentOrder.findById(appointmentService.orderId).lean();
  if (!order) {
    throw httpError(404, 'Không tìm thấy đơn lịch hẹn của ca khám này');
  }

  return { appointmentService, order };
};

/**
 * BR-12: Kiểm tra mọi dịch vụ đứng trước (sequenceNo nhỏ hơn) trong cùng đơn phải đã Done hoặc Cancelled.
 */
const ensurePreviousServicesFinished = async (orderId, sequenceNo) => {
  if (typeof sequenceNo !== 'number') return;

  const unfinishedPreviousService = await AppointmentService.findOne({
    orderId,
    sequenceNo: { $lt: sequenceNo },
    status: { $nin: ['Done', 'Cancelled'] },
  })
    .populate('serviceId', 'name')
    .lean();

  if (unfinishedPreviousService) {
    const prevName = unfinishedPreviousService.serviceId?.name || `#${unfinishedPreviousService.sequenceNo}`;
    throw httpError(
      409,
      `Không thể bắt đầu: Dịch vụ đứng trước "${prevName}" (thứ tự #${unfinishedPreviousService.sequenceNo}) chưa hoàn thành`
    );
  }
};

/**
 * BR-10: Tự động giải phóng chuồng chờ đang mở của đơn hẹn (nếu có).
 */
const releaseOpenCageForOrder = async (orderId) => {
  const openAssignment = await CageAssignment.findOne({
    orderId,
    releasedAt: null,
  }).lean();

  if (!openAssignment) return null;
  return releaseCageAssignment(String(openAssignment._id));
};

/**
 * 1. Bác sĩ bắt đầu ca khám (POST /api/medical-records/service/:appointmentServiceId/start)
 * - Kiểm tra thứ tự dịch vụ sequenceNo theo BR-12 (dịch vụ trước phải hoàn thành mới được làm dịch vụ sau).
 * - Tự động giải phóng chuồng chờ của đơn hẹn (nếu có) theo BR-10.
 * - Chuyển trạng thái dịch vụ từ Waiting -> InProgress, ghi nhận dequeueAt.
 * - Chuyển trạng thái đơn hẹn sang InProgress.
 * - Khởi tạo bản nháp (Draft) MedicalRecord nếu chưa có.
 */
const startMedicalConsultation = async (staffId, appointmentServiceId) => {
  const { appointmentService, order } = await loadAndVerifyAssignedService(
    staffId,
    appointmentServiceId
  );

  if (appointmentService.status === 'Booked') {
    throw httpError(409, 'Khách hàng chưa thực hiện Check-in tại quầy lễ tân');
  }

  if (['Done', 'Cancelled', 'Overdue'].includes(appointmentService.status)) {
    throw httpError(
      409,
      `Không thể bắt đầu ca khám đang ở trạng thái "${appointmentService.status}"`
    );
  }

  // BR-12: Kiểm tra trong cùng đơn hẹn có dịch vụ nào đứng trước (sequenceNo nhỏ hơn) mà chưa hoàn thành không
  await ensurePreviousServicesFinished(order._id, appointmentService.sequenceNo);

  // BR-10: Tự động giải phóng chuồng chờ (nếu thú cưng đang nằm trong chuồng chờ lúc đợi khám)
  const releasedCageAssignment = await releaseOpenCageForOrder(order._id);

  // Chuyển dịch vụ sang InProgress và ghi nhận thời điểm bắt đầu khám (dequeueAt)
  const updatedService = await AppointmentService.findByIdAndUpdate(
    appointmentServiceId,
    {
      $set: {
        status: 'InProgress',
        dequeueAt: appointmentService.dequeueAt || new Date(),
      },
    },
    { returnDocument: 'after' }
  )
    .populate('serviceId')
    .populate('assignedStaffId', 'code fullName role status')
    .lean();

  // Chuyển đơn lịch hẹn sang InProgress
  await AppointmentOrder.findByIdAndUpdate(order._id, {
    $set: { derivedStatus: 'InProgress' },
  });

  // Tạo sẵn bản nháp (Draft) MedicalRecord nếu chưa tồn tại và tự động copy ghi chú đơn khám vào chữ S
  const orderSubjectiveNote = extractOrderSubjectiveNote(order);
  let medicalRecord = await MedicalRecord.findOne({ appointmentServiceId }).lean();
  if (!medicalRecord) {
    const created = await MedicalRecord.create({
      appointmentServiceId,
      petId: order.petId,
      subjectiveNote: orderSubjectiveNote,
      status: 'Draft',
    });
    medicalRecord = created.toObject();
  } else if (isBlank(medicalRecord.subjectiveNote) && orderSubjectiveNote) {
    medicalRecord = await MedicalRecord.findByIdAndUpdate(
      medicalRecord._id,
      { $set: { subjectiveNote: orderSubjectiveNote } },
      { returnDocument: 'after' }
    ).lean();
  }

  return {
    appointmentService: updatedService,
    medicalRecord,
    releasedCageAssignment,
  };
};

/**
 * 2. Lưu nháp Bệnh án chuẩn SOAP & Kê đơn thuốc (PUT /api/medical-records/service/:appointmentServiceId)
 * - Chặn chỉnh sửa nếu bệnh án đã ở trạng thái Finalized (BR-14).
 * - Kiểm tra thuốc kê đơn phải đang Active / Còn hàng (BR-16).
 * - Tự động cập nhật cân nặng mới nhất vào hồ sơ thú cưng (Pet.weight) nếu bác sĩ nhập weight.
 */
const saveDraftMedicalRecord = async (staffId, appointmentServiceId, payload, files = []) => {
  const { appointmentService, order } = await loadAndVerifyAssignedService(
    staffId,
    appointmentServiceId
  );

  if (appointmentService.status === 'Booked') {
    throw httpError(409, 'Khách hàng chưa thực hiện Check-in tại quầy lễ tân');
  }

  if (['Cancelled', 'Overdue'].includes(appointmentService.status)) {
    throw httpError(
      409,
      `Không thể ghi bệnh án cho dịch vụ đang ở trạng thái "${appointmentService.status}"`
    );
  }

  // Nếu đi thẳng vào lưu nháp từ Waiting thì vẫn phải kiểm tra thứ tự dịch vụ (BR-12)
  if (appointmentService.status === 'Waiting') {
    await ensurePreviousServicesFinished(order._id, appointmentService.sequenceNo);
  }

  const existingRecord = await MedicalRecord.findOne({ appointmentServiceId });
  if (existingRecord && existingRecord.status === 'Finalized') {
    throw httpError(409, 'Bệnh án này đã được khóa (Finalized), không thể chỉnh sửa');
  }

  // Kiểm tra và tạo snapshot đơn thuốc nếu có truyền prescriptions (BR-16)
  let prescriptionSnapshots;
  if (payload.prescriptions !== undefined) {
    prescriptionSnapshots = await buildPrescriptionSnapshots(payload.prescriptions);
  }

  // Kiểm tra danh sách ảnh giữ lại & upload ảnh mới lên Cloudinary sau khi đã qua các chốt kiểm tra
  const imageResult = await prepareAndUploadMedicalImages(
    existingRecord,
    payload.imageUrls,
    files,
    appointmentServiceId
  );

  let savedRecord;
  try {
    // Cập nhật cân nặng mới nhất của thú cưng từ chỉ số khám thực tế (Objective - O)
    if (payload.weight !== undefined) {
      await Pet.findByIdAndUpdate(order.petId, {
        $set: { weight: payload.weight },
      });
    }

    // Nếu dịch vụ đang ở Waiting mà bác sĩ lưu nháp luôn thì nhả chuồng chờ (BR-10) và chuyển sang InProgress
    if (appointmentService.status === 'Waiting') {
      await releaseOpenCageForOrder(order._id);
      await AppointmentService.findByIdAndUpdate(appointmentServiceId, {
        $set: { status: 'InProgress', dequeueAt: new Date() },
      });
      await AppointmentOrder.findByIdAndUpdate(order._id, {
        $set: { derivedStatus: 'InProgress' },
      });
    }

    const updateFields = {
      petId: order.petId,
      status: 'Draft',
    };

    // Khóa chữ S (subjectiveNote): chỉ tự động điền khi chưa có bản nháp, không cho phép ghi đè khi cập nhật
    if (!existingRecord) {
      updateFields.subjectiveNote = extractOrderSubjectiveNote(order);
    }
    if (payload.objectiveNote !== undefined) updateFields.objectiveNote = payload.objectiveNote;
    if (payload.assessment !== undefined) updateFields.assessment = payload.assessment;
    if (payload.plan !== undefined) updateFields.plan = payload.plan;
    if (payload.notes !== undefined) updateFields.notes = payload.notes;
    if (prescriptionSnapshots !== undefined) updateFields.prescriptions = prescriptionSnapshots;
    if (imageResult.shouldUpdate) updateFields.imageUrls = imageResult.finalImageUrls;

    savedRecord = await MedicalRecord.findOneAndUpdate(
      { appointmentServiceId },
      { $set: updateFields },
      { upsert: true, returnDocument: 'after' }
    )
      .populate('petId', 'code name species breed weight')
      .lean();
  } catch (err) {
    await deleteCloudinaryPublicIds(imageResult.uploadedPublicIds);
    throw err;
  }

  if (imageResult.removedUrls.length > 0) {
    await deleteCloudinaryUrls(imageResult.removedUrls);
  }

  return savedRecord;
};

/**
 * 3. Hoàn tất Bệnh án SOAP & Kết thúc ca khám (POST /api/medical-records/service/:appointmentServiceId/complete)
 * - Bắt buộc đủ 4 trường S - O - A - P theo BR-13.
 * - Chặn hoàn tất nếu còn chỉ định Cận lâm sàng (SubtaskRequest) ở trạng thái Pending/InProgress (MSG26).
 * - Theo BR-14: giữ bệnh án ở trạng thái Draft khi vừa khám xong; chỉ khi Lễ tân thu tiền xong (Invoice Paid) thì bệnh án mới chuyển sang Finalized.
 * - Chuyển trạng thái dịch vụ khám sang Done.
 * - Nếu tất cả dịch vụ trong đơn hẹn đã xong -> tự động chuyển đơn hẹn sang WaitOwner (BR-09).
 * - Nếu bác sĩ truyền waitingCageId -> tự động xếp thú cưng vào chuồng chờ đón (BR-10).
 */
const completeMedicalConsultation = async (staffId, appointmentServiceId, payload, files = []) => {
  const { appointmentService, order } = await loadAndVerifyAssignedService(
    staffId,
    appointmentServiceId
  );

  if (appointmentService.status === 'Done') {
    throw httpError(409, 'Ca khám này đã được hoàn tất trước đó');
  }

  if (!['Waiting', 'InProgress'].includes(appointmentService.status)) {
    throw httpError(
      409,
      `Không thể hoàn tất ca khám đang ở trạng thái "${appointmentService.status}"`
    );
  }

  // Nếu đi thẳng vào hoàn tất từ Waiting thì vẫn phải kiểm tra thứ tự dịch vụ trước (BR-12)
  if (appointmentService.status === 'Waiting') {
    await ensurePreviousServicesFinished(order._id, appointmentService.sequenceNo);
  }

  // MSG26 (PB-10): Chặn hoàn tất ca khám chính khi vẫn còn Sub-task cận lâm sàng chưa Completed
  const unfinishedSubtask = await SubtaskRequest.exists({
    appointmentServiceId,
    status: { $in: ['Pending', 'InProgress'] },
  });
  if (unfinishedSubtask) {
    throw httpError(
      409,
      'Không thể hoàn tất ca khám khi vẫn còn chỉ định cận lâm sàng (Sub-task) chưa hoàn thành'
    );
  }

  const existingRecord = await MedicalRecord.findOne({ appointmentServiceId }).lean();
  if (existingRecord && existingRecord.status === 'Finalized') {
    throw httpError(409, 'Bệnh án này đã được chốt (Finalized) trước đó');
  }

  // Gộp dữ liệu gửi lên lần cuối với bản nháp đã lưu (riêng chữ S luôn giữ nguyên từ bản nháp / đơn hẹn, không cho sửa đè)
  const finalSubjective = existingRecord
    ? existingRecord.subjectiveNote || ''
    : extractOrderSubjectiveNote(order);
  const finalObjective =
    payload.objectiveNote !== undefined ? payload.objectiveNote : existingRecord?.objectiveNote;
  const finalAssessment =
    payload.assessment !== undefined ? payload.assessment : existingRecord?.assessment;
  const finalPlan =
    payload.plan !== undefined ? payload.plan : existingRecord?.plan;
  const finalNotes =
    payload.notes !== undefined ? payload.notes : existingRecord?.notes;

  // BR-13: Bắt buộc bác sĩ nhập đủ O, A, P trước khi hoàn tất bệnh án (chữ S do lễ tân/khách khai và đã khóa read-only)
  const soapErrors = {};
  if (isBlank(finalObjective)) {
    soapErrors.objectiveNote = 'Bắt buộc nhập Kết quả khám lâm sàng (Objective - O) khi hoàn tất bệnh án';
  }
  if (isBlank(finalAssessment)) {
    soapErrors.assessment = 'Bắt buộc nhập Chẩn đoán bệnh (Assessment - A) khi hoàn tất bệnh án';
  }
  if (isBlank(finalPlan)) {
    soapErrors.plan = 'Bắt buộc nhập Phác đồ điều trị (Plan - P) khi hoàn tất bệnh án';
  }

  if (Object.keys(soapErrors).length > 0) {
    throw httpError(
      400,
      'Vui lòng nhập đầy đủ thông tin O - A - P trước khi hoàn tất bệnh án',
      soapErrors
    );
  }

  // Xử lý đơn thuốc (nếu có truyền mới thì kiểm tra BR-16, nếu không thì giữ nguyên đơn thuốc trong bản nháp)
  let finalPrescriptions = existingRecord?.prescriptions || [];
  if (payload.prescriptions !== undefined) {
    finalPrescriptions = await buildPrescriptionSnapshots(payload.prescriptions);
  }

  // Kiểm tra danh sách ảnh giữ lại & upload ảnh mới lên Cloudinary sau khi đã qua các chốt kiểm tra
  const imageResult = await prepareAndUploadMedicalImages(
    existingRecord,
    payload.imageUrls,
    files,
    appointmentServiceId
  );

  let latestPetWeight = payload.weight;
  let waitingCageAssignment = null;
  let completedRecord;

  try {
    // Cập nhật cân nặng mới nhất của thú cưng vào bảng Pet
    if (payload.weight !== undefined) {
      await Pet.findByIdAndUpdate(order.petId, {
        $set: { weight: payload.weight },
      });
    } else if (payload.waitingCageId) {
      const petDoc = await Pet.findById(order.petId).select('weight').lean();
      latestPetWeight = petDoc?.weight;
    }

    // Nếu bỏ qua bước /start để hoàn tất trực tiếp từ Waiting -> nhả chuồng chờ (BR-10) trước khi xếp chuồng chờ đón
    if (appointmentService.status === 'Waiting') {
      await releaseOpenCageForOrder(order._id);
    }

    // BR-10 & BR-11: Nếu bác sĩ chọn chuồng chờ đón (waitingCageId) thì kiểm tra tải trọng và gán chuồng trước khi chốt trạng thái
    if (payload.waitingCageId) {
      waitingCageAssignment = await createCageAssignment({
        cageId: payload.waitingCageId,
        orderId: String(order._id),
        assignedById: String(staffId),
        petWeight: latestPetWeight,
      });
    }

    // BR-14: Giữ bệnh án ở trạng thái Draft khi vừa hoàn tất khám; chỉ chuyển sang Finalized khi hóa đơn được thanh toán (Invoice Paid)
    completedRecord = await MedicalRecord.findOneAndUpdate(
      { appointmentServiceId },
      {
        $set: {
          petId: order.petId,
          subjectiveNote: finalSubjective.trim(),
          objectiveNote: finalObjective.trim(),
          assessment: finalAssessment.trim(),
          plan: finalPlan.trim(),
          notes: finalNotes || '',
          imageUrls: imageResult.finalImageUrls,
          prescriptions: finalPrescriptions,
          status: 'Draft',
        },
      },
      { upsert: true, returnDocument: 'after' }
    )
      .populate('petId', 'code name species breed weight')
      .lean();
  } catch (err) {
    await deleteCloudinaryPublicIds(imageResult.uploadedPublicIds);
    throw err;
  }

  if (imageResult.removedUrls.length > 0) {
    await deleteCloudinaryUrls(imageResult.removedUrls);
  }

  // Chuyển trạng thái dịch vụ sang Done
  const completedService = await AppointmentService.findByIdAndUpdate(
    appointmentServiceId,
    {
      $set: {
        status: 'Done',
        dequeueAt: appointmentService.dequeueAt || new Date(),
      },
    },
    { returnDocument: 'after' }
  )
    .populate('serviceId')
    .populate('assignedStaffId', 'code fullName role status')
    .lean();

  // BR-09: Kiểm tra xem trong đơn hẹn còn dịch vụ nào chưa hoàn tất không
  const remainingServicesCount = await AppointmentService.countDocuments({
    orderId: order._id,
    status: { $nin: ['Done', 'Cancelled'] },
  });

  const nextOrderStatus = remainingServicesCount === 0 ? 'WaitOwner' : 'InProgress';
  const updatedOrder = await AppointmentOrder.findByIdAndUpdate(
    order._id,
    { $set: { derivedStatus: nextOrderStatus } },
    { returnDocument: 'after' }
  ).lean();

  return {
    medicalRecord: completedRecord,
    appointmentService: completedService,
    appointmentOrder: updatedOrder,
    waitingCageAssignment,
  };
};

/**
 * 4. Xem chi tiết Bệnh án SOAP của 1 dịch vụ khám (GET /api/medical-records/service/:appointmentServiceId)
 * - Kiểm soát quyền riêng tư y tế theo BR-23: PetOwner chỉ được xem bệnh án của thú cưng mình sở hữu.
 */
const getMedicalRecordByServiceId = async (currentUser, appointmentServiceId) => {
  const record = await MedicalRecord.findOne({ appointmentServiceId })
    .populate('petId', 'code name species breed weight ownerId')
    .populate({
      path: 'appointmentServiceId',
      populate: [
        { path: 'serviceId', select: 'code name category basePrice' },
        { path: 'assignedStaffId', select: 'code fullName role' },
        { path: 'orderId', select: 'code date derivedStatus ownerId note' },
      ],
    })
    .lean();

  if (!record) {
    throw httpError(404, 'Chưa có hồ sơ bệnh án cho dịch vụ khám này');
  }

  // BR-23: Chặn chủ nuôi xem bệnh án thú cưng của người khác (chống IDOR)
  if (
    currentUser.role === 'PetOwner' &&
    String(record.petId?.ownerId) !== String(currentUser.id)
  ) {
    throw httpError(403, 'Bạn không có quyền truy cập hồ sơ bệnh án của thú cưng này');
  }

  return {
    ...record,
    imageUrls: Array.isArray(record.imageUrls) ? record.imageUrls : [],
  };
};

/**
 * 5. Xem Tiền sử bệnh lý của 1 thú cưng (Medical History Drawer - UC-32, GET /api/medical-records/pet/:petId)
 * - Kiểm soát quyền riêng tư y tế theo BR-23: chỉ chủ sở hữu thú cưng đó hoặc nhân sự phòng khám mới được xem.
 */
const getMedicalHistoryByPetId = async (currentUser, petId) => {
  const pet = await Pet.findById(petId).lean();
  if (!pet) {
    throw httpError(404, 'Không tìm thấy hồ sơ thú cưng');
  }

  // BR-23: Chủ nuôi chỉ được xem lịch sử bệnh án của thú cưng thuộc sở hữu của mình
  if (currentUser.role === 'PetOwner' && String(pet.ownerId) !== String(currentUser.id)) {
    throw httpError(403, 'Bạn không có quyền xem lịch sử bệnh án của thú cưng này');
  }

  const records = await MedicalRecord.find({ petId })
    .populate({
      path: 'appointmentServiceId',
      populate: [
        { path: 'serviceId', select: 'code name category' },
        { path: 'assignedStaffId', select: 'code fullName role' },
        { path: 'orderId', select: 'code date derivedStatus note' },
      ],
    })
    .sort({ createdAt: -1 })
    .lean();

  return {
    pet,
    records: records.map((rec) => ({
      ...rec,
      imageUrls: Array.isArray(rec.imageUrls) ? rec.imageUrls : [],
    })),
  };
};

/**
 * 6. Xuất và tải PDF Phiếu khám bệnh án (GET /api/medical-records/service/:appointmentServiceId/pdf)
 * - Phân quyền: Veterinarian, Receptionist, Admin, PetOwner.
 * - Chặn IDOR: PetOwner chỉ được tải phiếu khám của thú cưng thuộc sở hữu của mình.
 */
const generateMedicalRecordPdf = async (currentUser, appointmentServiceId) => {
  const record = await MedicalRecord.findOne({ appointmentServiceId })
    .populate({
      path: 'petId',
      select: 'code name species breed dob weight ownerId',
      populate: { path: 'ownerId', select: 'code fullName phone' },
    })
    .populate({
      path: 'appointmentServiceId',
      populate: [
        { path: 'serviceId', select: 'code name category' },
        { path: 'assignedStaffId', select: 'code fullName role' },
        {
          path: 'orderId',
          select: 'code date derivedStatus ownerId',
          populate: { path: 'ownerId', select: 'code fullName phone' },
        },
      ],
    })
    .lean();

  if (!record) {
    throw httpError(404, 'Chưa có hồ sơ bệnh án cho dịch vụ khám này');
  }

  const pet = record.petId || null;
  const appointmentService = record.appointmentServiceId || null;
  const order = appointmentService?.orderId || null;
  const service = appointmentService?.serviceId || null;
  const assignedStaff = appointmentService?.assignedStaffId || null;
  const owner = order?.ownerId || pet?.ownerId || null;

  // Chặn IDOR: chủ nuôi chỉ được tải phiếu khám của thú cưng thuộc quyền sở hữu của mình
  const petOwnerId = pet?.ownerId?._id || pet?.ownerId || order?.ownerId?._id || order?.ownerId;
  if (currentUser.role === 'PetOwner' && String(petOwnerId) !== String(currentUser.id)) {
    throw httpError(403, 'Bạn không có quyền truy cập hồ sơ bệnh án của thú cưng này');
  }

  // Lấy song song cận lâm sàng đã hoàn tất, hồ sơ nội trú và ghi chú Grooming trong cùng đơn khám
  const [completedSubtasks, inpatientRecord, orderGroomingServices] = await Promise.all([
    SubtaskRequest.find({
      appointmentServiceId,
      status: 'Completed',
    })
      .populate('serviceId', 'code name')
      .sort({ completedAt: 1, createdAt: 1 })
      .lean(),
    order?._id
      ? InpatientRecord.findOne({ orderId: order._id })
          .populate('attendingVetId', 'code fullName')
          .populate('cageId', 'label size zone isIsolated')
          .populate('dailyLogs.recordedById', 'code fullName')
          .lean()
      : null,
    order?._id
      ? AppointmentService.find({
          orderId: order._id,
          groomingNote: { $ne: null },
        })
          .populate('serviceId', 'code name')
          .populate('assignedStaffId', 'code fullName')
          .sort({ sequenceNo: 1 })
          .lean()
      : [],
  ]);

  const groomingServices = (orderGroomingServices || []).filter((svc) =>
    hasGroomingNoteContent(svc.groomingNote)
  );

  // Gom toàn bộ URL ảnh từ bệnh án, cận lâm sàng và ghi chú Grooming để tải song song nhúng vào PDF
  const examImageUrls = Array.isArray(record.imageUrls)
    ? record.imageUrls.filter((u) => typeof u === 'string' && u.trim())
    : [];
  const allImageUrls = [...examImageUrls];
  for (const subtask of completedSubtasks) {
    if (typeof subtask.resultImageUrl === 'string' && subtask.resultImageUrl.trim()) {
      allImageUrls.push(subtask.resultImageUrl.trim());
    }
  }
  if (inpatientRecord && Array.isArray(inpatientRecord.dailyLogs)) {
    for (const log of inpatientRecord.dailyLogs) {
      if (Array.isArray(log.imageUrls)) {
        for (const url of log.imageUrls) {
          if (typeof url === 'string' && url.trim()) {
            allImageUrls.push(url.trim());
          }
        }
      }
    }
  }
  for (const svc of groomingServices) {
    const gn = svc.groomingNote;
    if (typeof gn?.beforePhotoUrl === 'string' && gn.beforePhotoUrl.trim()) {
      allImageUrls.push(gn.beforePhotoUrl.trim());
    }
    if (typeof gn?.afterPhotoUrl === 'string' && gn.afterPhotoUrl.trim()) {
      allImageUrls.push(gn.afterPhotoUrl.trim());
    }
  }
  const imageMap = await loadPdfImageMap(allImageUrls);

  const prescriptions = Array.isArray(record.prescriptions) ? record.prescriptions : [];
  const staffFullName = formatDisplayText(assignedStaff?.fullName);
  const exportedAtText = formatDateTimeVN(new Date());

  const content = [
    { text: 'PHÒNG KHÁM THÚ Y VCMOS', style: 'clinicName', alignment: 'center' },
    {
      text: order?.code ? `PHIẾU KHÁM BỆNH (${order.code})` : 'PHIẾU KHÁM BỆNH',
      style: 'docTitle',
      alignment: 'center',
    },
    {
      columns: [
        {
          width: '50%',
          stack: [
            { text: '1. THÔNG TIN PHIẾU KHÁM', style: 'sectionTitle' },
            { text: `Mã đơn khám: ${formatDisplayText(order?.code)}` },
            { text: `Ngày khám: ${formatDateOnlyVN(order?.date)}` },
            { text: `Dịch vụ khám: ${formatDisplayText(service?.name)}` },
            { text: `Bác sĩ phụ trách: ${staffFullName}` },
            {
              text: `Trạng thái bệnh án: ${
                RECORD_STATUS_LABELS[record.status] || formatDisplayText(record.status)
              }`,
            },
            { text: `Cập nhật lúc: ${formatDateTimeVN(record.updatedAt)}` },
          ],
        },
        {
          width: '50%',
          stack: [
            { text: '2. CHỦ NUÔI & THÚ CƯNG', style: 'sectionTitle' },
            { text: `Chủ nuôi: ${formatDisplayText(owner?.fullName)}` },
            { text: `Số điện thoại: ${formatDisplayText(owner?.phone)}` },
            { text: `Mã thú cưng: ${formatDisplayText(pet?.code)}` },
            { text: `Tên thú cưng: ${formatDisplayText(pet?.name)}` },
            {
              text: `Loài / Giống: ${formatDisplayText(pet?.species)} / ${formatDisplayText(
                pet?.breed
              )}`,
            },
            { text: `Ngày sinh: ${formatDateOnlyVN(pet?.dob)}` },
            { text: `Cân nặng: ${formatWeightKg(pet?.weight)}` },
          ],
        },
      ],
      columnGap: 16,
      margin: [0, 0, 0, 12],
    },
    { text: '3. BỆNH ÁN', style: 'sectionTitle' },
    {
      table: {
        widths: [145, '*'],
        body: [
          [
            { text: 'Triệu chứng / Lý do khám', style: 'labelCell' },
            { text: formatDisplayText(record.subjectiveNote) },
          ],
          [
            { text: 'Khám lâm sàng', style: 'labelCell' },
            { text: formatDisplayText(record.objectiveNote) },
          ],
          [
            { text: 'Chẩn đoán', style: 'labelCell' },
            { text: formatDisplayText(record.assessment) },
          ],
          [
            { text: 'Phác đồ điều trị', style: 'labelCell' },
            { text: formatDisplayText(record.plan) },
          ],
          [
            { text: 'Ghi chú bổ sung', style: 'labelCell' },
            { text: formatDisplayText(record.notes) },
          ],
        ],
      },
      layout: 'lightHorizontalLines',
      margin: [0, 2, 0, 10],
    },
  ];

  // Ảnh khám lâm sàng đính kèm trong bệnh án SOAP (nếu có)
  if (examImageUrls.length > 0) {
    content.push(
      { text: 'Ảnh khám lâm sàng đính kèm:', style: 'subTitle' },
      ...buildPdfImageGrid(
        examImageUrls.map((url, idx) => ({
          url,
          caption: `Ảnh khám lâm sàng #${idx + 1}`,
        })),
        imageMap
      )
    );
  }

  let nextSectionNo = 4;

  // Mục Cận lâm sàng (chỉ in khi có SubtaskRequest đã Completed, kèm ảnh kết quả resultImageUrl nếu có)
  if (completedSubtasks.length > 0) {
    const subtaskRows = completedSubtasks.map((subtask, index) => {
      const taskLabel = formatDisplayText(subtask.serviceId?.name || subtask.taskType);
      return [
        { text: String(index + 1), alignment: 'center' },
        taskLabel,
        formatDisplayText(subtask.resultText),
        formatDateTimeVN(subtask.completedAt),
      ];
    });

    content.push(
      { text: `${nextSectionNo}. KẾT QUẢ CẬN LÂM SÀNG`, style: 'sectionTitle' },
      {
        table: {
          headerRows: 1,
          widths: [26, 130, '*', 92],
          body: [
            [
              { text: 'STT', style: 'th', alignment: 'center' },
              { text: 'Chỉ định cận lâm sàng', style: 'th' },
              { text: 'Kết quả', style: 'th' },
              { text: 'Hoàn tất lúc', style: 'th' },
            ],
            ...subtaskRows,
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 2, 0, 8],
      }
    );

    const subtaskImages = completedSubtasks
      .filter((st) => typeof st.resultImageUrl === 'string' && st.resultImageUrl.trim())
      .map((st) => ({
        url: st.resultImageUrl.trim(),
        caption: `Ảnh kết quả: ${formatDisplayText(st.serviceId?.name || st.taskType)}`,
      }));

    if (subtaskImages.length > 0) {
      content.push(
        { text: 'Ảnh kết quả cận lâm sàng:', style: 'subTitle' },
        ...buildPdfImageGrid(subtaskImages, imageMap)
      );
    }

    nextSectionNo += 1;
  }

  // Mục Đơn thuốc (chỉ in khi có danh sách prescriptions)
  if (prescriptions.length > 0) {
    const prescriptionRows = prescriptions.map((item, index) => [
      { text: String(index + 1), alignment: 'center' },
      formatDisplayText(item.productNameSnapshot),
      formatDisplayText(item.unitSnapshot),
      formatDisplayText(item.dosage),
      formatDisplayText(item.frequency),
      {
        text:
          typeof item.durationDays === 'number' && Number.isFinite(item.durationDays)
            ? `${item.durationDays} ngày`
            : '—',
        alignment: 'center',
      },
      formatDisplayText(item.instructions),
    ]);

    content.push(
      { text: `${nextSectionNo}. THUỐC BÁC SĨ KÊ (không phải hóa đơn cuối)`, style: 'sectionTitle' },
      {
        table: {
          headerRows: 1,
          widths: [24, '*', 56, 62, 74, 46, 86],
          body: [
            [
              { text: 'STT', style: 'th', alignment: 'center' },
              { text: 'Tên thuốc', style: 'th' },
              { text: 'Đơn vị', style: 'th' },
              { text: 'Liều lượng', style: 'th' },
              { text: 'Tần suất', style: 'th' },
              { text: 'Số ngày', style: 'th', alignment: 'center' },
              { text: 'Hướng dẫn', style: 'th' },
            ],
            ...prescriptionRows,
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 2, 0, 12],
      }
    );
    nextSectionNo += 1;
  }

  // Mục Hồ sơ nội trú (chỉ in khi đơn khám có đợt nhập viện InpatientRecord)
  if (inpatientRecord) {
    const cageLabel = inpatientRecord.cageId?.label
      ? `${inpatientRecord.cageId.label}${
          inpatientRecord.cageId.size ? ` (${inpatientRecord.cageId.size})` : ''
        }`
      : '—';

    content.push(
      { text: `${nextSectionNo}. HỒ SƠ NỘI TRÚ`, style: 'sectionTitle' },
      {
        table: {
          widths: [145, '*'],
          body: [
            [
              { text: 'Trạng thái nội trú', style: 'labelCell' },
              {
                text:
                  INPATIENT_STATUS_LABELS[inpatientRecord.status] ||
                  formatDisplayText(inpatientRecord.status),
              },
            ],
            [
              { text: 'Chuồng nội trú', style: 'labelCell' },
              { text: cageLabel },
            ],
            [
              { text: 'Bác sĩ điều trị', style: 'labelCell' },
              { text: formatDisplayText(inpatientRecord.attendingVetId?.fullName) },
            ],
            [
              { text: 'Thời gian nhập / xuất viện', style: 'labelCell' },
              {
                text: `Nhập viện: ${formatDateTimeVN(inpatientRecord.admittedAt)}  |  Xuất viện: ${
                  inpatientRecord.dischargedAt
                    ? formatDateTimeVN(inpatientRecord.dischargedAt)
                    : 'Chưa xuất viện'
                }`,
              },
            ],
            [
              { text: 'Chẩn đoán nhập viện', style: 'labelCell' },
              { text: formatDisplayText(inpatientRecord.initialDiagnosis) },
            ],
            [
              { text: 'Phác đồ điều trị nội trú', style: 'labelCell' },
              { text: formatDisplayText(inpatientRecord.treatmentPlan) },
            ],
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 2, 0, 8],
      }
    );

    const sortedLogs = [...(inpatientRecord.dailyLogs || [])].sort((a, b) => {
      if (a.date !== b.date) return a.date > b.date ? 1 : -1;
      return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
    });

    if (sortedLogs.length > 0) {
      content.push(
        { text: 'Nhật ký theo dõi hằng ngày:', style: 'subTitle' },
        {
          table: {
            headerRows: 1,
            widths: [68, 95, '*', 110],
            body: [
              [
                { text: 'Ngày', style: 'th' },
                { text: 'Người ghi nhận', style: 'th' },
                { text: 'Tình trạng quan sát', style: 'th' },
                { text: 'Ghi chú', style: 'th' },
              ],
              ...sortedLogs.map((log) => [
                formatDateOnlyVN(log.date),
                formatDisplayText(log.recordedById?.fullName),
                formatDisplayText(log.observations),
                formatDisplayText(log.notes),
              ]),
            ],
          },
          layout: 'lightHorizontalLines',
          margin: [0, 2, 0, 8],
        }
      );

      const dailyLogImages = [];
      for (const log of sortedLogs) {
        if (!Array.isArray(log.imageUrls)) continue;
        const dateLabel = formatDateOnlyVN(log.date);
        log.imageUrls.forEach((url, idx) => {
          if (typeof url === 'string' && url.trim()) {
            dailyLogImages.push({
              url: url.trim(),
              caption: `Ảnh nhật ký nội trú ${dateLabel} #${idx + 1}`,
            });
          }
        });
      }

      if (dailyLogImages.length > 0) {
        content.push(
          { text: 'Ảnh nhật ký nội trú:', style: 'subTitle' },
          ...buildPdfImageGrid(dailyLogImages, imageMap)
        );
      }
    }

    nextSectionNo += 1;
  }

  // Mục Ghi chú chăm sóc / Spa (chỉ in khi trong cùng đơn khám có dịch vụ có groomingNote)
  if (groomingServices.length > 0) {
    content.push({
      text: `${nextSectionNo}. GHI CHÚ CHĂM SÓC / SPA (GROOMING NOTE)`,
      style: 'sectionTitle',
    });

    for (const svc of groomingServices) {
      const gn = svc.groomingNote;
      const groomServiceName = formatDisplayText(svc.serviceId?.name);
      const groomerName = formatDisplayText(svc.assignedStaffId?.fullName);

      content.push(
        {
          text: `${groomServiceName} — Nhân viên: ${groomerName} (${formatDateTimeVN(
            gn.createdAt
          )})`,
          style: 'subTitle',
        },
        {
          table: {
            widths: [145, '*'],
            body: [
              [
                { text: 'Tình trạng trước khi làm', style: 'labelCell' },
                { text: formatDisplayText(gn.beforeNote) },
              ],
              [
                { text: 'Kết quả sau khi làm', style: 'labelCell' },
                { text: formatDisplayText(gn.afterNote) },
              ],
              [
                { text: 'Khuyến nghị chăm sóc', style: 'labelCell' },
                { text: formatDisplayText(gn.recommendations) },
              ],
            ],
          },
          layout: 'lightHorizontalLines',
          margin: [0, 2, 0, 6],
        }
      );

      const groomingImages = [];
      if (typeof gn.beforePhotoUrl === 'string' && gn.beforePhotoUrl.trim()) {
        groomingImages.push({
          url: gn.beforePhotoUrl.trim(),
          caption: `Ảnh trước khi làm (${groomServiceName})`,
        });
      }
      if (typeof gn.afterPhotoUrl === 'string' && gn.afterPhotoUrl.trim()) {
        groomingImages.push({
          url: gn.afterPhotoUrl.trim(),
          caption: `Ảnh sau khi làm (${groomServiceName})`,
        });
      }

      if (groomingImages.length > 0) {
        content.push(...buildPdfImageGrid(groomingImages, imageMap));
      }
    }

    nextSectionNo += 1;
  }

  // Mục Footer ngày xuất phiếu và chữ ký bác sĩ phụ trách
  content.push(
    {
      columns: [
        { width: '*', text: '' },
        {
          width: 210,
          alignment: 'center',
          stack: [
            { text: `Ngày xuất phiếu: ${exportedAtText}`, italics: true, fontSize: 9.5 },
            { text: 'Bác sĩ phụ trách', bold: true, margin: [0, 4, 0, 0] },
            { text: '(Ký và ghi rõ họ tên)', italics: true, fontSize: 9, color: '#64748b' },
            { text: '\n\n\n' },
            { text: staffFullName, bold: true },
          ],
        },
      ],
      margin: [0, 10, 0, 14],
    },
    {
      text: 'Cảm ơn quý khách đã tin tưởng Phòng khám Thú y VCMOS!',
      alignment: 'center',
      italics: true,
      fontSize: 9,
      color: '#64748b',
    }
  );

  const docDefinition = {
    defaultStyle: { font: 'Roboto', fontSize: 9.5, lineHeight: 1.35 },
    pageMargins: [36, 36, 36, 36],
    styles: {
      clinicName: { fontSize: 15, bold: true, color: '#0d9488' },
      docTitle: { fontSize: 12, bold: true, margin: [0, 4, 0, 12] },
      sectionTitle: { fontSize: 10.5, bold: true, color: '#0f172a', margin: [0, 8, 0, 4] },
      subTitle: { fontSize: 9.5, bold: true, color: '#334155', margin: [0, 4, 0, 3] },
      labelCell: { bold: true, color: '#334155', fillColor: '#f8fafc' },
      th: { bold: true, fillColor: '#e2e8f0', fontSize: 9 },
    },
    content,
  };

  const pdfBuffer = await new Promise((resolve, reject) => {
    const pdfDoc = pdfPrinter.createPdfKitDocument(docDefinition);
    const chunks = [];
    pdfDoc.on('data', (chunk) => chunks.push(chunk));
    pdfDoc.on('end', () => resolve(Buffer.concat(chunks)));
    pdfDoc.on('error', reject);
    pdfDoc.end();
  });

  const fileSuffix = sanitizePdfFilename(order?.code || appointmentServiceId);
  return {
    filename: `phieu-kham-${fileSuffix}.pdf`,
    buffer: pdfBuffer,
  };
};

module.exports = {
  startMedicalConsultation,
  saveDraftMedicalRecord,
  completeMedicalConsultation,
  getMedicalRecordByServiceId,
  getMedicalHistoryByPetId,
  generateMedicalRecordPdf,
};

