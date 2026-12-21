// Models and sibling services are mocked, so no database is needed.
// `mongoose.isValidObjectId` is left real (24-char hex strings are valid; 'abc' is not).
jest.mock('../../src/models/AppointmentService', () => ({
  findById: jest.fn(),
  findOne: jest.fn(),
  exists: jest.fn(),
}));
jest.mock('../../src/models/AppointmentOrder', () => ({
  findById: jest.fn(),
  exists: jest.fn(),
}));
jest.mock('../../src/models/Service', () => ({
  findById: jest.fn(),
  find: jest.fn(),
}));
jest.mock('../../src/models/User', () => ({
  findById: jest.fn(),
}));
jest.mock('../../src/models/Invoice', () => ({
  exists: jest.fn(),
}));
// These two are required lazily inside validateAssignStaffToService
jest.mock(
  '../../src/services/service.service',
  () => ({ resolveServiceRequiredRole: jest.fn() }),
  { virtual: true },
);
jest.mock(
  '../../src/services/staffSchedule.service',
  () => ({
    findStaffBusyBlock: jest.fn(),
    getShiftFromTime: jest.fn(),
    currentTimeVN: jest.fn(),
  }),
  { virtual: true },
);

const AppointmentService = require('../../src/models/AppointmentService');
const AppointmentOrder = require('../../src/models/AppointmentOrder');
const Service = require('../../src/models/Service');
const User = require('../../src/models/User');
const Invoice = require('../../src/models/Invoice');
const { resolveServiceRequiredRole } = require('../../src/services/service.service');
const {
  findStaffBusyBlock,
  getShiftFromTime,
  currentTimeVN: mockCurrentTimeVN,
} = require('../../src/services/staffSchedule.service');

const {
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
} = require('../../src/validators/appointmentService.validator');

// ---------------------------------------------------------------------------
// Fixtures & helpers
// ---------------------------------------------------------------------------
const ID = '507f1f77bcf86cd799439011';
const ID2 = '507f191e810c19729de860ea';
const ID3 = '5f8d0d55b54764421b7156c3';
const ID4 = '60c72b2f9b1d8b3a4c8e4d21';

// Frozen "now": 2026-12-01 10:00 in Vietnam (03:00 UTC)
const NOW = new Date('2026-12-01T03:00:00Z');
const YESTERDAY = '2026-11-30';
const TODAY = '2026-12-01';
const TOMORROW = '2026-12-02';

const SERVICE_STATUSES = ['Booked', 'Waiting', 'InProgress', 'Done', 'Cancelled', 'Overdue'];
const BLOCKED_ORDER_STATUSES = ['Done', 'Cancelled', 'Overdue'];

// Mimics a mongoose query: findById(...).select(...).populate(...).lean()
const query = (result) => {
  const q = {};
  q.select = jest.fn(() => q);
  q.populate = jest.fn(() => q);
  q.lean = jest.fn(() => Promise.resolve(result));
  return q;
};

// Asserts a promise rejects with an Error carrying the given statusCode (and message, if given)
const expectReject = async (promise, statusCode, message) => {
  let error;
  try {
    await promise;
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  expect(error.statusCode).toBe(statusCode);
  if (message !== undefined) expect(error.message).toEqual(message);
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});

afterEach(() => {
  jest.useRealTimers();
});

