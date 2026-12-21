const { isValidObjectId } = require('mongoose');
const AppointmentService = require('../models/AppointmentService');
const AppointmentOrder = require('../models/AppointmentOrder');
const Service = require('../models/Service');
const User = require('../models/User');
const Invoice = require('../models/Invoice');

const BLOCKED_ORDER_STATUSES = ['Done', 'Cancelled', 'Overdue'];
// Lễ tân chỉ thêm dịch vụ khi thú cưng đang ở phòng khám (đã check-in, chưa thanh toán xong)
const RECEPTION_ADD_SERVICE_ORDER_STATUSES = ['CheckedIn', 'InProgress', 'WaitOwner'];
const BLOCKED_SERVICE_STATUSES = ['InProgress', 'Done', 'Cancelled', 'Overdue'];
const CLINICAL_STAFF_ROLES = ['Veterinarian', 'Groomer'];
const SERVICE_STATUSES = ['Booked', 'Waiting', 'InProgress', 'Done', 'Cancelled', 'Overdue'];

const DEFAULT_ONLY_FIELDS = [
  'preferredStaffId',
  'assignedStaffId',
  'status',
  'queueNo',
  'enqueueAt',
  'dequeueAt',
  'groomingNote',
];

// Các trường của lịch hẹn không được truyền vào khi đặt lịch (dùng giá trị mặc định / sinh tự động)
const BOOKING_ORDER_DEFAULT_ONLY_FIELDS = ['code', 'isOnline', 'derivedStatus', 'checkedInAt', 'slotEnd'];

// Mỗi dịch vụ trong lịch đặt: ngoài các trường mặc định (kể cả preferredStaffId, assignedStaffId),
// orderId và giờ dự kiến cũng không được truyền khi đặt online (BE tự tính từ slotStart + defaultDuration)
const BOOKING_SERVICE_DEFAULT_ONLY_FIELDS = [
  ...DEFAULT_ONLY_FIELDS,
  'orderId',
  'scheduledStart',
  'scheduledEnd',
];

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const CLINIC_OPEN_TIME = '08:00';
const CLINIC_CLOSE_TIME = '21:00';
const CLINIC_CLOSE_MINUTES = 21 * 60;
const DEFAULT_SERVICE_DURATION = 30;
const CANCEL_REASON_MAX_LENGTH = 200;

const todayVN = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

const currentTimeVN = () =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());

const parseTimeToMinutes = (timeStr) => {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
};

const createError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

