const AppointmentOrder = require('../models/AppointmentOrder');
const AppointmentService = require('../models/AppointmentService');
const MedicalRecord = require('../models/MedicalRecord');
const SubtaskRequest = require('../models/SubtaskRequest');
const InpatientRecord = require('../models/InpatientRecord');
const CageAssignment = require('../models/CageAssignment');
const {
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
} = require('../utils/medicalPdf.util');

const httpError = (statusCode, message) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const formatSlotRange = (slotStart, slotEnd) => {
  if (slotStart && slotEnd) return `${slotStart} - ${slotEnd}`;
  if (slotStart) return slotStart;
  return '—';
};

const formatCageDisplay = (cage) => {
  if (!cage || !cage.label) return '—';
  const parts = [cage.label];
  if (cage.size) parts.push(`(${cage.size})`);
  if (cage.isIsolated) parts.push('[Cách ly]');
  return parts.join(' ');
};

// Gom tất cả URL ảnh từ mọi bệnh án, cận lâm sàng, grooming và nhật ký nội trú trong cùng đơn để tải song song
const collectOrderPdfImageUrls = ({ services, medicalRecords, subtasks, inpatientRecords }) => {
  const urls = [];

  for (const record of medicalRecords) {
    if (!Array.isArray(record.imageUrls)) continue;
    for (const url of record.imageUrls) {
      if (typeof url === 'string' && url.trim()) urls.push(url.trim());
    }
  }

  for (const subtask of subtasks) {
    if (typeof subtask.resultImageUrl === 'string' && subtask.resultImageUrl.trim()) {
      urls.push(subtask.resultImageUrl.trim());
    }
  }

  for (const svc of services) {
    const gn = svc.groomingNote;
    if (!hasGroomingNoteContent(gn)) continue;
    if (typeof gn.beforePhotoUrl === 'string' && gn.beforePhotoUrl.trim()) {
      urls.push(gn.beforePhotoUrl.trim());
    }
    if (typeof gn.afterPhotoUrl === 'string' && gn.afterPhotoUrl.trim()) {
      urls.push(gn.afterPhotoUrl.trim());
    }
  }

  for (const inp of inpatientRecords) {
    if (!Array.isArray(inp.dailyLogs)) continue;
    for (const log of inp.dailyLogs) {
      if (!Array.isArray(log.imageUrls)) continue;
      for (const url of log.imageUrls) {
        if (typeof url === 'string' && url.trim()) urls.push(url.trim());
      }
    }
  }

  return urls;
};