// ---------------------------------------------------------------------------
// validateCreateOnlineAppointmentService
// ---------------------------------------------------------------------------
describe('validateCreateOnlineAppointmentService', () => {
  const payload = (extra = {}) => ({ orderId: ID, serviceId: ID2, ...extra });

  const mockHappyPath = ({ order, service, duplicated } = {}) => {
    AppointmentOrder.findById.mockReturnValue(
      query(order === undefined ? { isOnline: true, derivedStatus: 'Booked' } : order),
    );
    Service.findById.mockReturnValue(query(service === undefined ? { status: 'Active' } : service));
    AppointmentService.exists.mockResolvedValue(duplicated === undefined ? null : duplicated);
  };

  it('returns the same payload object when everything is valid', async () => {
    mockHappyPath();
    const input = payload({ sequenceNo: 2, isEmergency: true });
    await expect(validateCreateOnlineAppointmentService(input)).resolves.toBe(input);
    expect(AppointmentOrder.findById).toHaveBeenCalledWith(ID);
    expect(Service.findById).toHaveBeenCalledWith(ID2);
  });

  describe('forbidden default-only fields', () => {
    it.each(['preferredStaffId', 'assignedStaffId', 'status', 'queueNo', 'enqueueAt', 'dequeueAt', 'groomingNote'])(
      'rejects %s',
      async (field) => {
        await expectReject(
          validateCreateOnlineAppointmentService(payload({ [field]: 'x' })),
          400,
          `Không được truyền các trường: ${field}`,
        );
        expect(AppointmentOrder.findById).not.toHaveBeenCalled();
      },
    );

    it('rejects null values too (only undefined counts as "not passed")', async () => {
      await expectReject(
        validateCreateOnlineAppointmentService(payload({ status: null })),
        400,
        'Không được truyền các trường: status',
      );
    });

    it('lists every forbidden field, in canonical order', async () => {
      await expectReject(
        validateCreateOnlineAppointmentService(payload({ status: 'Booked', preferredStaffId: ID3 })),
        400,
        'Không được truyền các trường: preferredStaffId, status',
      );
    });
  });

  describe('format checks', () => {
    it.each([undefined, null, {}, { serviceId: ID2 }])('requires orderId (payload %p)', async (input) => {
      await expectReject(validateCreateOnlineAppointmentService(input), 400, 'orderId là bắt buộc');
    });

    it('rejects an invalid orderId', async () => {
      await expectReject(
        validateCreateOnlineAppointmentService(payload({ orderId: 'abc' })),
        400,
        'orderId không hợp lệ',
      );
    });

    it('requires serviceId', async () => {
      await expectReject(
        validateCreateOnlineAppointmentService({ orderId: ID }),
        400,
        'serviceId là bắt buộc',
      );
    });

    it('rejects an invalid serviceId', async () => {
      await expectReject(
        validateCreateOnlineAppointmentService(payload({ serviceId: 'abc' })),
        400,
        'serviceId không hợp lệ',
      );
    });

    it.each([0, -1, 1.5, '1', null, NaN])('rejects sequenceNo %p', async (sequenceNo) => {
      await expectReject(
        validateCreateOnlineAppointmentService(payload({ sequenceNo })),
        400,
        'sequenceNo phải là số nguyên dương',
      );
    });

    it.each(['true', 1, 0, null])('rejects isEmergency %p', async (isEmergency) => {
      await expectReject(
        validateCreateOnlineAppointmentService(payload({ isEmergency })),
        400,
        'isEmergency phải là true hoặc false',
      );
    });

    it.each([true, false])('accepts isEmergency %p', async (isEmergency) => {
      mockHappyPath();
      await expect(validateCreateOnlineAppointmentService(payload({ isEmergency }))).resolves.toBeDefined();
    });
  });

  describe('order checks', () => {
    it('404s when the order does not exist (and does not look up the service)', async () => {
      mockHappyPath({ order: null });
      await expectReject(validateCreateOnlineAppointmentService(payload()), 404, 'Không tìm thấy lịch hẹn');
      expect(Service.findById).not.toHaveBeenCalled();
    });

    it('rejects orders that are not online', async () => {
      mockHappyPath({ order: { isOnline: false, derivedStatus: 'Booked' } });
      await expectReject(
        validateCreateOnlineAppointmentService(payload()),
        400,
        'Lịch hẹn này không phải lịch hẹn online',
      );
    });

    it.each(BLOCKED_ORDER_STATUSES)('rejects orders in status %s', async (derivedStatus) => {
      mockHappyPath({ order: { isOnline: true, derivedStatus } });
      await expectReject(
        validateCreateOnlineAppointmentService(payload()),
        400,
        `Không thể thêm dịch vụ vào lịch hẹn có trạng thái "${derivedStatus}"`,
      );
    });

    it.each(['Booked', 'CheckedIn', 'InProgress', 'WaitOwner'])('accepts orders in status %s', async (derivedStatus) => {
      mockHappyPath({ order: { isOnline: true, derivedStatus } });
      await expect(validateCreateOnlineAppointmentService(payload())).resolves.toBeDefined();
    });
  });

  describe('service checks', () => {
    it('404s when the service does not exist', async () => {
      mockHappyPath({ service: null });
      await expectReject(validateCreateOnlineAppointmentService(payload()), 404, 'Không tìm thấy dịch vụ');
    });

    it('rejects inactive services', async () => {
      mockHappyPath({ service: { status: 'Inactive' } });
      await expectReject(
        validateCreateOnlineAppointmentService(payload()),
        400,
        'Dịch vụ hiện không hoạt động',
      );
    });
  });

  describe('sequenceNo uniqueness', () => {
    it('409s when the sequenceNo already exists on the order', async () => {
      mockHappyPath({ duplicated: { _id: ID3 } });
      await expectReject(
        validateCreateOnlineAppointmentService(payload({ sequenceNo: 1 })),
        409,
        'Số thứ tự dịch vụ đã tồn tại trong lịch hẹn này',
      );
      expect(AppointmentService.exists).toHaveBeenCalledWith({ orderId: ID, sequenceNo: 1 });
    });

    it('skips the duplicate lookup when sequenceNo is not provided', async () => {
      mockHappyPath();
      await validateCreateOnlineAppointmentService(payload());
      expect(AppointmentService.exists).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// validateCreateReceptionAppointmentService
// ---------------------------------------------------------------------------
describe('validateCreateReceptionAppointmentService', () => {
  const payload = (extra = {}) => ({ orderId: ID, serviceId: ID2, ...extra });

  const mockHappyPath = ({ order, invoiced, service } = {}) => {
    AppointmentOrder.findById.mockReturnValue(
      query(order === undefined ? { derivedStatus: 'CheckedIn', date: TODAY, slotStart: '09:00' } : order),
    );
    Invoice.exists.mockResolvedValue(invoiced === undefined ? null : invoiced);
    Service.findById.mockReturnValue(
      query(service === undefined ? { status: 'Active', defaultDuration: 45 } : service),
    );
  };

  it('returns the enriched result on success', async () => {
    mockHappyPath();
    await expect(validateCreateReceptionAppointmentService(payload({ isEmergency: true }))).resolves.toEqual({
      orderId: ID,
      serviceId: ID2,
      isEmergency: true,
      orderStatus: 'CheckedIn',
      orderDate: TODAY,
      orderSlotStart: '09:00',
      duration: 45,
    });
    expect(Invoice.exists).toHaveBeenCalledWith({ orderId: ID });
  });

  it('falls back to null when the order has no slotStart', async () => {
    mockHappyPath({ order: { derivedStatus: 'InProgress', date: TODAY } });
    const result = await validateCreateReceptionAppointmentService(payload());
    expect(result.orderSlotStart).toBeNull();
    expect(result.isEmergency).toBeUndefined();
  });

  describe('forbidden fields', () => {
    it.each([
      'preferredStaffId',
      'assignedStaffId',
      'status',
      'queueNo',
      'enqueueAt',
      'dequeueAt',
      'groomingNote',
      'sequenceNo',
      'scheduledStart',
      'scheduledEnd',
    ])('rejects %s', async (field) => {
      await expectReject(
        validateCreateReceptionAppointmentService(payload({ [field]: 'x' })),
        400,
        `Không được truyền các trường: ${field}`,
      );
      expect(AppointmentOrder.findById).not.toHaveBeenCalled();
    });

    it('lists several forbidden fields in canonical order', async () => {
      await expectReject(
        validateCreateReceptionAppointmentService(payload({ scheduledStart: '09:00', sequenceNo: 1 })),
        400,
        'Không được truyền các trường: sequenceNo, scheduledStart',
      );
    });
  });

  describe('format checks', () => {
    it.each([undefined, null, {}])('requires orderId (payload %p)', async (input) => {
      await expectReject(validateCreateReceptionAppointmentService(input), 400, 'orderId là bắt buộc');
    });

    it('rejects an invalid orderId', async () => {
      await expectReject(
        validateCreateReceptionAppointmentService(payload({ orderId: 'abc' })),
        400,
        'orderId không hợp lệ',
      );
    });

    it('requires serviceId', async () => {
      await expectReject(
        validateCreateReceptionAppointmentService({ orderId: ID }),
        400,
        'serviceId là bắt buộc',
      );
    });

    it('rejects an invalid serviceId', async () => {
      await expectReject(
        validateCreateReceptionAppointmentService(payload({ serviceId: 'abc' })),
        400,
        'serviceId không hợp lệ',
      );
    });

    it.each(['true', 1, null])('rejects isEmergency %p', async (isEmergency) => {
      await expectReject(
        validateCreateReceptionAppointmentService(payload({ isEmergency })),
        400,
        'isEmergency phải là true hoặc false',
      );
    });
  });

  describe('order status', () => {
    it('404s when the order does not exist', async () => {
      mockHappyPath({ order: null });
      await expectReject(validateCreateReceptionAppointmentService(payload()), 404, 'Không tìm thấy lịch hẹn');
    });

    it('409s with a check-in hint for Booked orders', async () => {
      mockHappyPath({ order: { derivedStatus: 'Booked' } });
      await expectReject(
        validateCreateReceptionAppointmentService(payload()),
        409,
        'Khách chưa check-in: chỉ thêm dịch vụ khi thú cưng đã được tiếp nhận tại phòng khám',
      );
      expect(Invoice.exists).not.toHaveBeenCalled();
    });

    it.each(BLOCKED_ORDER_STATUSES)('409s for %s orders', async (derivedStatus) => {
      mockHappyPath({ order: { derivedStatus } });
      await expectReject(
        validateCreateReceptionAppointmentService(payload()),
        409,
        `Không thể thêm dịch vụ vào lịch hẹn đang ở trạng thái "${derivedStatus}"`,
      );
    });

    it.each(['CheckedIn', 'InProgress', 'WaitOwner'])('accepts %s orders', async (derivedStatus) => {
      mockHappyPath({ order: { derivedStatus } });
      const result = await validateCreateReceptionAppointmentService(payload());
      expect(result.orderStatus).toBe(derivedStatus);
    });
  });

  it('409s when the order already has an invoice (and skips the service lookup)', async () => {
    mockHappyPath({ invoiced: { _id: ID3 } });
    await expectReject(
      validateCreateReceptionAppointmentService(payload()),
      409,
      'Lịch hẹn đã lập hóa đơn nên không thể thêm dịch vụ',
    );
    expect(Service.findById).not.toHaveBeenCalled();
  });

  it('404s when the service does not exist', async () => {
    mockHappyPath({ service: null });
    await expectReject(validateCreateReceptionAppointmentService(payload()), 404, 'Không tìm thấy dịch vụ');
  });

  it('rejects inactive services', async () => {
    mockHappyPath({ service: { status: 'Inactive', defaultDuration: 30 } });
    await expectReject(
      validateCreateReceptionAppointmentService(payload()),
      400,
      'Dịch vụ hiện không hoạt động',
    );
  });
});

// ---------------------------------------------------------------------------
// validateCreateOnlineBooking
// ---------------------------------------------------------------------------
describe('validateCreateOnlineBooking', () => {
  const booking = (extra = {}) => ({
    petId: ID,
    date: TOMORROW,
    services: [{ serviceId: ID2 }],
    ...extra,
  });

  // Makes Service.find return the given [id, defaultDuration] pairs as active services
  const mockActiveServices = (pairs = [[ID2, 30]]) =>
    Service.find.mockReturnValue(
      query(pairs.map(([id, defaultDuration]) => ({ _id: id, status: 'Active', defaultDuration }))),
    );

  beforeEach(() => {
    mockActiveServices();
  });

  it('returns the same payload object when valid', async () => {
    const input = booking({ note: 'Ghi chú', slotStart: '09:00' });
    await expect(validateCreateOnlineBooking(input)).resolves.toBe(input);
  });

  it('accepts a payload without note and slotStart', async () => {
    await expect(validateCreateOnlineBooking(booking())).resolves.toBeDefined();
  });

  describe('forbidden order fields', () => {
    it.each(['code', 'isOnline', 'derivedStatus', 'checkedInAt', 'slotEnd'])('rejects %s', async (field) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ [field]: 'x' })),
        400,
        `Không được truyền các trường: ${field}`,
      );
    });

    it('treats false as "passed" (isOnline: false is rejected)', async () => {
      await expectReject(
        validateCreateOnlineBooking(booking({ isOnline: false })),
        400,
        'Không được truyền các trường: isOnline',
      );
    });

    it('lists several fields in canonical order', async () => {
      await expectReject(
        validateCreateOnlineBooking(booking({ slotEnd: '10:00', code: 'APT-AAAAAA' })),
        400,
        'Không được truyền các trường: code, slotEnd',
      );
    });
  });

  describe('petId', () => {
    it.each([undefined, null, {}])('is required (payload %p)', async (input) => {
      await expectReject(validateCreateOnlineBooking(input), 400, 'petId là bắt buộc');
    });

    it('must be a valid ObjectId', async () => {
      await expectReject(validateCreateOnlineBooking(booking({ petId: 'abc' })), 400, 'petId không hợp lệ');
    });
  });

  describe('date', () => {
    it('is required', async () => {
      await expectReject(validateCreateOnlineBooking(booking({ date: undefined })), 400, 'date là bắt buộc');
    });

    it.each(['01-12-2026', '2026/12/01', '2026-2-1', '2026-13-01', '2026-02-31', '2027-02-29', 20261201])(
      'rejects %p',
      async (date) => {
        await expectReject(
          validateCreateOnlineBooking(booking({ date })),
          400,
          'date phải có định dạng YYYY-MM-DD và là ngày hợp lệ',
        );
      },
    );

    it('accepts a real leap day', async () => {
      await expect(validateCreateOnlineBooking(booking({ date: '2028-02-29' }))).resolves.toBeDefined();
    });

    // Documents current behavior: the "past date" rule lives inside the slotStart branch.
    it('does NOT reject a past date when slotStart is omitted', async () => {
      await expect(validateCreateOnlineBooking(booking({ date: YESTERDAY }))).resolves.toBeDefined();
    });
  });

  describe('note', () => {
    it.each([123, null, {}, ['x']])('rejects non-string note %p', async (note) => {
      await expectReject(validateCreateOnlineBooking(booking({ note })), 400, 'note phải là chuỗi');
    });

    it('accepts strings, including empty', async () => {
      await expect(validateCreateOnlineBooking(booking({ note: '' }))).resolves.toBeDefined();
    });
  });

  describe('slotStart', () => {
    it.each([undefined, null, ''])('is optional (%p)', async (slotStart) => {
      await expect(validateCreateOnlineBooking(booking({ slotStart }))).resolves.toBeDefined();
    });

    it.each(['9:00', '09:60', '24:00', 'abc', 900])('rejects bad format %p', async (slotStart) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ slotStart })),
        400,
        'slotStart phải có định dạng HH:mm (ví dụ: 09:00)',
      );
    });

    it.each(['00:00', '07:59', '21:00', '23:59'])('rejects %s (outside 08:00-21:00)', async (slotStart) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ slotStart })),
        400,
        'Giờ hẹn phải nằm trong khung giờ làm việc (08:00 - 21:00)',
      );
    });

    it('accepts boundary 08:00 and a trimmed value', async () => {
      await expect(validateCreateOnlineBooking(booking({ slotStart: '08:00' }))).resolves.toBeDefined();
      await expect(validateCreateOnlineBooking(booking({ slotStart: ' 09:00 ' }))).resolves.toBeDefined();
    });

    it('rejects a past date when slotStart is given', async () => {
      await expectReject(
        validateCreateOnlineBooking(booking({ date: YESTERDAY, slotStart: '09:00' })),
        400,
        'Ngày hẹn không được ở trong quá khứ',
      );
    });

    it('rejects a slot at or before the current time today (10:00)', async () => {
      await expectReject(
        validateCreateOnlineBooking(booking({ date: TODAY, slotStart: '09:00' })),
        400,
        'Giờ hẹn không được ở trong quá khứ',
      );
      await expectReject(
        validateCreateOnlineBooking(booking({ date: TODAY, slotStart: '10:00' })),
        400,
        'Giờ hẹn không được ở trong quá khứ',
      );
    });

    it('accepts a slot after the current time today', async () => {
      await expect(validateCreateOnlineBooking(booking({ date: TODAY, slotStart: '10:01' }))).resolves.toBeDefined();
    });

    it('uses Vietnam time to decide what "today" is', async () => {
      jest.setSystemTime(new Date('2026-12-01T20:00:00Z')); // already Dec 2, 03:00 in VN
      await expectReject(
        validateCreateOnlineBooking(booking({ date: '2026-12-01', slotStart: '09:00' })),
        400,
        'Ngày hẹn không được ở trong quá khứ',
      );
    });
  });

  describe('services list', () => {
    it.each([[undefined], [null], ['abc'], [{}], [[]]])('requires a non-empty array (%p)', async (services) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services })),
        400,
        'Lịch hẹn phải có ít nhất một dịch vụ',
      );
    });

    it.each([[null], ['str'], [5], [[]]])('rejects invalid item %p', async (item) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: ID2 }, item] })),
        400,
        'services[1] không hợp lệ',
      );
    });

    it.each([
      'preferredStaffId',
      'assignedStaffId',
      'status',
      'queueNo',
      'enqueueAt',
      'dequeueAt',
      'groomingNote',
      'orderId',
      'scheduledStart',
      'scheduledEnd',
    ])('rejects item field %s', async (field) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: ID2, [field]: 'x' }] })),
        400,
        `services[0]: không được truyền các trường: ${field}`,
      );
    });

    it('lists several forbidden item fields in canonical order', async () => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: ID2, orderId: ID, status: 'x' }] })),
        400,
        'services[0]: không được truyền các trường: status, orderId',
      );
    });

    it('requires serviceId on each item (index in message)', async () => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: ID2 }, {}] })),
        400,
        'services[1]: serviceId là bắt buộc',
      );
    });

    it('rejects an invalid serviceId', async () => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: 'abc' }] })),
        400,
        'services[0]: serviceId không hợp lệ',
      );
    });

    it.each([0, -1, 1.5, '1', null])('rejects sequenceNo %p', async (sequenceNo) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: ID2, sequenceNo }] })),
        400,
        'services[0]: sequenceNo phải là số nguyên dương',
      );
    });

    it.each(['true', 1, null])('rejects isEmergency %p', async (isEmergency) => {
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: ID2, isEmergency }] })),
        400,
        'services[0]: isEmergency phải là true hoặc false',
      );
    });

    it('does not hit the database for format errors', async () => {
      await expectReject(validateCreateOnlineBooking(booking({ services: [{}] })), 400);
      expect(Service.find).not.toHaveBeenCalled();
    });
  });

  describe('sequenceNo conflicts', () => {
    it('409s on two identical explicit sequence numbers', async () => {
      await expectReject(
        validateCreateOnlineBooking(
          booking({ services: [{ serviceId: ID2, sequenceNo: 1 }, { serviceId: ID3, sequenceNo: 1 }] }),
        ),
        409,
        'services[1]: Số thứ tự dịch vụ bị trùng trong lịch hẹn này',
      );
      expect(Service.find).not.toHaveBeenCalled();
    });

    it('409s when an explicit number collides with an auto-assigned one', async () => {
      // first item auto-gets 1, second asks for 1
      await expectReject(
        validateCreateOnlineBooking(
          booking({ services: [{ serviceId: ID2 }, { serviceId: ID3, sequenceNo: 1 }] }),
        ),
        409,
        'services[1]: Số thứ tự dịch vụ bị trùng trong lịch hẹn này',
      );
    });

    it('409s when a later explicit number repeats an earlier explicit one around auto items', async () => {
      await expectReject(
        validateCreateOnlineBooking(
          booking({
            services: [{ serviceId: ID2, sequenceNo: 2 }, { serviceId: ID3 }, { serviceId: ID4, sequenceNo: 2 }],
          }),
        ),
        409,
        'services[2]: Số thứ tự dịch vụ bị trùng trong lịch hẹn này',
      );
    });

    it('allows distinct explicit numbers in any order', async () => {
      mockActiveServices([
        [ID2, 30],
        [ID3, 30],
      ]);
      await expect(
        validateCreateOnlineBooking(
          booking({ services: [{ serviceId: ID2, sequenceNo: 2 }, { serviceId: ID3, sequenceNo: 1 }] }),
        ),
      ).resolves.toBeDefined();
    });

    it('allows auto numbering after a higher explicit number (max + 1)', async () => {
      mockActiveServices([
        [ID2, 30],
        [ID3, 30],
      ]);
      await expect(
        validateCreateOnlineBooking(
          booking({ services: [{ serviceId: ID2, sequenceNo: 5 }, { serviceId: ID3 }] }),
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('service lookup', () => {
    it('queries all unique service ids in one call', async () => {
      mockActiveServices([
        [ID2, 30],
        [ID3, 30],
      ]);
      await validateCreateOnlineBooking(
        booking({ services: [{ serviceId: ID2 }, { serviceId: ID3 }, { serviceId: ID2 }] }),
      );
      expect(Service.find).toHaveBeenCalledTimes(1);
      expect(Service.find).toHaveBeenCalledWith({ _id: { $in: [ID2, ID3] } });
    });

    it('404s with the item index when a service is missing', async () => {
      mockActiveServices([[ID2, 30]]);
      await expectReject(
        validateCreateOnlineBooking(booking({ services: [{ serviceId: ID2 }, { serviceId: ID3 }] })),
        404,
        'services[1]: Không tìm thấy dịch vụ',
      );
    });

    it('rejects inactive services with the item index', async () => {
      Service.find.mockReturnValue(query([{ _id: ID2, status: 'Inactive', defaultDuration: 30 }]));
      await expectReject(
        validateCreateOnlineBooking(booking()),
        400,
        'services[0]: Dịch vụ hiện không hoạt động',
      );
    });

    it('rejects Inpatient category services on online booking', async () => {
      Service.find.mockReturnValue(
        query([{ _id: ID2, status: 'Active', category: 'Inpatient', defaultDuration: 480 }]),
      );
      await expectReject(
        validateCreateOnlineBooking(booking()),
        400,
        'services[0]: Dịch vụ nội trú chỉ được chỉ định bởi bác sĩ sau khi khám, không thể đặt trực tiếp',
      );
    });

    it('rejects Inpatient category service on single add & reception add', async () => {
      AppointmentOrder.findById.mockReturnValue(query({ isOnline: true, derivedStatus: 'Booked' }));
      Service.findById.mockReturnValue(query({ status: 'Active', category: 'Inpatient' }));
      await expectReject(
        validateCreateOnlineAppointmentService({ orderId: ID, serviceId: ID2 }),
        400,
        'Dịch vụ nội trú chỉ được chỉ định bởi bác sĩ sau khi khám, không thể đặt trực tiếp',
      );

      AppointmentOrder.findById.mockReturnValue(query({ derivedStatus: 'CheckedIn', date: '2026-12-23' }));
      Invoice.exists.mockResolvedValue(null);
      Service.findById.mockReturnValue(query({ status: 'Active', category: 'Inpatient', defaultDuration: 480 }));
      await expectReject(
        validateCreateReceptionAppointmentService({ orderId: ID, serviceId: ID2 }),
        400,
        'Dịch vụ nội trú chỉ được chỉ định bởi bác sĩ sau khi khám, không thể đặt trực tiếp',
      );
    });
  });

  describe('total duration vs closing time', () => {
    const CLOSING_MESSAGE = 'Tổng thời lượng dịch vụ vượt quá giờ đóng cửa phòng khám (21:00)';

    it('accepts a booking that ends exactly at 21:00', async () => {
      mockActiveServices([[ID2, 60]]);
      await expect(validateCreateOnlineBooking(booking({ slotStart: '20:00' }))).resolves.toBeDefined();
    });

    it('rejects a booking that ends after 21:00', async () => {
      mockActiveServices([[ID2, 61]]);
      await expectReject(validateCreateOnlineBooking(booking({ slotStart: '20:00' })), 400, CLOSING_MESSAGE);
    });

    it('sums the durations of all services (duplicates counted per item)', async () => {
      mockActiveServices([
        [ID2, 30],
        [ID3, 30],
      ]);
      await expectReject(
        validateCreateOnlineBooking(
          booking({ slotStart: '20:30', services: [{ serviceId: ID2 }, { serviceId: ID3 }] }),
        ),
        400,
        CLOSING_MESSAGE,
      );
      mockActiveServices([[ID2, 30]]);
      await expectReject(
        validateCreateOnlineBooking(
          booking({ slotStart: '20:30', services: [{ serviceId: ID2 }, { serviceId: ID2 }] }),
        ),
        400,
        CLOSING_MESSAGE,
      );
    });

    it.each([undefined, 0, -10, 'abc', null])('falls back to 30 minutes for defaultDuration %p', async (duration) => {
      mockActiveServices([[ID2, duration]]);
      await expect(validateCreateOnlineBooking(booking({ slotStart: '20:30' }))).resolves.toBeDefined(); // ends 21:00
      await expectReject(validateCreateOnlineBooking(booking({ slotStart: '20:45' })), 400, CLOSING_MESSAGE);
    });

    it('accepts numeric-string durations', async () => {
      mockActiveServices([[ID2, '45']]);
      await expectReject(validateCreateOnlineBooking(booking({ slotStart: '20:30' })), 400, CLOSING_MESSAGE);
    });

    it('skips the closing-time check when slotStart is omitted', async () => {
      mockActiveServices([[ID2, 600]]);
      await expect(validateCreateOnlineBooking(booking())).resolves.toBeDefined();
    });
  });
});

// ---------------------------------------------------------------------------
// validateGetServicesByOrderId
// ---------------------------------------------------------------------------
describe('validateGetServicesByOrderId', () => {
  it.each([undefined, null, ''])('requires orderId (%p)', async (orderId) => {
    await expectReject(validateGetServicesByOrderId(orderId), 400, 'orderId là bắt buộc');
  });

  it('rejects an invalid orderId', async () => {
    await expectReject(validateGetServicesByOrderId('abc'), 400, 'orderId không hợp lệ');
    expect(AppointmentOrder.exists).not.toHaveBeenCalled();
  });

  it('404s when the order does not exist', async () => {
    AppointmentOrder.exists.mockResolvedValue(null);
    await expectReject(validateGetServicesByOrderId(ID), 404, 'Không tìm thấy lịch hẹn');
    expect(AppointmentOrder.exists).toHaveBeenCalledWith({ _id: ID });
  });

  it('returns the orderId when the order exists', async () => {
    AppointmentOrder.exists.mockResolvedValue({ _id: ID });
    await expect(validateGetServicesByOrderId(ID)).resolves.toBe(ID);
  });
});

// ---------------------------------------------------------------------------
// validateAssignStaffToService
// ---------------------------------------------------------------------------
describe('validateAssignStaffToService', () => {
  const pick = (value, fallback) => (value === undefined ? fallback : value);

  // Every argument is a full document, or null to simulate "not found"
  const mockAssign = (over = {}) => {
    AppointmentService.findById.mockReturnValue(
      query(pick(over.appointmentService, { orderId: ID3, status: 'Waiting', serviceId: ID4, scheduledStart: undefined })),
    );
    AppointmentOrder.findById.mockReturnValue(
      query(pick(over.order, { derivedStatus: 'CheckedIn', date: undefined, slotStart: undefined })),
    );
    User.findById.mockReturnValue(
      query(pick(over.staff, { fullName: 'BS. Nguyễn A', role: 'Veterinarian', status: 'Active' })),
    );
    Service.findById.mockReturnValue(
      query(pick(over.service, { name: 'Khám tổng quát', category: 'Medical', requiredRole: 'Veterinarian' })),
    );
  };

  const assign = (payload = { assignedStaffId: ID2 }) => validateAssignStaffToService(ID, payload);

  it('returns ids and the order status on success', async () => {
    mockAssign();
    await expect(assign()).resolves.toEqual({
      appointmentServiceId: ID,
      assignedStaffId: ID2,
      orderStatus: 'CheckedIn',
    });
    expect(AppointmentOrder.findById).toHaveBeenCalledWith(ID3);
    expect(User.findById).toHaveBeenCalledWith(ID2);
  });

  describe('input checks', () => {
    it.each([undefined, null, '', 'abc'])('rejects appointmentServiceId %p', async (id) => {
      await expectReject(
        validateAssignStaffToService(id, { assignedStaffId: ID2 }),
        400,
        'ID dịch vụ lịch hẹn không hợp lệ',
      );
    });

    it.each([undefined, null, {}, { assignedStaffId: '' }])('requires assignedStaffId (payload %p)', async (payload) => {
      await expectReject(validateAssignStaffToService(ID, payload), 400, 'assignedStaffId là bắt buộc');
    });

    it('rejects an invalid assignedStaffId without touching the database', async () => {
      await expectReject(
        validateAssignStaffToService(ID, { assignedStaffId: 'abc' }),
        400,
        'assignedStaffId không hợp lệ',
      );
      expect(AppointmentService.findById).not.toHaveBeenCalled();
    });
  });

  describe('appointment service state', () => {
    it('404s when the appointment service does not exist', async () => {
      mockAssign({ appointmentService: null });
      await expectReject(assign(), 404, 'Không tìm thấy dịch vụ trong lịch hẹn');
    });

    it.each(['InProgress', 'Done', 'Cancelled', 'Overdue'])('409s when the service is %s', async (status) => {
      mockAssign({ appointmentService: { orderId: ID3, status, serviceId: ID4 } });
      await expectReject(
        assign(),
        409,
        `Không thể phân công nhân sự cho dịch vụ đang ở trạng thái "${status}"`,
      );
    });

    it.each(['Booked', 'Waiting'])('allows re-assigning a %s service', async (status) => {
      mockAssign({ appointmentService: { orderId: ID3, status, serviceId: ID4 } });
      await expect(assign()).resolves.toBeDefined();
    });
  });

  describe('order state', () => {
    it('404s when the parent order does not exist', async () => {
      mockAssign({ order: null });
      await expectReject(assign(), 404, 'Không tìm thấy lịch hẹn');
    });

    it('400s with a check-in hint for Booked orders', async () => {
      mockAssign({ order: { derivedStatus: 'Booked' } });
      await expectReject(
        assign(),
        400,
        'Vui lòng thực hiện Check-in lịch hẹn trước khi phân công bác sĩ hoặc nhân sự',
      );
    });

    it.each(BLOCKED_ORDER_STATUSES)('409s for %s orders', async (derivedStatus) => {
      mockAssign({ order: { derivedStatus } });
      await expectReject(
        assign(),
        409,
        `Không thể phân công nhân sự cho lịch hẹn đang ở trạng thái "${derivedStatus}"`,
      );
    });

    it.each(['CheckedIn', 'InProgress', 'WaitOwner'])('accepts %s orders', async (derivedStatus) => {
      mockAssign({ order: { derivedStatus } });
      await expect(assign()).resolves.toMatchObject({ orderStatus: derivedStatus });
    });
  });

  describe('staff checks', () => {
    it('404s when the staff member does not exist', async () => {
      mockAssign({ staff: null });
      await expectReject(assign(), 404, 'Không tìm thấy nhân viên được phân công');
    });

    it.each(['Receptionist', 'Admin', 'PetOwner'])('rejects role %s', async (role) => {
      mockAssign({ staff: { fullName: 'X', role, status: 'Active' } });
      await expectReject(
        assign(),
        400,
        'Nhân sự được phân công phải có vai trò Veterinarian hoặc Groomer',
      );
    });

    it('rejects inactive staff', async () => {
      mockAssign({ staff: { fullName: 'X', role: 'Groomer', status: 'Inactive' } });
      await expectReject(
        assign(),
        400,
        'Nhân sự được phân công hiện không ở trạng thái hoạt động (Active)',
      );
    });
  });

  describe('required role of the service', () => {
    it('rejects when the staff role differs from the role the service requires', async () => {
      mockAssign({ staff: { fullName: 'X', role: 'Veterinarian', status: 'Active' } });
      resolveServiceRequiredRole.mockReturnValue('Groomer');
      await expectReject(
        assign(),
        400,
        'Dịch vụ "Khám tổng quát" (Medical) chỉ được phân công cho nhân sự có vai trò Groomer',
      );
    });

    it('passes the service document to resolveServiceRequiredRole', async () => {
      const service = { name: 'Tắm', category: 'Grooming', requiredRole: 'Groomer' };
      mockAssign({ service, staff: { fullName: 'X', role: 'Groomer', status: 'Active' } });
      resolveServiceRequiredRole.mockReturnValue('Groomer');
      await assign();
      expect(resolveServiceRequiredRole).toHaveBeenCalledWith(service);
    });

    it('accepts when roles match', async () => {
      mockAssign({ staff: { fullName: 'X', role: 'Groomer', status: 'Active' } });
      resolveServiceRequiredRole.mockReturnValue('Groomer');
      await expect(assign()).resolves.toBeDefined();
    });

    it('accepts any clinical role when the service requires none', async () => {
      mockAssign();
      resolveServiceRequiredRole.mockReturnValue(null);
      await expect(assign()).resolves.toBeDefined();
    });

    it('skips the role check when the service document is not found', async () => {
      mockAssign({ service: null });
      await expect(assign()).resolves.toBeDefined();
      expect(resolveServiceRequiredRole).not.toHaveBeenCalled();
    });

    it('skips the service lookup when the appointment service has no serviceId', async () => {
      mockAssign({ appointmentService: { orderId: ID3, status: 'Waiting' } });
      await expect(assign()).resolves.toBeDefined();
      expect(Service.findById).not.toHaveBeenCalled();
    });
  });

  describe('staff schedule (only when the order has a date)', () => {
    beforeEach(() => {
      getShiftFromTime.mockReturnValue('Morning');
      findStaffBusyBlock.mockResolvedValue(null);
      mockCurrentTimeVN.mockReturnValue('14:00');
    });

    it('does not consult the schedule when the order has no date', async () => {
      mockAssign({ order: { derivedStatus: 'CheckedIn' } });
      await assign();
      expect(findStaffBusyBlock).not.toHaveBeenCalled();
      expect(getShiftFromTime).not.toHaveBeenCalled();
    });

    it('prefers the appointment service scheduledStart to derive the shift', async () => {
      mockAssign({
        appointmentService: { orderId: ID3, status: 'Waiting', serviceId: ID4, scheduledStart: '09:15' },
        order: { derivedStatus: 'CheckedIn', date: TOMORROW, slotStart: '13:00' },
      });
      await assign();
      expect(getShiftFromTime).toHaveBeenCalledWith('09:15');
      expect(findStaffBusyBlock).toHaveBeenCalledWith({ staffId: ID2, date: TOMORROW, shift: 'Morning' });
    });

    it('falls back to the order slotStart', async () => {
      mockAssign({ order: { derivedStatus: 'CheckedIn', date: TOMORROW, slotStart: '13:00' } });
      await assign();
      expect(getShiftFromTime).toHaveBeenCalledWith('13:00');
    });

    it('falls back to the current Vietnam time', async () => {
      mockAssign({ order: { derivedStatus: 'CheckedIn', date: TOMORROW } });
      await assign();
      expect(getShiftFromTime).toHaveBeenCalledWith('14:00');
    });

    it('409s when the staff member reported busy for that shift', async () => {
      mockAssign({ order: { derivedStatus: 'CheckedIn', date: TOMORROW, slotStart: '09:00' } });
      findStaffBusyBlock.mockResolvedValue({ _id: 'block' });
      await expectReject(
        assign(),
        409,
        `Nhân sự "BS. Nguyễn A" đã báo bận vào ca Morning ngày ${TOMORROW}`,
      );
    });

    it('succeeds when no busy block exists', async () => {
      mockAssign({ order: { derivedStatus: 'CheckedIn', date: TOMORROW, slotStart: '09:00' } });
      await expect(assign()).resolves.toMatchObject({ assignedStaffId: ID2 });
    });
  });
});

// ---------------------------------------------------------------------------
// validateGetServicesByAssignedStaffId
// ---------------------------------------------------------------------------
describe('validateGetServicesByAssignedStaffId', () => {
  const mockStaff = (staff = { role: 'Veterinarian' }) => User.findById.mockReturnValue(query(staff));

  it.each([undefined, null, {}, { assignedStaffId: '' }])('requires assignedStaffId (payload %p)', async (payload) => {
    await expectReject(validateGetServicesByAssignedStaffId(payload), 400, 'assignedStaffId là bắt buộc');
  });

  it('rejects an invalid assignedStaffId', async () => {
    await expectReject(
      validateGetServicesByAssignedStaffId({ assignedStaffId: 'abc' }),
      400,
      'assignedStaffId không hợp lệ',
    );
    expect(User.findById).not.toHaveBeenCalled();
  });

  it.each(['Foo', 'done', 123, null, ''])('rejects status %p', async (status) => {
    await expectReject(
      validateGetServicesByAssignedStaffId({ assignedStaffId: ID, status }),
      400,
      `status phải là một trong: ${SERVICE_STATUSES.join(', ')}`,
    );
  });

  it.each(SERVICE_STATUSES)('accepts status %s', async (status) => {
    mockStaff();
    await expect(validateGetServicesByAssignedStaffId({ assignedStaffId: ID, status })).resolves.toEqual({
      assignedStaffId: ID,
      status,
    });
  });

  it('accepts a missing status', async () => {
    mockStaff({ role: 'Groomer' });
    await expect(validateGetServicesByAssignedStaffId({ assignedStaffId: ID })).resolves.toEqual({
      assignedStaffId: ID,
      status: undefined,
    });
  });

  it('404s when the staff member does not exist', async () => {
    mockStaff(null);
    await expectReject(
      validateGetServicesByAssignedStaffId({ assignedStaffId: ID }),
      404,
      'Không tìm thấy nhân viên',
    );
    expect(User.findById).toHaveBeenCalledWith(ID);
  });

  it.each(['Receptionist', 'Admin', 'PetOwner'])('rejects role %s', async (role) => {
    mockStaff({ role });
    await expectReject(
      validateGetServicesByAssignedStaffId({ assignedStaffId: ID }),
      400,
      'Nhân viên phải có vai trò Veterinarian hoặc Groomer',
    );
  });

  it('does not require the staff member to be Active (history stays viewable)', async () => {
    mockStaff({ role: 'Groomer', status: 'Inactive' });
    await expect(validateGetServicesByAssignedStaffId({ assignedStaffId: ID })).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// validateCancelAppointmentService
// ---------------------------------------------------------------------------
describe('validateCancelAppointmentService', () => {
  const REQUIRED = 'Vui lòng nhập lý do hủy';

  it.each([undefined, null, '', 'abc'])('rejects appointmentServiceId %p', async (id) => {
    await expectReject(validateCancelAppointmentService(id, { reason: 'x' }), 400, 'ID dịch vụ lịch hẹn không hợp lệ');
  });

  it('returns the trimmed reason', async () => {
    await expect(validateCancelAppointmentService(ID, { reason: '  Bận đột xuất  ' })).resolves.toEqual({
      appointmentServiceId: ID,
      reason: 'Bận đột xuất',
    });
  });

  it('accepts cancelReason as an alias', async () => {
    await expect(validateCancelAppointmentService(ID, { cancelReason: 'Đổi kế hoạch' })).resolves.toEqual({
      appointmentServiceId: ID,
      reason: 'Đổi kế hoạch',
    });
  });

  it('prefers reason over cancelReason', async () => {
    const result = await validateCancelAppointmentService(ID, { reason: 'A', cancelReason: 'B' });
    expect(result.reason).toBe('A');
  });

  it('does not fall back to cancelReason when reason is defined but empty', async () => {
    await expectReject(validateCancelAppointmentService(ID, { reason: '', cancelReason: 'B' }), 400, REQUIRED);
  });

  it.each([undefined, null, {}, { reason: null }, { reason: '' }, { reason: '   ' }])(
    'requires a reason (payload %p)',
    async (payload) => {
      await expectReject(validateCancelAppointmentService(ID, payload), 400, REQUIRED);
    },
  );

  it.each([123, true, {}, ['x']])('rejects non-string reason %p', async (reason) => {
    await expectReject(validateCancelAppointmentService(ID, { reason }), 400, 'Lý do hủy phải là chuỗi');
  });

  it('accepts 200 characters and rejects 201', async () => {
    await expect(validateCancelAppointmentService(ID, { reason: 'a'.repeat(200) })).resolves.toBeDefined();
    await expectReject(
      validateCancelAppointmentService(ID, { reason: 'a'.repeat(201) }),
      400,
      'Lý do hủy tối đa 200 ký tự',
    );
  });

  it('measures length after trimming', async () => {
    await expect(validateCancelAppointmentService(ID, { reason: ` ${'a'.repeat(200)} ` })).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// validateUpdateAppointmentServiceStatus
// ---------------------------------------------------------------------------
describe('validateUpdateAppointmentServiceStatus', () => {
  const mockHappyPath = ({ appointmentService, order } = {}) => {
    AppointmentService.findById.mockReturnValue(
      query(appointmentService === undefined ? { orderId: ID2 } : appointmentService),
    );
    AppointmentOrder.findById.mockReturnValue(
      query(order === undefined ? { derivedStatus: 'InProgress' } : order),
    );
  };

  it.each([undefined, null, '', 'abc'])('rejects appointmentServiceId %p', async (id) => {
    await expectReject(
      validateUpdateAppointmentServiceStatus(id, { status: 'Done' }),
      400,
      'ID dịch vụ lịch hẹn không hợp lệ',
    );
  });

  it.each([undefined, null, {}, { status: '' }])('requires status (payload %p)', async (payload) => {
    await expectReject(validateUpdateAppointmentServiceStatus(ID, payload), 400, 'status là bắt buộc');
  });

  it.each(['Unknown', 'done', 123, true])('rejects status %p', async (status) => {
    await expectReject(
      validateUpdateAppointmentServiceStatus(ID, { status }),
      400,
      `status phải là một trong: ${SERVICE_STATUSES.join(', ')}`,
    );
    expect(AppointmentService.findById).not.toHaveBeenCalled();
  });

  it.each(SERVICE_STATUSES)('accepts status %s', async (status) => {
    mockHappyPath();
    await expect(validateUpdateAppointmentServiceStatus(ID, { status })).resolves.toEqual({
      appointmentServiceId: ID,
      status,
    });
  });

  it('404s when the appointment service does not exist', async () => {
    mockHappyPath({ appointmentService: null });
    await expectReject(
      validateUpdateAppointmentServiceStatus(ID, { status: 'Done' }),
      404,
      'Không tìm thấy dịch vụ trong lịch hẹn',
    );
    expect(AppointmentOrder.findById).not.toHaveBeenCalled();
  });

  it('404s when the parent order does not exist', async () => {
    mockHappyPath({ order: null });
    await expectReject(
      validateUpdateAppointmentServiceStatus(ID, { status: 'Done' }),
      404,
      'Không tìm thấy lịch hẹn',
    );
    expect(AppointmentOrder.findById).toHaveBeenCalledWith(ID2);
  });

  it.each(BLOCKED_ORDER_STATUSES)('409s when the order is %s', async (derivedStatus) => {
    mockHappyPath({ order: { derivedStatus } });
    await expectReject(
      validateUpdateAppointmentServiceStatus(ID, { status: 'Done' }),
      409,
      `Không thể cập nhật dịch vụ của lịch hẹn đang ở trạng thái "${derivedStatus}"`,
    );
  });

  it.each(['Booked', 'CheckedIn', 'InProgress', 'WaitOwner'])('allows updates while the order is %s', async (derivedStatus) => {
    mockHappyPath({ order: { derivedStatus } });
    await expect(validateUpdateAppointmentServiceStatus(ID, { status: 'Done' })).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// validateStartAppointmentService
// ---------------------------------------------------------------------------
describe('validateStartAppointmentService', () => {
  // First findById = the start check, second = the delegated status update
  const mockStart = ({ service = {}, order = { derivedStatus: 'CheckedIn' }, previous = null } = {}) => {
    AppointmentService.findById
      .mockReturnValueOnce(
        query({ orderId: ID3, assignedStaffId: ID2, status: 'Waiting', sequenceNo: 2, ...service }),
      )
      .mockReturnValueOnce(query({ orderId: ID3 }));
    AppointmentService.findOne.mockReturnValue(query(previous));
    AppointmentOrder.findById.mockReturnValue(query(order));
  };

  it('rejects an invalid appointmentServiceId', async () => {
    await expectReject(validateStartAppointmentService('abc', ID2), 400, 'ID dịch vụ lịch hẹn không hợp lệ');
    await expectReject(validateStartAppointmentService(undefined, ID2), 400, 'ID dịch vụ lịch hẹn không hợp lệ');
  });

  it.each([undefined, null, '', 'abc'])('rejects staffId %p', async (staffId) => {
    await expectReject(validateStartAppointmentService(ID, staffId), 400, 'staffId không hợp lệ');
  });

  it('404s when the appointment service does not exist', async () => {
    AppointmentService.findById.mockReturnValue(query(null));
    await expectReject(validateStartAppointmentService(ID, ID2), 404, 'Không tìm thấy dịch vụ trong lịch hẹn');
  });

  it('403s when assigned to somebody else', async () => {
    mockStart({ service: { assignedStaffId: ID4 } });
    await expectReject(
      validateStartAppointmentService(ID, ID2),
      403,
      'Bạn chỉ có thể thao tác trên dịch vụ được phân công cho mình',
    );
  });

  it('403s when nobody is assigned', async () => {
    mockStart({ service: { assignedStaffId: null } });
    await expectReject(
      validateStartAppointmentService(ID, ID2),
      403,
      'Bạn chỉ có thể thao tác trên dịch vụ được phân công cho mình',
    );
  });

  it('compares ids as strings (ObjectId-like values work)', async () => {
    mockStart({ service: { assignedStaffId: { toString: () => ID2 } } });
    await expect(validateStartAppointmentService(ID, ID2)).resolves.toBeDefined();
  });

  it.each(['Booked', 'InProgress', 'Done', 'Cancelled', 'Overdue'])('409s when the service is %s', async (status) => {
    mockStart({ service: { status } });
    await expectReject(
      validateStartAppointmentService(ID, ID2),
      409,
      `Chỉ có thể bắt đầu dịch vụ đang ở trạng thái chờ (Waiting), hiện tại: "${status}"`,
    );
  });

  describe('BR-12: service order', () => {
    it('looks for unfinished services with a lower sequenceNo in the same order', async () => {
      mockStart();
      await validateStartAppointmentService(ID, ID2);
      expect(AppointmentService.findOne).toHaveBeenCalledWith({
        orderId: ID3,
        sequenceNo: { $lt: 2 },
        status: { $nin: ['Done', 'Cancelled'] },
      });
    });

    it('409s and names the previous service', async () => {
      mockStart({ previous: { sequenceNo: 1, serviceId: { name: 'Tắm' } } });
      await expectReject(
        validateStartAppointmentService(ID, ID2),
        409,
        'Không thể bắt đầu: Dịch vụ đứng trước "Tắm" (thứ tự #1) chưa hoàn thành',
      );
    });

    it('falls back to #sequenceNo when the previous service name is unavailable', async () => {
      mockStart({ previous: { sequenceNo: 1, serviceId: null } });
      await expectReject(
        validateStartAppointmentService(ID, ID2),
        409,
        'Không thể bắt đầu: Dịch vụ đứng trước "#1" (thứ tự #1) chưa hoàn thành',
      );
    });

    it('skips the ordering check when sequenceNo is not a number', async () => {
      mockStart({ service: { sequenceNo: undefined } });
      await expect(validateStartAppointmentService(ID, ID2)).resolves.toBeDefined();
      expect(AppointmentService.findOne).not.toHaveBeenCalled();
    });
  });

  it('returns InProgress after delegating to the status validator', async () => {
    mockStart();
    await expect(validateStartAppointmentService(ID, ID2)).resolves.toEqual({
      appointmentServiceId: ID,
      status: 'InProgress',
    });
  });

  it.each(BLOCKED_ORDER_STATUSES)('propagates the status validator 409 when the order is %s', async (derivedStatus) => {
    mockStart({ order: { derivedStatus } });
    await expectReject(
      validateStartAppointmentService(ID, ID2),
      409,
      `Không thể cập nhật dịch vụ của lịch hẹn đang ở trạng thái "${derivedStatus}"`,
    );
  });
});

// ---------------------------------------------------------------------------
// validateCompleteAppointmentService
// ---------------------------------------------------------------------------
describe('validateCompleteAppointmentService', () => {
  const mockComplete = ({ service = {}, order = { derivedStatus: 'InProgress' } } = {}) => {
    AppointmentService.findById
      .mockReturnValueOnce(query({ assignedStaffId: ID2, status: 'InProgress', ...service }))
      .mockReturnValueOnce(query({ orderId: ID3 }));
    AppointmentOrder.findById.mockReturnValue(query(order));
  };

  it.each([undefined, null, '', 'abc'])('rejects appointmentServiceId %p', async (id) => {
    await expectReject(validateCompleteAppointmentService(id, ID2), 400, 'ID dịch vụ lịch hẹn không hợp lệ');
  });

  it.each([undefined, null, '', 'abc'])('rejects groomerId %p', async (groomerId) => {
    await expectReject(validateCompleteAppointmentService(ID, groomerId), 400, 'groomerId không hợp lệ');
    expect(AppointmentService.findById).not.toHaveBeenCalled();
  });

  it('404s when the appointment service does not exist', async () => {
    AppointmentService.findById.mockReturnValue(query(null));
    await expectReject(validateCompleteAppointmentService(ID, ID2), 404, 'Không tìm thấy dịch vụ trong lịch hẹn');
  });

  it('403s when assigned to a different groomer (IDOR guard)', async () => {
    mockComplete({ service: { assignedStaffId: ID4 } });
    await expectReject(
      validateCompleteAppointmentService(ID, ID2),
      403,
      'Bạn chỉ có thể thao tác trên dịch vụ được phân công cho mình',
    );
  });

  it.each(['Booked', 'Waiting', 'Done', 'Cancelled', 'Overdue'])('409s when the service is %s', async (status) => {
    mockComplete({ service: { status } });
    await expectReject(
      validateCompleteAppointmentService(ID, ID2),
      409,
      `Chỉ có thể hoàn thành dịch vụ đang thực hiện (InProgress), hiện tại: "${status}"`,
    );
  });

  it('returns Done for an InProgress service assigned to the groomer', async () => {
    mockComplete();
    await expect(validateCompleteAppointmentService(ID, ID2)).resolves.toEqual({
      appointmentServiceId: ID,
      status: 'Done',
    });
  });

  it.each(BLOCKED_ORDER_STATUSES)('propagates the status validator 409 when the order is %s', async (derivedStatus) => {
    mockComplete({ order: { derivedStatus } });
    await expectReject(
      validateCompleteAppointmentService(ID, ID2),
      409,
      `Không thể cập nhật dịch vụ của lịch hẹn đang ở trạng thái "${derivedStatus}"`,
    );
  });
});

// ---------------------------------------------------------------------------
// validateCreateGroomingNote
// ---------------------------------------------------------------------------
describe('validateCreateGroomingNote', () => {
  const NO_CONTENT = 'Vui lòng nhập ít nhất một ghi chú hoặc tải lên ít nhất một ảnh';
  const file = (content = 'img') => ({ buffer: Buffer.from(content), originalname: 'a.jpg' });

  const mockService = (service = {}) =>
    AppointmentService.findById.mockReturnValue(
      query(service === null ? null : { assignedStaffId: ID2, status: 'InProgress', groomingNote: null, ...service }),
    );

  const create = (payload, files) => validateCreateGroomingNote(ID, ID2, payload, files);

  describe('before any database access', () => {
    it.each([undefined, null, '', 'abc'])('rejects appointmentServiceId %p', async (id) => {
      await expectReject(
        validateCreateGroomingNote(id, ID2, { beforeNote: 'x' }),
        400,
        'ID dịch vụ lịch hẹn không hợp lệ',
      );
    });

    it.each([undefined, null, '', 'abc'])('rejects groomerId %p', async (groomerId) => {
      await expectReject(
        validateCreateGroomingNote(ID, groomerId, { beforeNote: 'x' }),
        400,
        'groomerId không hợp lệ',
      );
    });

    it.each([['abc'], [42], [true], [[]], [['beforeNote']]])('rejects payload %p', async (payload) => {
      await expectReject(create(payload), 400, 'Dữ liệu ghi chú không hợp lệ');
    });

    it('rejects unknown fields (e.g. photo URLs may not be sent in the body)', async () => {
      await expectReject(
        create({ beforeNote: 'x', beforePhotoUrl: 'http://x', foo: 1 }),
        400,
        'Không được truyền các trường: beforePhotoUrl, foo',
      );
    });

    it.each(['beforeNote', 'afterNote', 'recommendations'])('rejects non-string %s', async (field) => {
      await expectReject(create({ [field]: 123 }), 400, `${field} phải là chuỗi`);
    });

    it.each(['beforeNote', 'afterNote', 'recommendations'])('rejects %s over 1000 characters', async (field) => {
      await expectReject(create({ [field]: 'a'.repeat(1001) }), 400, `${field} tối đa 1000 ký tự`);
    });

    it('requires at least one note or photo', async () => {
      await expectReject(create({}), 400, NO_CONTENT);
      await expectReject(create(undefined), 400, NO_CONTENT);
      await expectReject(create(null), 400, NO_CONTENT);
    });

    it('treats blank text fields as empty', async () => {
      await expectReject(create({ beforeNote: '   ', afterNote: null, recommendations: undefined }), 400, NO_CONTENT);
    });

    it('ignores empty or buffer-less photo files', async () => {
      await expectReject(
        create({}, { beforePhoto: [{ buffer: Buffer.alloc(0) }], afterPhoto: [{ originalname: 'x.jpg' }] }),
        400,
        NO_CONTENT,
      );
      await expectReject(create({}, { beforePhoto: [], afterPhoto: undefined }), 400, NO_CONTENT);
    });

    it('never queries the database for any of the failures above', async () => {
      await expectReject(create({}), 400);
      await expectReject(create({ foo: 'x' }), 400);
      await expectReject(create({ beforeNote: 'a'.repeat(1001) }), 400);
      expect(AppointmentService.findById).not.toHaveBeenCalled();
    });
  });

  describe('service checks', () => {
    it('404s when the appointment service does not exist', async () => {
      mockService(null);
      await expectReject(create({ beforeNote: 'x' }), 404, 'Không tìm thấy dịch vụ trong lịch hẹn');
    });

    it('403s when assigned to a different groomer', async () => {
      mockService({ assignedStaffId: ID4 });
      await expectReject(
        create({ beforeNote: 'x' }),
        403,
        'Bạn chỉ có thể thao tác trên dịch vụ được phân công cho mình',
      );
    });

    it.each(['Booked', 'Waiting', 'Cancelled', 'Overdue'])('409s when the service is %s', async (status) => {
      mockService({ status });
      await expectReject(
        create({ beforeNote: 'x' }),
        409,
        `Chỉ có thể tạo ghi chú cho dịch vụ đang thực hiện hoặc đã hoàn thành (hiện tại: "${status}")`,
      );
    });

    it.each(['InProgress', 'Done'])('accepts a %s service', async (status) => {
      mockService({ status });
      await expect(create({ beforeNote: 'x' })).resolves.toBeDefined();
    });

    it('409s when the service already has a grooming note', async () => {
      mockService({ groomingNote: ID3 });
      await expectReject(create({ beforeNote: 'x' }), 409, 'Dịch vụ này đã có ghi chú chăm sóc');
    });
  });

  describe('success', () => {
    it('returns trimmed notes and no photos for a text-only request', async () => {
      mockService();
      await expect(
        create({ beforeNote: '  Lông rối  ', afterNote: 'Gọn gàng', recommendations: '   ' }),
      ).resolves.toEqual({
        appointmentServiceId: ID,
        groomerId: ID2,
        note: { beforeNote: 'Lông rối', afterNote: 'Gọn gàng' },
        photos: {},
      });
    });

    it('accepts exactly 1000 characters', async () => {
      mockService();
      const result = await create({ recommendations: 'a'.repeat(1000) });
      expect(result.note.recommendations).toHaveLength(1000);
    });

    it('measures length after trimming', async () => {
      mockService();
      await expect(create({ beforeNote: ` ${'a'.repeat(1000)} ` })).resolves.toBeDefined();
    });

    it('accepts a photo-only request and passes the file objects through', async () => {
      mockService();
      const before = file('before');
      const after = file('after');
      const result = await create({}, { beforePhoto: [before], afterPhoto: [after] });
      expect(result.note).toEqual({});
      expect(result.photos.beforePhoto).toBe(before);
      expect(result.photos.afterPhoto).toBe(after);
    });

    it('uses only the first file of each field and ignores unrelated fields', async () => {
      mockService();
      const first = file('first');
      const result = await create({}, { beforePhoto: [first, file('second')], otherPhoto: [file()] });
      expect(result.photos).toEqual({ beforePhoto: first });
    });

    it('accepts notes and photos together', async () => {
      mockService();
      const result = await create({ afterNote: 'Xong' }, { afterPhoto: [file()] });
      expect(result.note).toEqual({ afterNote: 'Xong' });
      expect(Object.keys(result.photos)).toEqual(['afterPhoto']);
    });
  });
});

// ---------------------------------------------------------------------------
// validateGetGroomingNoteByServiceId
// ---------------------------------------------------------------------------
describe('validateGetGroomingNoteByServiceId', () => {
  it.each([undefined, null, '', 'abc'])('rejects appointmentServiceId %p', async (id) => {
    await expectReject(validateGetGroomingNoteByServiceId(id, ID2), 400, 'ID dịch vụ lịch hẹn không hợp lệ');
  });

  it.each([undefined, null, '', 'abc'])('rejects groomerId %p', async (groomerId) => {
    await expectReject(validateGetGroomingNoteByServiceId(ID, groomerId), 400, 'groomerId không hợp lệ');
    expect(AppointmentService.findById).not.toHaveBeenCalled();
  });

  it('404s when the appointment service does not exist', async () => {
    AppointmentService.findById.mockReturnValue(query(null));
    await expectReject(validateGetGroomingNoteByServiceId(ID, ID2), 404, 'Không tìm thấy dịch vụ trong lịch hẹn');
  });

  it('403s when assigned to a different groomer', async () => {
    AppointmentService.findById.mockReturnValue(query({ assignedStaffId: ID4 }));
    await expectReject(
      validateGetGroomingNoteByServiceId(ID, ID2),
      403,
      'Bạn chỉ có thể thao tác trên dịch vụ được phân công cho mình',
    );
  });

  it('returns both ids for the assigned groomer', async () => {
    AppointmentService.findById.mockReturnValue(query({ assignedStaffId: ID2 }));
    await expect(validateGetGroomingNoteByServiceId(ID, ID2)).resolves.toEqual({
      appointmentServiceId: ID,
      groomerId: ID2,
    });
    expect(AppointmentService.findById).toHaveBeenCalledWith(ID);
  });
});

// ---------------------------------------------------------------------------
// validateGetMyGroomingNotes
// ---------------------------------------------------------------------------
describe('validateGetMyGroomingNotes', () => {
  it('returns the groomerId when valid', async () => {
    await expect(validateGetMyGroomingNotes({ groomerId: ID })).resolves.toEqual({ groomerId: ID });
  });

  it.each([undefined, null, '', 'abc'])('rejects groomerId %p', async (groomerId) => {
    await expectReject(validateGetMyGroomingNotes({ groomerId }), 400, 'groomerId không hợp lệ');
  });

  it('rejects when called without arguments', async () => {
    await expectReject(validateGetMyGroomingNotes(), 400, 'groomerId không hợp lệ');
  });
});