// Ngày phải có thật trong lịch (vd: 2026-02-30 là không hợp lệ)
const isRealDate = (str) => {
  const d = new Date(`${str}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str;
};

/**
 * Kiểm tra dữ liệu trước khi gọi `createOnlineAppointmentService`.
 * Trả về payload đã kiểm tra nếu hợp lệ, ném lỗi (có `statusCode`) nếu không hợp lệ.
 *
 * Các trường `preferredStaffId`, `assignedStaffId`, `status`, `queueNo`,
 * `enqueueAt`, `dequeueAt`, `groomingNote` không được phép truyền vào.
 *
 * @param {Object} payload - { orderId, serviceId, sequenceNo?, isEmergency? }
 * @returns {Promise<Object>} payload
 * @throws {Error} lỗi với `statusCode` 400 | 404 | 409 và thông báo tiếng Việt
 */
async function validateCreateOnlineAppointmentService(payload) {
  const data = payload || {};
  const { orderId, serviceId, sequenceNo, isEmergency } = data;

  // 1. Các trường không được phép truyền vào (dùng giá trị mặc định)
  const forbidden = DEFAULT_ONLY_FIELDS.filter((field) => data[field] !== undefined);
  if (forbidden.length > 0) {
    throw createError(`Không được truyền các trường: ${forbidden.join(', ')}`);
  }

  // 2. Kiểm tra định dạng
  if (!orderId) throw createError('orderId là bắt buộc');
  if (!isValidObjectId(orderId)) throw createError('orderId không hợp lệ');

  if (!serviceId) throw createError('serviceId là bắt buộc');
  if (!isValidObjectId(serviceId)) throw createError('serviceId không hợp lệ');

  if (sequenceNo !== undefined && (!Number.isInteger(sequenceNo) || sequenceNo < 1)) {
    throw createError('sequenceNo phải là số nguyên dương');
  }

  if (isEmergency !== undefined && typeof isEmergency !== 'boolean') {
    throw createError('isEmergency phải là true hoặc false');
  }

  // 3. Kiểm tra lịch hẹn
  const order = await AppointmentOrder.findById(orderId).select('isOnline derivedStatus').lean();
  if (!order) throw createError('Không tìm thấy lịch hẹn', 404);
  if (!order.isOnline) throw createError('Lịch hẹn này không phải lịch hẹn online');
  if (BLOCKED_ORDER_STATUSES.includes(order.derivedStatus)) {
    throw createError(`Không thể thêm dịch vụ vào lịch hẹn có trạng thái "${order.derivedStatus}"`);
  }

  // 4. Kiểm tra dịch vụ
  const service = await Service.findById(serviceId).select('status category').lean();
  if (!service) throw createError('Không tìm thấy dịch vụ', 404);
  if (service.status !== 'Active') throw createError('Dịch vụ hiện không hoạt động');
  if (service.category === 'Inpatient') {
    throw createError('Dịch vụ nội trú chỉ được chỉ định bởi bác sĩ sau khi khám, không thể đặt trực tiếp');
  }

  // 5. Kiểm tra trùng số thứ tự (nếu có truyền)
  if (sequenceNo !== undefined) {
    const duplicated = await AppointmentService.exists({ orderId, sequenceNo });
    if (duplicated) throw createError('Số thứ tự dịch vụ đã tồn tại trong lịch hẹn này', 409);
  }

  return data;
}

/**
 * Kiểm tra dữ liệu trước khi Lễ tân thêm 1 dịch vụ vào lịch hẹn (`createReceptionAppointmentService`).
 *
 * - Chỉ thêm cho đơn có thú cưng đang ở phòng khám: CheckedIn, InProgress, WaitOwner.
 * - Đơn đã lập hóa đơn thì không thêm được (hóa đơn đã chốt danh sách dịch vụ, mỗi đơn 1 hóa đơn).
 * - Không nhận sequenceNo, giờ dự kiến và các trường mặc định; người phụ trách phân công sau qua assign-staff.
 *
 * @param {Object} payload - { orderId, serviceId, isEmergency? }
 * @returns {Promise<{ orderId: string, serviceId: string, isEmergency?: boolean, orderStatus: string }>}
 * @throws {Error} lỗi với `statusCode` 400 | 404 | 409 và thông báo tiếng Việt
 */
async function validateCreateReceptionAppointmentService(payload) {
  const data = payload || {};
  const { orderId, serviceId, isEmergency } = data;

  const forbidden = [...DEFAULT_ONLY_FIELDS, 'sequenceNo', 'scheduledStart', 'scheduledEnd'].filter(
    (field) => data[field] !== undefined
  );
  if (forbidden.length > 0) {
    throw createError(`Không được truyền các trường: ${forbidden.join(', ')}`);
  }

  if (!orderId) throw createError('orderId là bắt buộc');
  if (!isValidObjectId(orderId)) throw createError('orderId không hợp lệ');
  if (!serviceId) throw createError('serviceId là bắt buộc');
  if (!isValidObjectId(serviceId)) throw createError('serviceId không hợp lệ');
  if (isEmergency !== undefined && typeof isEmergency !== 'boolean') {
    throw createError('isEmergency phải là true hoặc false');
  }

  const order = await AppointmentOrder.findById(orderId).select('derivedStatus date slotStart').lean();
  if (!order) throw createError('Không tìm thấy lịch hẹn', 404);
  if (!RECEPTION_ADD_SERVICE_ORDER_STATUSES.includes(order.derivedStatus)) {
    throw createError(
      order.derivedStatus === 'Booked'
        ? 'Khách chưa check-in: chỉ thêm dịch vụ khi thú cưng đã được tiếp nhận tại phòng khám'
        : `Không thể thêm dịch vụ vào lịch hẹn đang ở trạng thái "${order.derivedStatus}"`,
      409
    );
  }

  const invoiced = await Invoice.exists({ orderId });
  if (invoiced) {
    throw createError('Lịch hẹn đã lập hóa đơn nên không thể thêm dịch vụ', 409);
  }

  const service = await Service.findById(serviceId).select('status category defaultDuration').lean();
  if (!service) throw createError('Không tìm thấy dịch vụ', 404);
  if (service.status !== 'Active') throw createError('Dịch vụ hiện không hoạt động');
  if (service.category === 'Inpatient') {
    throw createError('Dịch vụ nội trú chỉ được chỉ định bởi bác sĩ sau khi khám, không thể đặt trực tiếp');
  }

  return {
    orderId,
    serviceId,
    isEmergency,
    orderStatus: order.derivedStatus,
    orderDate: order.date,
    orderSlotStart: order.slotStart || null,
    duration: service.defaultDuration,
  };
}

/**
 * Kiểm tra dữ liệu trước khi gọi `createOnlineBooking`.
 * Trả về payload đã kiểm tra nếu hợp lệ, ném lỗi (có `statusCode`) nếu không hợp lệ.
 *
 * Việc thú cưng có tồn tại / thuộc về chủ nuôi và chống đặt trùng trong ngày
 * do `createOnlineAppointment` xử lý, không kiểm tra lại ở đây.
 * Khách hàng không tự chọn nhân sự (`preferredStaffId` / `assignedStaffId`) khi đặt online.
 *
 * @param {Object} payload - { petId, date, note?, slotStart?, services: [{ serviceId, sequenceNo?, isEmergency? }] }
 * @returns {Promise<Object>} payload
 * @throws {Error} lỗi với `statusCode` 400 | 404 | 409 và thông báo tiếng Việt
 */
async function validateCreateOnlineBooking(payload) {
  const data = payload || {};
  const { petId, date, note, slotStart, services } = data;

  // 1. Các trường của lịch hẹn không được phép truyền vào
  const forbidden = BOOKING_ORDER_DEFAULT_ONLY_FIELDS.filter((field) => data[field] !== undefined);
  if (forbidden.length > 0) {
    throw createError(`Không được truyền các trường: ${forbidden.join(', ')}`);
  }

  // 2. Kiểm tra thông tin lịch hẹn
  if (!petId) throw createError('petId là bắt buộc');
  if (!isValidObjectId(petId)) throw createError('petId không hợp lệ');

  if (!date) throw createError('date là bắt buộc');
  if (typeof date !== 'string' || !DATE_REGEX.test(date) || !isRealDate(date)) {
    throw createError('date phải có định dạng YYYY-MM-DD và là ngày hợp lệ');
  }

  if (note !== undefined && typeof note !== 'string') {
    throw createError('note phải là chuỗi');
  }

  let cleanSlotStart;
  if (slotStart !== undefined && slotStart !== null && slotStart !== '') {
    if (typeof slotStart !== 'string' || !TIME_REGEX.test(slotStart.trim())) {
      throw createError('slotStart phải có định dạng HH:mm (ví dụ: 09:00)');
    }
    cleanSlotStart = slotStart.trim();
    if (cleanSlotStart < CLINIC_OPEN_TIME || cleanSlotStart >= CLINIC_CLOSE_TIME) {
      throw createError(`Giờ hẹn phải nằm trong khung giờ làm việc (${CLINIC_OPEN_TIME} - ${CLINIC_CLOSE_TIME})`);
    }
    if (date < todayVN()) {
      throw createError('Ngày hẹn không được ở trong quá khứ');
    }
    if (date === todayVN() && cleanSlotStart <= currentTimeVN()) {
      throw createError('Giờ hẹn không được ở trong quá khứ');
    }
  }

  // 3. Kiểm tra danh sách dịch vụ
  if (!Array.isArray(services) || services.length === 0) {
    throw createError('Lịch hẹn phải có ít nhất một dịch vụ');
  }

  services.forEach((item, i) => {
    const label = `services[${i}]`;

    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw createError(`${label} không hợp lệ`);
    }

    const forbiddenInItem = BOOKING_SERVICE_DEFAULT_ONLY_FIELDS.filter((f) => item[f] !== undefined);
    if (forbiddenInItem.length > 0) {
      throw createError(`${label}: không được truyền các trường: ${forbiddenInItem.join(', ')}`);
    }

    if (!item.serviceId) throw createError(`${label}: serviceId là bắt buộc`);
    if (!isValidObjectId(item.serviceId)) throw createError(`${label}: serviceId không hợp lệ`);

    if (item.sequenceNo !== undefined && (!Number.isInteger(item.sequenceNo) || item.sequenceNo < 1)) {
      throw createError(`${label}: sequenceNo phải là số nguyên dương`);
    }

    if (item.isEmergency !== undefined && typeof item.isEmergency !== 'boolean') {
      throw createError(`${label}: isEmergency phải là true hoặc false`);
    }
  });

  // 4. Kiểm tra trùng số thứ tự: mô phỏng đúng cách `createOnlineBooking` tạo dịch vụ tuần tự
  //    (không truyền sequenceNo => tự tăng = số lớn nhất hiện có + 1)
  const usedSeq = new Set();
  let maxSeq = 0;
  services.forEach((item, i) => {
    let seq = item.sequenceNo;
    if (seq === undefined) {
      seq = maxSeq + 1;
    } else if (usedSeq.has(seq)) {
      throw createError(`services[${i}]: Số thứ tự dịch vụ bị trùng trong lịch hẹn này`, 409);
    }
    usedSeq.add(seq);
    maxSeq = Math.max(maxSeq, seq);
  });

  // 5. Kiểm tra dịch vụ tồn tại và đang hoạt động (1 truy vấn cho tất cả)
  const serviceIds = [...new Set(services.map((s) => String(s.serviceId)))];
  const found = await Service.find({ _id: { $in: serviceIds } })
    .select('status category defaultDuration')
    .lean();
  const serviceMap = new Map(found.map((s) => [String(s._id), s]));

  let totalDurationMinutes = 0;
  services.forEach((item, i) => {
    const service = serviceMap.get(String(item.serviceId));
    if (!service) throw createError(`services[${i}]: Không tìm thấy dịch vụ`, 404);
    if (service.status !== 'Active') throw createError(`services[${i}]: Dịch vụ hiện không hoạt động`);
    if (service.category === 'Inpatient') {
      throw createError(
        `services[${i}]: Dịch vụ nội trú chỉ được chỉ định bởi bác sĩ sau khi khám, không thể đặt trực tiếp`
      );
    }

    const duration = Number(service.defaultDuration) > 0 ? Number(service.defaultDuration) : DEFAULT_SERVICE_DURATION;
    totalDurationMinutes += duration;
  });

  if (cleanSlotStart !== undefined) {
    const endMinutes = parseTimeToMinutes(cleanSlotStart) + totalDurationMinutes;
    if (endMinutes > CLINIC_CLOSE_MINUTES) {
      throw createError(`Tổng thời lượng dịch vụ vượt quá giờ đóng cửa phòng khám (${CLINIC_CLOSE_TIME})`);
    }
  }

  return data;
}

/**
 * Kiểm tra dữ liệu khi Lễ tân (Receptionist) xem danh sách dịch vụ của 1 đơn lịch hẹn.
 */
async function validateGetServicesByOrderId(orderId) {
  if (!orderId) throw createError('orderId là bắt buộc');
  if (!isValidObjectId(orderId)) throw createError('orderId không hợp lệ');

  const orderExists = await AppointmentOrder.exists({ _id: orderId });
  if (!orderExists) throw createError('Không tìm thấy lịch hẹn', 404);

  return orderId;
}

/**
 * Kiểm tra dữ liệu khi Lễ tân (Receptionist) phân công Bác sĩ / Groomer cho 1 dịch vụ trong lịch hẹn.
 *
 * @param {string} appointmentServiceId - ID của AppointmentService trên params
 * @param {Object} payload - { assignedStaffId }
 */
async function validateAssignStaffToService(appointmentServiceId, payload) {
  if (!appointmentServiceId || !isValidObjectId(appointmentServiceId)) {
    throw createError('ID dịch vụ lịch hẹn không hợp lệ');
  }

  const data = payload || {};
  const { assignedStaffId } = data;

  if (!assignedStaffId) {
    throw createError('assignedStaffId là bắt buộc');
  }
  if (!isValidObjectId(assignedStaffId)) {
    throw createError('assignedStaffId không hợp lệ');
  }

  // 1. Kiểm tra bản ghi dịch vụ trong lịch hẹn có tồn tại không
  const appointmentService = await AppointmentService.findById(appointmentServiceId)
    .select('orderId status serviceId scheduledStart')
    .lean();
  if (!appointmentService) {
    throw createError('Không tìm thấy dịch vụ trong lịch hẹn', 404);
  }

  // Không cho phân công lại nếu dịch vụ đang thực hiện hoặc đã kết thúc
  if (BLOCKED_SERVICE_STATUSES.includes(appointmentService.status)) {
    throw createError(
      `Không thể phân công nhân sự cho dịch vụ đang ở trạng thái "${appointmentService.status}"`,
      409
    );
  }

  // 2. Kiểm tra đơn lịch hẹn đã Check-in và chưa đóng (chỉ phân công sau khi khách đã Check-in)
  const order = await AppointmentOrder.findById(appointmentService.orderId)
    .select('derivedStatus date slotStart')
    .lean();
  if (!order) {
    throw createError('Không tìm thấy lịch hẹn', 404);
  }
  if (order.derivedStatus === 'Booked') {
    throw createError(
      'Vui lòng thực hiện Check-in lịch hẹn trước khi phân công bác sĩ hoặc nhân sự',
      400
    );
  }
  if (BLOCKED_ORDER_STATUSES.includes(order.derivedStatus)) {
    throw createError(
      `Không thể phân công nhân sự cho lịch hẹn đang ở trạng thái "${order.derivedStatus}"`,
      409
    );
  }

  // 3. Kiểm tra nhân sự được chọn có tồn tại, đang Active và đúng role Bác sĩ / Groomer khớp loại dịch vụ
  const staff = await User.findById(assignedStaffId).select('fullName role status').lean();
  if (!staff) {
    throw createError('Không tìm thấy nhân viên được phân công', 404);
  }
  if (!CLINICAL_STAFF_ROLES.includes(staff.role)) {
    throw createError('Nhân sự được phân công phải có vai trò Veterinarian hoặc Groomer');
  }
  if (staff.status !== 'Active') {
    throw createError('Nhân sự được phân công hiện không ở trạng thái hoạt động (Active)');
  }

  if (appointmentService.serviceId && typeof Service.findById === 'function') {
    const service = await Service.findById(appointmentService.serviceId)
      .select('name category requiredRole')
      .lean();
    if (service) {
      const { resolveServiceRequiredRole } = require('../services/service.service');
      const expectedRole = resolveServiceRequiredRole(service);
      if (expectedRole && staff.role !== expectedRole) {
        throw createError(
          `Dịch vụ "${service.name}" (${service.category}) chỉ được phân công cho nhân sự có vai trò ${expectedRole}`
        );
      }
    }
  }

  if (order.date) {
    const {
      findStaffBusyBlock,
      getShiftFromTime,
      currentTimeVN,
    } = require('../services/staffSchedule.service');
    const targetShift = getShiftFromTime(
      appointmentService.scheduledStart || order.slotStart || currentTimeVN()
    );
    const busyBlock = await findStaffBusyBlock({
      staffId: assignedStaffId,
      date: order.date,
      shift: targetShift,
    });
    if (busyBlock) {
      throw createError(
        `Nhân sự "${staff.fullName}" đã báo bận vào ca ${targetShift} ngày ${order.date}`,
        409
      );
    }
  }

  return {
    appointmentServiceId,
    assignedStaffId,
    orderStatus: order.derivedStatus,
  };
}

/**
 * Kiểm tra dữ liệu khi lấy danh sách dịch vụ được phân công cho 1 nhân viên (Bác sĩ / Groomer).
 * Trả về payload đã kiểm tra nếu hợp lệ, ném lỗi (có `statusCode`) nếu không hợp lệ.
 *
 * @param {Object} payload - { assignedStaffId, status? }
 * @returns {Promise<{ assignedStaffId: string, status?: string }>}
 * @throws {Error} lỗi với `statusCode` 400 | 404 và thông báo tiếng Việt
 */
async function validateGetServicesByAssignedStaffId(payload) {
  const data = payload || {};
  const { assignedStaffId, status } = data;

  // 1. Kiểm tra định dạng
  if (!assignedStaffId) throw createError('assignedStaffId là bắt buộc');
  if (!isValidObjectId(assignedStaffId)) throw createError('assignedStaffId không hợp lệ');

  if (status !== undefined && !SERVICE_STATUSES.includes(status)) {
    throw createError(`status phải là một trong: ${SERVICE_STATUSES.join(', ')}`);
  }

  // 2. Kiểm tra nhân viên tồn tại và đúng role Bác sĩ / Groomer
  //    (không bắt buộc Active để vẫn xem được lịch sử của nhân viên đã ngừng hoạt động)
  const staff = await User.findById(assignedStaffId).select('role').lean();
  if (!staff) throw createError('Không tìm thấy nhân viên', 404);
  if (!CLINICAL_STAFF_ROLES.includes(staff.role)) {
    throw createError('Nhân viên phải có vai trò Veterinarian hoặc Groomer');
  }

  return { assignedStaffId, status };
}

/**
 * Kiểm tra dữ liệu khi PetOwner hoặc Lễ tân hủy 1 dịch vụ lẻ trong lịch hẹn (UC-18, BR-07).
 */
async function validateCancelAppointmentService(appointmentServiceId, payload) {
  if (!appointmentServiceId || !isValidObjectId(appointmentServiceId)) {
    throw createError('ID dịch vụ lịch hẹn không hợp lệ');
  }

  const data = payload || {};
  const rawReason = data.reason !== undefined ? data.reason : data.cancelReason;

  if (rawReason === undefined || rawReason === null || rawReason === '') {
    throw createError('Vui lòng nhập lý do hủy');
  }
  if (typeof rawReason !== 'string') {
    throw createError('Lý do hủy phải là chuỗi');
  }

  const cleanReason = rawReason.trim();
  if (!cleanReason) {
    throw createError('Vui lòng nhập lý do hủy');
  }
  if (cleanReason.length > CANCEL_REASON_MAX_LENGTH) {
    throw createError(`Lý do hủy tối đa ${CANCEL_REASON_MAX_LENGTH} ký tự`);
  }

  return {
    appointmentServiceId,
    reason: cleanReason,
  };
}

/**
 * Kiểm tra dữ liệu trước khi gọi `updateAppointmentServiceStatus`.
 * Trả về payload đã kiểm tra nếu hợp lệ, ném lỗi (có `statusCode`) nếu không hợp lệ.
 *
 * Không kiểm tra quyền hay luật chuyển trạng thái (giống service): chỉ kiểm tra định dạng,
 * sự tồn tại của dịch vụ / lịch hẹn và lịch hẹn chưa kết thúc.
 *
 * @param {string} appointmentServiceId - ID của AppointmentService trên params
 * @param {Object} payload - { status }
 * @returns {Promise<{ appointmentServiceId: string, status: string }>}
 * @throws {Error} lỗi với `statusCode` 400 | 404 | 409 và thông báo tiếng Việt
 */
async function validateUpdateAppointmentServiceStatus(appointmentServiceId, payload) {
  if (!appointmentServiceId || !isValidObjectId(appointmentServiceId)) {
    throw createError('ID dịch vụ lịch hẹn không hợp lệ');
  }

  const data = payload || {};
  const { status } = data;

  // 1. Kiểm tra định dạng
  if (!status) throw createError('status là bắt buộc');
  if (typeof status !== 'string' || !SERVICE_STATUSES.includes(status)) {
    throw createError(`status phải là một trong: ${SERVICE_STATUSES.join(', ')}`);
  }

  // 2. Kiểm tra dịch vụ trong lịch hẹn tồn tại
  const appointmentService = await AppointmentService.findById(appointmentServiceId)
    .select('orderId')
    .lean();
  if (!appointmentService) {
    throw createError('Không tìm thấy dịch vụ trong lịch hẹn', 404);
  }

  // 3. Kiểm tra lịch hẹn tồn tại và chưa kết thúc
  const order = await AppointmentOrder.findById(appointmentService.orderId)
    .select('derivedStatus')
    .lean();
  if (!order) {
    throw createError('Không tìm thấy lịch hẹn', 404);
  }
  if (BLOCKED_ORDER_STATUSES.includes(order.derivedStatus)) {
    throw createError(
      `Không thể cập nhật dịch vụ của lịch hẹn đang ở trạng thái "${order.derivedStatus}"`,
      409
    );
  }

  return { appointmentServiceId, status };
}

// ---------------------------------------------------------------------------
// Grooming note (ghi chú chăm sóc) - Groomer
// ---------------------------------------------------------------------------
const GROOMING_NOTE_ALLOWED_SERVICE_STATUSES = ['InProgress', 'Done'];
const GROOMING_NOTE_TEXT_FIELDS = ['beforeNote', 'afterNote', 'recommendations'];
const GROOMING_NOTE_PHOTO_FIELDS = ['beforePhoto', 'afterPhoto']; // file upload, URL do Cloudinary trả về
const GROOMING_NOTE_TEXT_MAX_LENGTH = 1000;

/**
 * Tìm dịch vụ lịch hẹn và đảm bảo nó được phân công cho đúng Groomer đang đăng nhập (chống IDOR).
 */
async function loadServiceAssignedToGroomer(appointmentServiceId, groomerId) {
  const appointmentService = await AppointmentService.findById(appointmentServiceId)
    .select('assignedStaffId status groomingNote')
    .lean();
  if (!appointmentService) {
    throw createError('Không tìm thấy dịch vụ trong lịch hẹn', 404);
  }
  if (String(appointmentService.assignedStaffId) !== String(groomerId)) {
    throw createError('Bạn chỉ có thể thao tác trên dịch vụ được phân công cho mình', 403);
  }
  return appointmentService;
}

/**
 * Kiểm tra dữ liệu khi nhân sự bắt đầu thực hiện (status -> 'InProgress') 1 dịch vụ trong lịch hẹn.
 * - Phải đúng nhân viên được phân công (chống IDOR).
 * - Dịch vụ phải đang ở trạng thái 'Waiting' (đã check-in & phân công).
 * - Đảm bảo thứ tự dịch vụ BR-12: mọi dịch vụ đứng trước (sequenceNo nhỏ hơn) phải đã Done/Cancelled.
 */
async function validateStartAppointmentService(appointmentServiceId, staffId) {
  if (!appointmentServiceId || !isValidObjectId(appointmentServiceId)) {
    throw createError('ID dịch vụ lịch hẹn không hợp lệ');
  }
  if (!staffId || !isValidObjectId(staffId)) {
    throw createError('staffId không hợp lệ');
  }

  const appointmentService = await AppointmentService.findById(appointmentServiceId)
    .select('orderId assignedStaffId status sequenceNo')
    .lean();
  if (!appointmentService) {
    throw createError('Không tìm thấy dịch vụ trong lịch hẹn', 404);
  }

  if (
    !appointmentService.assignedStaffId ||
    String(appointmentService.assignedStaffId) !== String(staffId)
  ) {
    throw createError('Bạn chỉ có thể thao tác trên dịch vụ được phân công cho mình', 403);
  }

  if (appointmentService.status !== 'Waiting') {
    throw createError(
      `Chỉ có thể bắt đầu dịch vụ đang ở trạng thái chờ (Waiting), hiện tại: "${appointmentService.status}"`,
      409
    );
  }

  // BR-12: Kiểm tra thứ tự dịch vụ trong cùng đơn
  if (typeof appointmentService.sequenceNo === 'number') {
    const unfinishedPreviousService = await AppointmentService.findOne({
      orderId: appointmentService.orderId,
      sequenceNo: { $lt: appointmentService.sequenceNo },
      status: { $nin: ['Done', 'Cancelled'] },
    })
      .populate('serviceId', 'name')
      .lean();

    if (unfinishedPreviousService) {
      const prevName =
        unfinishedPreviousService.serviceId?.name || `#${unfinishedPreviousService.sequenceNo}`;
      throw createError(
        `Không thể bắt đầu: Dịch vụ đứng trước "${prevName}" (thứ tự #${unfinishedPreviousService.sequenceNo}) chưa hoàn thành`,
        409
      );
    }
  }

  return validateUpdateAppointmentServiceStatus(appointmentServiceId, { status: 'InProgress' });
}