// Dựng khối nội dung chi tiết cho 1 bệnh án (SOAP, ảnh lâm sàng, thuốc bác sĩ kê)
const buildMedicalRecordSectionBlocks = (record, imageMap) => {
  const blocks = [
    {
      text: `Bệnh án — Trạng thái: ${
        RECORD_STATUS_LABELS[record.status] || formatDisplayText(record.status)
      } | Cập nhật lúc: ${formatDateTimeVN(record.updatedAt)}`,
      style: 'subTitle',
    },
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
      margin: [0, 2, 0, 8],
    },
  ];

  const examImageUrls = Array.isArray(record.imageUrls)
    ? record.imageUrls.filter((u) => typeof u === 'string' && u.trim())
    : [];
  if (examImageUrls.length > 0) {
    blocks.push(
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

  const prescriptions = Array.isArray(record.prescriptions) ? record.prescriptions : [];
  if (prescriptions.length > 0) {
    blocks.push(
      { text: 'Thuốc bác sĩ kê (không phải hóa đơn cuối):', style: 'subTitle' },
      {
        table: {
          headerRows: 1,
          widths: [24, '*', 54, 60, 72, 46, 86],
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
            ...prescriptions.map((item, idx) => [
              { text: String(idx + 1), alignment: 'center' },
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
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 2, 0, 8],
      }
    );
  }

  return blocks;
};

// Dựng khối Cận lâm sàng / Dịch vụ phụ gắn với 1 dịch vụ khám
const buildSubtasksSectionBlocks = (subtasks, imageMap) => {
  if (!Array.isArray(subtasks) || subtasks.length === 0) return [];

  const blocks = [
    { text: 'Chỉ định & Kết quả Cận lâm sàng / Dịch vụ phụ:', style: 'subTitle' },
    {
      table: {
        headerRows: 1,
        widths: [22, 108, 86, 62, '*'],
        body: [
          [
            { text: 'STT', style: 'th', alignment: 'center' },
            { text: 'Chỉ định', style: 'th' },
            { text: 'Phòng / Thực hiện', style: 'th' },
            { text: 'Trạng thái', style: 'th' },
            { text: 'Kết quả & Thời gian', style: 'th' },
          ],
          ...subtasks.map((st, idx) => {
            const taskName = formatDisplayText(st.serviceId?.name || st.taskType);
            const taskMeta = st.code ? `${st.code}\n${taskName}` : taskName;
            const roomAndStaff = [
              st.roomId?.name || null,
              st.assignedStaffId?.fullName ? `TH: ${st.assignedStaffId.fullName}` : null,
            ]
              .filter(Boolean)
              .join('\n');

            const resultLines = [];
            if (st.instructions) resultLines.push(`Yêu cầu: ${st.instructions}`);
            if (st.resultText) resultLines.push(`Kết quả: ${st.resultText}`);
            if (st.completedAt) resultLines.push(`Hoàn tất: ${formatDateTimeVN(st.completedAt)}`);

            return [
              { text: String(idx + 1), alignment: 'center' },
              taskMeta,
              roomAndStaff || '—',
              SUBTASK_STATUS_LABELS[st.status] || formatDisplayText(st.status),
              resultLines.length > 0 ? resultLines.join('\n') : '—',
            ];
          }),
        ],
      },
      layout: 'lightHorizontalLines',
      margin: [0, 2, 0, 8],
    },
  ];

  const subtaskImages = subtasks
    .filter((st) => typeof st.resultImageUrl === 'string' && st.resultImageUrl.trim())
    .map((st) => ({
      url: st.resultImageUrl.trim(),
      caption: `Ảnh kết quả: ${formatDisplayText(st.serviceId?.name || st.taskType)}`,
    }));

  if (subtaskImages.length > 0) {
    blocks.push(
      { text: 'Ảnh kết quả cận lâm sàng:', style: 'subTitle' },
      ...buildPdfImageGrid(subtaskImages, imageMap)
    );
  }

  return blocks;
};

// Dựng khối Ghi chú chăm sóc / Spa của 1 dịch vụ Grooming
const buildGroomingSectionBlocks = (svc, imageMap) => {
  const gn = svc.groomingNote;
  if (!hasGroomingNoteContent(gn)) return [];

  const serviceName = formatDisplayText(svc.serviceId?.name);
  const blocks = [
    {
      text: `Ghi chú chăm sóc / Spa — Ghi nhận lúc: ${formatDateTimeVN(gn.createdAt)}`,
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
    },
  ];

  const groomingImages = [];
  if (typeof gn.beforePhotoUrl === 'string' && gn.beforePhotoUrl.trim()) {
    groomingImages.push({
      url: gn.beforePhotoUrl.trim(),
      caption: `Ảnh trước khi làm (${serviceName})`,
    });
  }
  if (typeof gn.afterPhotoUrl === 'string' && gn.afterPhotoUrl.trim()) {
    groomingImages.push({
      url: gn.afterPhotoUrl.trim(),
      caption: `Ảnh sau khi làm (${serviceName})`,
    });
  }

  if (groomingImages.length > 0) {
    blocks.push(...buildPdfImageGrid(groomingImages, imageMap));
  }

  return blocks;
};

// Dựng khối Hồ sơ nội trú (hỗ trợ cả trường hợp 1 đơn có nhiều đợt nội trú)
const buildInpatientSectionBlocks = (inpatientRecords, sectionNo, imageMap) => {
  if (!Array.isArray(inpatientRecords) || inpatientRecords.length === 0) return [];

  const blocks = [{ text: `${sectionNo}. HỒ SƠ NỘI TRÚ`, style: 'sectionTitle' }];

  inpatientRecords.forEach((inp, idx) => {
    if (inpatientRecords.length > 1) {
      blocks.push({ text: `Đợt nội trú #${idx + 1}`, style: 'serviceHeader' });
    }

    blocks.push({
      table: {
        widths: [145, '*'],
        body: [
          [
            { text: 'Trạng thái nội trú', style: 'labelCell' },
            {
              text:
                INPATIENT_STATUS_LABELS[inp.status] || formatDisplayText(inp.status),
            },
          ],
          [
            { text: 'Chuồng nội trú', style: 'labelCell' },
            { text: formatCageDisplay(inp.cageId) },
          ],
          [
            { text: 'Bác sĩ điều trị', style: 'labelCell' },
            { text: formatDisplayText(inp.attendingVetId?.fullName) },
          ],
          [
            { text: 'Thời gian nhập / xuất viện', style: 'labelCell' },
            {
              text: `Nhập viện: ${formatDateTimeVN(inp.admittedAt)}  |  Xuất viện: ${
                inp.dischargedAt ? formatDateTimeVN(inp.dischargedAt) : 'Chưa xuất viện'
              }`,
            },
          ],
          [
            { text: 'Chẩn đoán nhập viện', style: 'labelCell' },
            { text: formatDisplayText(inp.initialDiagnosis) },
          ],
          [
            { text: 'Phác đồ điều trị nội trú', style: 'labelCell' },
            { text: formatDisplayText(inp.treatmentPlan) },
          ],
        ],
      },
      layout: 'lightHorizontalLines',
      margin: [0, 2, 0, 8],
    });

    const sortedLogs = [...(inp.dailyLogs || [])].sort((a, b) => {
      if (a.date !== b.date) return a.date > b.date ? 1 : -1;
      return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
    });

    if (sortedLogs.length > 0) {
      blocks.push(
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
        log.imageUrls.forEach((url, imgIdx) => {
          if (typeof url === 'string' && url.trim()) {
            dailyLogImages.push({
              url: url.trim(),
              caption: `Ảnh nhật ký nội trú ${dateLabel} #${imgIdx + 1}`,
            });
          }
        });
      }

      if (dailyLogImages.length > 0) {
        blocks.push(
          { text: 'Ảnh nhật ký nội trú:', style: 'subTitle' },
          ...buildPdfImageGrid(dailyLogImages, imageMap)
        );
      }
    }
  });

  return blocks;
};

/**
 * Xuất PDF Phiếu khám tổng hợp cho cả 1 AppointmentOrder (GET /api/medical-records/order/:orderId/pdf).
 * Bao gồm toàn bộ thông tin đơn hẹn, chủ nuôi, thú cưng, tất cả dịch vụ, bệnh án, đơn thuốc,
 * cận lâm sàng (SubtaskRequest), ghi chú Spa (GroomingNote), hồ sơ nội trú (InpatientRecord)
 * và lịch sử lưu chuồng (CageAssignment) — không bao gồm hóa đơn.
 */
const generateOrderSummaryPdf = async (currentUser, orderId) => {
  const order = await AppointmentOrder.findById(orderId)
    .populate({
      path: 'petId',
      select: 'code name species breed coatColor dob weight notes ownerId',
      populate: { path: 'ownerId', select: 'code fullName phone email' },
    })
    .populate('ownerId', 'code fullName phone email')
    .populate('cancelledBy', 'code fullName')
    .populate('reservedCageId', 'label size zone isIsolated')
    .lean();

  if (!order) {
    throw httpError(404, 'Không tìm thấy đơn lịch hẹn');
  }

  const pet = order.petId || null;
  const owner = order.ownerId || pet?.ownerId || null;

  // BR-23: Chặn IDOR — PetOwner chỉ được xem/tải phiếu khám tổng của đơn thuộc sở hữu của mình
  const orderOwnerId = order.ownerId?._id || order.ownerId || pet?.ownerId?._id || pet?.ownerId;
  if (currentUser.role === 'PetOwner' && String(orderOwnerId) !== String(currentUser.id)) {
    throw httpError(403, 'Bạn không có quyền truy cập phiếu khám của đơn lịch hẹn này');
  }

  // Truy vấn song song tất cả dữ liệu gắn với AppointmentOrder (trừ Invoice)
  const [services, inpatientRecords, cageAssignments] = await Promise.all([
    AppointmentService.find({ orderId: order._id })
      .populate('serviceId', 'code name category')
      .populate('assignedStaffId', 'code fullName role')
      .populate('cancelledBy', 'code fullName')
      .sort({ sequenceNo: 1, createdAt: 1 })
      .lean(),
    InpatientRecord.find({ orderId: order._id })
      .populate('attendingVetId', 'code fullName')
      .populate('cageId', 'label size zone isIsolated')
      .populate('dailyLogs.recordedById', 'code fullName')
      .sort({ admittedAt: 1, createdAt: 1 })
      .lean(),
    CageAssignment.find({ orderId: order._id })
      .populate('cageId', 'label size zone isIsolated')
      .populate('assignedById', 'code fullName')
      .sort({ assignedAt: 1 })
      .lean(),
  ]);

  const serviceIds = services.map((s) => s._id);

  // Truy vấn song song toàn bộ bệnh án & cận lâm sàng theo danh sách dịch vụ (tránh N+1)
  const [medicalRecords, subtasks] =
    serviceIds.length > 0
      ? await Promise.all([
          MedicalRecord.find({ appointmentServiceId: { $in: serviceIds } }).lean(),
          SubtaskRequest.find({ appointmentServiceId: { $in: serviceIds } })
            .populate('serviceId', 'code name')
            .populate('roomId', 'code name')
            .populate('requestedById', 'code fullName')
            .populate('assignedStaffId', 'code fullName')
            .sort({ createdAt: 1 })
            .lean(),
        ])
      : [[], []];

  const medicalRecordByServiceId = new Map(
    medicalRecords.map((rec) => [String(rec.appointmentServiceId), rec])
  );
  const subtasksByServiceId = new Map();
  for (const st of subtasks) {
    const key = String(st.appointmentServiceId);
    if (!subtasksByServiceId.has(key)) subtasksByServiceId.set(key, []);
    subtasksByServiceId.get(key).push(st);
  }

  // Tải song song toàn bộ ảnh đính kèm để nhúng trực tiếp vào PDF
  const allImageUrls = collectOrderPdfImageUrls({
    services,
    medicalRecords,
    subtasks,
    inpatientRecords,
  });
  const imageMap = await loadPdfImageMap(allImageUrls);

  const exportedAtText = formatDateTimeVN(new Date());

  // 1 & 2. Thông tin chung đơn lịch hẹn + Chủ nuôi & Thú cưng
  const orderInfoLines = [
    { text: '1. THÔNG TIN ĐƠN LỊCH HẸN', style: 'sectionTitle' },
    { text: `Mã đơn khám: ${formatDisplayText(order.code)}` },
    { text: `Ngày khám: ${formatDateOnlyVN(order.date)}` },
    { text: `Khung giờ hẹn: ${formatSlotRange(order.slotStart, order.slotEnd)}` },
    {
      text: `Hình thức: ${order.isOnline ? 'Đặt lịch trực tuyến (Online)' : 'Tiếp nhận tại quầy (Walk-in)'}`,
    },
    {
      text: `Trạng thái đơn: ${
        ORDER_STATUS_LABELS[order.derivedStatus] || formatDisplayText(order.derivedStatus)
      }`,
    },
    { text: `Tiếp nhận (Check-in): ${formatDateTimeVN(order.checkedInAt)}` },
    { text: `Hoàn tất đơn lúc: ${formatDateTimeVN(order.endedAt)}` },
  ];

  if (order.reservedCageId?.label) {
    orderInfoLines.push({ text: `Chuồng giữ chỗ dự kiến: ${formatCageDisplay(order.reservedCageId)}` });
  }
  if (order.note) {
    orderInfoLines.push({ text: `Ghi chú tiếp nhận: ${formatDisplayText(order.note)}` });
  }
  if (order.cancelReason) {
    const cancelByText = order.cancelledBy?.fullName ? ` (${order.cancelledBy.fullName})` : '';
    orderInfoLines.push({
      text: `Lý do hủy đơn: ${formatDisplayText(order.cancelReason)}${cancelByText}`,
    });
  }

  const petInfoLines = [
    { text: '2. CHỦ NUÔI & THÚ CƯNG', style: 'sectionTitle' },
    { text: `Chủ nuôi: ${formatDisplayText(owner?.fullName)}` },
    { text: `Số điện thoại: ${formatDisplayText(owner?.phone)}` },
    ...(owner?.email ? [{ text: `Email: ${formatDisplayText(owner.email)}` }] : []),
    { text: `Mã thú cưng: ${formatDisplayText(pet?.code)}` },
    { text: `Tên thú cưng: ${formatDisplayText(pet?.name)}` },
    {
      text: `Loài / Giống: ${formatDisplayText(pet?.species)} / ${formatDisplayText(pet?.breed)}`,
    },
    ...(pet?.coatColor ? [{ text: `Màu lông: ${formatDisplayText(pet.coatColor)}` }] : []),
    { text: `Ngày sinh: ${formatDateOnlyVN(pet?.dob)}` },
    { text: `Cân nặng: ${formatWeightKg(pet?.weight)}` },
    ...(pet?.notes ? [{ text: `Ghi chú thú cưng: ${formatDisplayText(pet.notes)}` }] : []),
  ];

  const content = [
    { text: 'PHÒNG KHÁM THÚ Y VCMOS', style: 'clinicName', alignment: 'center' },
    {
      text: order.code ? `PHIẾU KHÁM TỔNG HỢP (${order.code})` : 'PHIẾU KHÁM TỔNG HỢP',
      style: 'docTitle',
      alignment: 'center',
    },
    {
      columns: [
        { width: '50%', stack: orderInfoLines },
        { width: '50%', stack: petInfoLines },
      ],
      columnGap: 16,
      margin: [0, 0, 0, 12],
    },
  ];

  // 3. Bảng tổng quan tất cả dịch vụ trong đơn
  content.push({ text: '3. DANH SÁCH DỊCH VỤ TRONG ĐƠN', style: 'sectionTitle' });
  if (services.length > 0) {
    content.push({
      table: {
        headerRows: 1,
        widths: [24, '*', 76, 95, 68, 86],
        body: [
          [
            { text: 'STT', style: 'th', alignment: 'center' },
            { text: 'Tên dịch vụ', style: 'th' },
            { text: 'Danh mục', style: 'th' },
            { text: 'Nhân sự phụ trách', style: 'th' },
            { text: 'Trạng thái', style: 'th' },
            { text: 'Ghi chú', style: 'th' },
          ],
          ...services.map((svc, idx) => {
            const baseName = formatDisplayText(svc.serviceId?.name);
            const displayName = svc.isEmergency ? `${baseName} [Khẩn cấp]` : baseName;
            const categoryLabel =
              SERVICE_CATEGORY_LABELS[svc.serviceId?.category] ||
              formatDisplayText(svc.serviceId?.category);
            const noteParts = [];
            if (svc.scheduledStart) {
              noteParts.push(`Lịch: ${formatSlotRange(svc.scheduledStart, svc.scheduledEnd)}`);
            }
            if (svc.cancelReason) {
              noteParts.push(`Hủy: ${svc.cancelReason}`);
            }

            return [
              { text: String(svc.sequenceNo || idx + 1), alignment: 'center' },
              displayName,
              categoryLabel,
              formatDisplayText(svc.assignedStaffId?.fullName),
              SERVICE_STATUS_LABELS[svc.status] || formatDisplayText(svc.status),
              noteParts.length > 0 ? noteParts.join('\n') : '—',
            ];
          }),
        ],
      },
      layout: 'lightHorizontalLines',
      margin: [0, 2, 0, 10],
    });
  } else {
    content.push({
      text: 'Đơn lịch hẹn hiện chưa có dịch vụ nào.',
      italics: true,
      color: '#64748b',
      margin: [0, 0, 0, 10],
    });
  }

  let nextSectionNo = 4;

  // 4. Chi tiết chuyên môn theo từng dịch vụ (Bệnh án, Đơn thuốc, Cận lâm sàng, Ghi chú Spa)
  const detailedServiceBlocks = [];
  for (let i = 0; i < services.length; i += 1) {
    const svc = services[i];
    const svcKey = String(svc._id);
    const rec = medicalRecordByServiceId.get(svcKey) || null;
    const svcSubtasks = subtasksByServiceId.get(svcKey) || [];
    const hasGroom = hasGroomingNoteContent(svc.groomingNote);

    if (!rec && svcSubtasks.length === 0 && !hasGroom) continue;

    const seqLabel = svc.sequenceNo || i + 1;
    const svcName = formatDisplayText(svc.serviceId?.name);
    const staffLabel = svc.assignedStaffId?.fullName
      ? ` — Phụ trách: ${svc.assignedStaffId.fullName}`
      : '';

    detailedServiceBlocks.push({
      text: `Dịch vụ #${seqLabel}: ${svcName}${staffLabel}`,
      style: 'serviceHeader',
    });

    if (rec) {
      detailedServiceBlocks.push(...buildMedicalRecordSectionBlocks(rec, imageMap));
    }
    if (svcSubtasks.length > 0) {
      detailedServiceBlocks.push(...buildSubtasksSectionBlocks(svcSubtasks, imageMap));
    }
    if (hasGroom) {
      detailedServiceBlocks.push(...buildGroomingSectionBlocks(svc, imageMap));
    }
  }

  if (detailedServiceBlocks.length > 0) {
    content.push(
      { text: `${nextSectionNo}. CHI TIẾT KHÁM BỆNH & CHĂM SÓC`, style: 'sectionTitle' },
      ...detailedServiceBlocks
    );
    nextSectionNo += 1;
  }

  // 5. Hồ sơ nội trú (nếu có)
  if (inpatientRecords.length > 0) {
    content.push(...buildInpatientSectionBlocks(inpatientRecords, nextSectionNo, imageMap));
    nextSectionNo += 1;
  }

  // 6. Lịch sử lưu chuồng trong đợt khám (nếu có)
  if (cageAssignments.length > 0) {
    content.push(
      { text: `${nextSectionNo}. LỊCH SỬ LƯU CHUỒNG TRONG ĐỢT KHÁM`, style: 'sectionTitle' },
      {
        table: {
          headerRows: 1,
          widths: [24, 90, 110, 95, 92, 92],
          body: [
            [
              { text: 'STT', style: 'th', alignment: 'center' },
              { text: 'Chuồng', style: 'th' },
              { text: 'Khu vực', style: 'th' },
              { text: 'Người xếp chuồng', style: 'th' },
              { text: 'Bắt đầu lưu', style: 'th' },
              { text: 'Trả chuồng', style: 'th' },
            ],
            ...cageAssignments.map((ca, idx) => [
              { text: String(idx + 1), alignment: 'center' },
              formatCageDisplay(ca.cageId),
              CAGE_ZONE_LABELS[ca.cageId?.zone] || formatDisplayText(ca.cageId?.zone),
              formatDisplayText(ca.assignedById?.fullName),
              formatDateTimeVN(ca.assignedAt),
              ca.releasedAt ? formatDateTimeVN(ca.releasedAt) : 'Đang lưu chuồng',
            ]),
          ],
        },
        layout: 'lightHorizontalLines',
        margin: [0, 2, 0, 10],
      }
    );
    nextSectionNo += 1;
  }

  // Tổng hợp danh sách nhân sự tham gia thực hiện trong đơn để hiển thị ở footer
  const participantNames = [
    ...new Set(
      [
        ...services.map((s) => s.assignedStaffId?.fullName),
        ...inpatientRecords.map((inp) => inp.attendingVetId?.fullName),
      ].filter((name) => typeof name === 'string' && name.trim())
    ),
  ];

  // Footer ngày xuất phiếu & chữ ký xác nhận
  content.push(
    {
      columns: [
        {
          width: '*',
          stack:
            participantNames.length > 0
              ? [
                  { text: 'Nhân sự thực hiện trong đợt khám:', bold: true, fontSize: 9 },
                  {
                    text: participantNames.join(', '),
                    fontSize: 9,
                    color: '#334155',
                    margin: [0, 2, 0, 0],
                  },
                ]
              : [{ text: '' }],
          margin: [0, 10, 12, 0],
        },
        {
          width: 210,
          alignment: 'center',
          stack: [
            { text: `Ngày xuất phiếu: ${exportedAtText}`, italics: true, fontSize: 9.5 },
            { text: 'Đại diện Phòng khám Thú y VCMOS', bold: true, margin: [0, 4, 0, 0] },
            { text: '(Ký và ghi rõ họ tên)', italics: true, fontSize: 9, color: '#64748b' },
            { text: '\n\n\n' },
            { text: participantNames.length === 1 ? participantNames[0] : 'Phòng khám Thú y VCMOS', bold: true },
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
    styles: PDF_DOC_STYLES,
    content,
  };

  const pdfBuffer = await renderPdfBuffer(docDefinition);
  const fileSuffix = sanitizePdfFilename(order.code || orderId, 'appointment-order');
  return {
    filename: `phieu-kham-tong-${fileSuffix}.pdf`,
    buffer: pdfBuffer,
  };
};

module.exports = {
  generateOrderSummaryPdf,
};