/**
 * Kiểm tra dữ liệu khi Groomer hoàn thành (status -> 'Done') 1 dịch vụ trong lịch hẹn.
 *
 * Quy tắc:
 * - Dịch vụ phải được phân công cho chính Groomer đang đăng nhập (chống IDOR).
 * - Dịch vụ phải đang 'InProgress' (không thể nhảy từ Booked/Waiting sang Done).
 * - Lịch hẹn cha chưa kết thúc (Done / Cancelled / Overdue) - kiểm tra lại bằng
 *   validateUpdateAppointmentServiceStatus.
 *
 * @param {string} appointmentServiceId - ID của AppointmentService trên params
 * @param {string} groomerId - Id Groomer đang đăng nhập (lấy từ token)
 * @returns {Promise<{ appointmentServiceId: string, status: 'Done' }>}
 * @throws {Error} lỗi với `statusCode` 400 | 403 | 404 | 409 và thông báo tiếng Việt
 */
async function validateCompleteAppointmentService(appointmentServiceId, groomerId) {
  if (!appointmentServiceId || !isValidObjectId(appointmentServiceId)) {
    throw createError('ID dịch vụ lịch hẹn không hợp lệ');
  }
  if (!groomerId || !isValidObjectId(groomerId)) {
    throw createError('groomerId không hợp lệ');
  }

  const appointmentService = await loadServiceAssignedToGroomer(appointmentServiceId, groomerId);

  if (appointmentService.status !== 'InProgress') {
    throw createError(
      `Chỉ có thể hoàn thành dịch vụ đang thực hiện (InProgress), hiện tại: "${appointmentService.status}"`,
      409
    );
  }

  return validateUpdateAppointmentServiceStatus(appointmentServiceId, { status: 'Done' });
}

/**
 * Kiểm tra dữ liệu khi Groomer tạo ghi chú chăm sóc (GroomingNote) cho 1 dịch vụ.
 *
 * Request là JSON hoặc multipart/form-data:
 * - Text (body): beforeNote, afterNote, recommendations
 * - Ảnh (file, do multer xử lý): beforePhoto, afterPhoto -> service tải lên Cloudinary và lưu URL
 *   vào beforePhotoUrl / afterPhotoUrl. URL ảnh không được truyền trực tiếp qua body.
 *
 * Quy tắc:
 * - Phải có ít nhất 1 trường text có nội dung hoặc 1 ảnh.
 * - Dịch vụ phải được phân công cho chính Groomer, đang 'InProgress' hoặc 'Done'.
 * - Mỗi dịch vụ chỉ có 1 ghi chú.
 * - Toàn bộ kiểm tra diễn ra TRƯỚC khi tải ảnh lên để không sinh ảnh mồ côi trên Cloudinary.
 *
 * @param {string} appointmentServiceId - ID của AppointmentService trên params
 * @param {string} groomerId - Id Groomer đang đăng nhập (lấy từ token)
 * @param {Object} payload - req.body
 * @param {Object} [files] - req.files từ multer: { beforePhoto?: [file], afterPhoto?: [file] }
 * @returns {Promise<{ appointmentServiceId: string, groomerId: string, note: Object, photos: Object }>}
 * @throws {Error} lỗi với `statusCode` 400 | 403 | 404 | 409 và thông báo tiếng Việt
 */
async function validateCreateGroomingNote(appointmentServiceId, groomerId, payload, files) {
  if (!appointmentServiceId || !isValidObjectId(appointmentServiceId)) {
    throw createError('ID dịch vụ lịch hẹn không hợp lệ');
  }
  if (!groomerId || !isValidObjectId(groomerId)) {
    throw createError('groomerId không hợp lệ');
  }

  const data = payload === undefined || payload === null ? {} : payload;
  if (typeof data !== 'object' || Array.isArray(data)) {
    throw createError('Dữ liệu ghi chú không hợp lệ');
  }

  // 1. Chỉ cho phép các trường text của ghi chú (ảnh đi qua file, không qua body)
  const unknown = Object.keys(data).filter((field) => !GROOMING_NOTE_TEXT_FIELDS.includes(field));
  if (unknown.length > 0) {
    throw createError(`Không được truyền các trường: ${unknown.join(', ')}`);
  }

  // 2. Kiểm tra định dạng các trường text (bỏ qua trường rỗng)
  const note = {};
  GROOMING_NOTE_TEXT_FIELDS.forEach((field) => {
    const value = data[field];
    if (value === undefined || value === null) return;
    if (typeof value !== 'string') throw createError(`${field} phải là chuỗi`);
    const clean = value.trim();
    if (!clean) return;
    if (clean.length > GROOMING_NOTE_TEXT_MAX_LENGTH) {
      throw createError(`${field} tối đa ${GROOMING_NOTE_TEXT_MAX_LENGTH} ký tự`);
    }
    note[field] = clean;
  });

  // 3. Lấy file ảnh (định dạng / dung lượng đã được middleware upload kiểm tra)
  const photos = {};
  GROOMING_NOTE_PHOTO_FIELDS.forEach((field) => {
    const file = files && files[field] && files[field][0];
    if (file && file.buffer && file.buffer.length > 0) photos[field] = file;
  });

  if (Object.keys(note).length === 0 && Object.keys(photos).length === 0) {
    throw createError('Vui lòng nhập ít nhất một ghi chú hoặc tải lên ít nhất một ảnh');
  }

  // 4. Kiểm tra dịch vụ: đúng người được phân công, đúng trạng thái, chưa có ghi chú
  const appointmentService = await loadServiceAssignedToGroomer(appointmentServiceId, groomerId);

  if (!GROOMING_NOTE_ALLOWED_SERVICE_STATUSES.includes(appointmentService.status)) {
    throw createError(
      `Chỉ có thể tạo ghi chú cho dịch vụ đang thực hiện hoặc đã hoàn thành (hiện tại: "${appointmentService.status}")`,
      409
    );
  }
  if (appointmentService.groomingNote) {
    throw createError('Dịch vụ này đã có ghi chú chăm sóc', 409);
  }

  return { appointmentServiceId, groomerId, note, photos };
}

/**
 * Kiểm tra dữ liệu khi Groomer xem ghi chú chăm sóc của 1 dịch vụ (phải là dịch vụ của chính mình).
 *
 * @returns {Promise<{ appointmentServiceId: string, groomerId: string }>}
 * @throws {Error} lỗi với `statusCode` 400 | 403 | 404
 */
async function validateGetGroomingNoteByServiceId(appointmentServiceId, groomerId) {
  if (!appointmentServiceId || !isValidObjectId(appointmentServiceId)) {
    throw createError('ID dịch vụ lịch hẹn không hợp lệ');
  }
  if (!groomerId || !isValidObjectId(groomerId)) {
    throw createError('groomerId không hợp lệ');
  }

  await loadServiceAssignedToGroomer(appointmentServiceId, groomerId);

  return { appointmentServiceId, groomerId };
}

/**
 * Kiểm tra dữ liệu khi Groomer xem danh sách ghi chú chăm sóc của chính mình.
 *
 * @returns {Promise<{ groomerId: string }>}
 */
async function validateGetMyGroomingNotes({ groomerId } = {}) {
  if (!groomerId || !isValidObjectId(groomerId)) {
    throw createError('groomerId không hợp lệ');
  }
  return { groomerId };
}

module.exports = {
  validateCreateOnlineAppointmentService,
  validateCreateReceptionAppointmentService,
  validateCreateOnlineBooking,
  validateGetServicesByOrderId,
  validateAssignStaffToService,
  validateGetServicesByAssignedStaffId,
  validateCancelAppointmentService,
  validateUpdateAppointmentServiceStatus,
  validateStartAppointmentService,
  validateCompleteAppointmentService,
  validateCreateGroomingNote,
  validateGetGroomingNoteByServiceId,
  validateGetMyGroomingNotes,
};