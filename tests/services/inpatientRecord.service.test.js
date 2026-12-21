/**
 * Unit tests for src/services/inpatientRecord.service.js
 *
 * Toàn bộ model và nodemailer đều được mock → không cần kết nối MongoDB.
 */

jest.mock('../../src/models/InpatientRecord', () => ({
  findById: jest.fn(),
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
  countDocuments: jest.fn(),
  exists: jest.fn(),
  create: jest.fn(),
}));
jest.mock('../../src/models/User', () => ({ findById: jest.fn() }));
jest.mock('../../src/models/Pet', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../../src/models/AppointmentOrder', () => ({ findById: jest.fn() }));
jest.mock('../../src/models/Cage', () => ({
  findById: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock('../../src/models/CageAssignment', () => ({
  findOneAndUpdate: jest.fn(),
  create: jest.fn(),
  deleteOne: jest.fn(),
  updateOne: jest.fn(),
}));
jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
jest.mock('../../src/config/cloudinary', () => ({
  uploader: {
    upload_stream: jest.fn(),
    destroy: jest.fn(),
  },
}));

const nodemailer = require('nodemailer');
const cloudinary = require('../../src/config/cloudinary');
const InpatientRecord = require('../../src/models/InpatientRecord');
const User = require('../../src/models/User');
const Pet = require('../../src/models/Pet');
const AppointmentOrder = require('../../src/models/AppointmentOrder');
const Cage = require('../../src/models/Cage');
const CageAssignment = require('../../src/models/CageAssignment');
const service = require('../../src/services/inpatientRecord.service');

const { ServiceError } = service;

// ---------------------------------------------------------------- helpers

/** Query giả hỗ trợ chuỗi select/populate/sort/skip/limit rồi lean() trả về `result`. */
const query = (result) => {
  const q = {};
  ['select', 'populate', 'sort', 'skip', 'limit'].forEach((m) => {
    q[m] = jest.fn().mockReturnValue(q);
  });
  q.lean = jest.fn().mockResolvedValue(result);
  return q;
};

/** Chờ các promise "bắn rồi quên" (notifyOwner...) chạy xong. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

const expectServiceError = async (promise, status, message) => {
  const err = await promise.then(
    () => {
      throw new Error('Expected promise to reject');
    },
    (e) => e
  );
  expect(err).toBeInstanceOf(ServiceError);
  expect(err.status).toBe(status);
  if (message) expect(err.message).toBe(message);
};

const populatedRecord = (overrides = {}) => ({
  _id: 'rec1',
  petId: { _id: 'pet1', name: 'Mimi', ownerId: 'owner1' },
  attendingVetId: { fullName: 'BS. Lan' },
  cageId: { label: 'A1' },
  admittedAt: new Date('2026-12-11T03:00:00Z'),
  dischargedAt: new Date('2026-12-12T03:00:00Z'),
  initialDiagnosis: 'Viêm ruột',
  ...overrides,
});

const owner = (overrides = {}) => ({
  fullName: 'Nguyễn Văn A',
  email: 'owner@example.com',
  isEmailVerified: true,
  ...overrides,
});

const ORIGINAL_ENV = { ...process.env };
let sendMail;

beforeEach(() => {
  jest.resetAllMocks();
  sendMail = jest.fn().mockResolvedValue({});
  nodemailer.createTransport.mockReturnValue({ sendMail });
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** Bật gửi mail thật (mặc định NODE_ENV=test nên service bỏ qua). */
const enableEmail = () => {
  process.env.NODE_ENV = 'production';
  process.env.EMAIL_USER = 'clinic@example.com';
  process.env.EMAIL_PASS = 'secret';
};

// ---------------------------------------------------------------- create

describe('create (nhập viện)', () => {
  const vetId = 'vet1';
  const data = {
    petId: 'pet1',
    orderId: 'order1',
    cageId: 'cage1',
    initialDiagnosis: 'Viêm ruột',
    treatmentPlan: 'Truyền dịch',
  };

  /** Dựng toàn bộ mock cho luồng thành công; test có thể ghi đè từng phần sau đó. */
  const setupHappyPath = () => {
    Pet.findById.mockReturnValue(query({ status: 'Active', weight: 5 }));
    AppointmentOrder.findById.mockReturnValue(query({ petId: 'pet1', derivedStatus: 'Confirmed' }));
    InpatientRecord.exists.mockResolvedValue(null);
    Cage.findById.mockReturnValue(query({ zone: 'InpatientWard', maxWeightKg: 10 }));
    Cage.findOneAndUpdate.mockResolvedValue({ _id: 'cage1' });
    Cage.updateOne.mockResolvedValue({});
    CageAssignment.findOneAndUpdate.mockResolvedValue(null);
    CageAssignment.create.mockResolvedValue({ _id: 'assign1' });
    CageAssignment.deleteOne.mockResolvedValue({});
    CageAssignment.updateOne.mockResolvedValue({});
    InpatientRecord.create.mockResolvedValue({ _id: 'rec1' });
    InpatientRecord.findById.mockReturnValue(query(populatedRecord()));
    User.findById.mockReturnValue(query(owner()));
  };

  beforeEach(setupHappyPath);

  describe('validation', () => {
    it('404 khi không tìm thấy thú cưng', async () => {
      Pet.findById.mockReturnValue(query(null));
      await expectServiceError(service.create(vetId, data), 404, 'Không tìm thấy thú cưng');
    });

    it('404 khi thú cưng không còn Active', async () => {
      Pet.findById.mockReturnValue(query({ status: 'Inactive', weight: 5 }));
      await expectServiceError(service.create(vetId, data), 404, 'Không tìm thấy thú cưng');
    });

    it('404 khi không tìm thấy lịch hẹn', async () => {
      AppointmentOrder.findById.mockReturnValue(query(null));
      await expectServiceError(service.create(vetId, data), 404, 'Không tìm thấy lịch hẹn');
    });

    it('400 khi lịch hẹn không thuộc thú cưng', async () => {
      AppointmentOrder.findById.mockReturnValue(query({ petId: 'otherPet', derivedStatus: 'Confirmed' }));
      await expectServiceError(service.create(vetId, data), 400, 'Lịch hẹn không thuộc thú cưng này');
    });

    it('so sánh petId theo chuỗi (ObjectId vs string)', async () => {
      AppointmentOrder.findById.mockReturnValue(
        query({ petId: { toString: () => 'pet1' }, derivedStatus: 'Confirmed' })
      );
      await expect(service.create(vetId, data)).resolves.toBeDefined();
    });

    it('400 khi lịch hẹn đã huỷ', async () => {
      AppointmentOrder.findById.mockReturnValue(query({ petId: 'pet1', derivedStatus: 'Cancelled' }));
      await expectServiceError(service.create(vetId, data), 400, 'Lịch hẹn đã bị huỷ');
    });

    it('409 khi thú cưng đang trong đợt nội trú khác', async () => {
      InpatientRecord.exists.mockResolvedValue({ _id: 'old' });
      await expectServiceError(service.create(vetId, data), 409, 'Thú cưng đang trong đợt nội trú khác');
      expect(InpatientRecord.exists).toHaveBeenCalledWith({ petId: 'pet1', status: 'Admitted' });
    });

    it('404 khi không tìm thấy lồng', async () => {
      Cage.findById.mockReturnValue(query(null));
      await expectServiceError(service.create(vetId, data), 404, 'Không tìm thấy lồng');
    });

    it('400 khi lồng không thuộc khu nội trú', async () => {
      Cage.findById.mockReturnValue(query({ zone: 'Holding', maxWeightKg: 10 }));
      await expectServiceError(service.create(vetId, data), 400, 'Lồng không thuộc khu nội trú');
    });

    it('400 khi cân nặng vượt giới hạn lồng', async () => {
      Pet.findById.mockReturnValue(query({ status: 'Active', weight: 10.5 }));
      await expectServiceError(
        service.create(vetId, data),
        400,
        'Cân nặng thú cưng vượt quá giới hạn của lồng'
      );
    });

    it.each([
      ['cân nặng bằng đúng giới hạn', 10, 10],
      ['thú cưng chưa có cân nặng', null, 10],
      ['lồng không giới hạn cân nặng', 50, null],
    ])('cho phép nhập viện khi %s', async (_label, weight, maxWeightKg) => {
      Pet.findById.mockReturnValue(query({ status: 'Active', weight }));
      Cage.findById.mockReturnValue(query({ zone: 'InpatientWard', maxWeightKg }));
      await expect(service.create(vetId, data)).resolves.toBeDefined();
    });

    it('409 khi chiếm lồng thất bại (lồng không còn Available) và không tạo gì thêm', async () => {
      Cage.findOneAndUpdate.mockResolvedValue(null);
      await expectServiceError(service.create(vetId, data), 409, 'Lồng đã có thú cưng khác');
      expect(CageAssignment.create).not.toHaveBeenCalled();
      expect(InpatientRecord.create).not.toHaveBeenCalled();
    });

    it('không động tới DB lồng/hồ sơ khi validation thất bại', async () => {
      AppointmentOrder.findById.mockReturnValue(query(null));
      await expect(service.create(vetId, data)).rejects.toBeInstanceOf(ServiceError);
      expect(Cage.findOneAndUpdate).not.toHaveBeenCalled();
      expect(InpatientRecord.create).not.toHaveBeenCalled();
    });
  });

  describe('luồng thành công', () => {
    it('chiếm lồng nguyên tử với điều kiện status Available', async () => {
      await service.create(vetId, data);
      expect(Cage.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'cage1', status: 'Available' },
        { status: 'Occupied' }
      );
    });

    it('tạo CageAssignment và InpatientRecord với bác sĩ đang đăng nhập', async () => {
      await service.create(vetId, data);

      expect(CageAssignment.create).toHaveBeenCalledWith({
        cageId: 'cage1',
        orderId: 'order1',
        assignedById: vetId,
      });
      expect(InpatientRecord.create).toHaveBeenCalledWith({
        petId: 'pet1',
        orderId: 'order1',
        attendingVetId: vetId,
        cageId: 'cage1',
        initialDiagnosis: 'Viêm ruột',
        treatmentPlan: 'Truyền dịch',
      });
    });

    it('trả về hồ sơ đã populate', async () => {
      const result = await service.create(vetId, data);
      expect(result).toEqual(populatedRecord());
      expect(InpatientRecord.findById).toHaveBeenCalledWith('rec1');
    });

    it('trả lồng chờ (Holding) của order khi chuyển sang nội trú', async () => {
      CageAssignment.findOneAndUpdate.mockResolvedValue({ _id: 'holdAssign', cageId: 'holdCage' });

      await service.create(vetId, data);

      expect(CageAssignment.findOneAndUpdate).toHaveBeenCalledWith(
        { orderId: 'order1', releasedAt: null },
        { releasedAt: expect.any(Date) }
      );
      expect(Cage.updateOne).toHaveBeenCalledWith({ _id: 'holdCage' }, { status: 'Available' });
    });

    it('không giải phóng lồng nào khi order không giữ lồng chờ', async () => {
      await service.create(vetId, data);
      expect(Cage.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('hoàn tác khi lỗi', () => {
    it('hoàn tác lồng + assignment khi tạo InpatientRecord lỗi và ném lại lỗi gốc', async () => {
      const boom = new Error('db down');
      InpatientRecord.create.mockRejectedValue(boom);

      await expect(service.create(vetId, data)).rejects.toBe(boom);

      expect(Cage.updateOne).toHaveBeenCalledWith({ _id: 'cage1' }, { status: 'Available' });
      expect(CageAssignment.deleteOne).toHaveBeenCalledWith({ _id: 'assign1' });
    });

    it('khôi phục assignment của lồng chờ đã giải phóng', async () => {
      CageAssignment.findOneAndUpdate.mockResolvedValue({ _id: 'holdAssign', cageId: 'holdCage' });
      InpatientRecord.create.mockRejectedValue(new Error('db down'));

      await expect(service.create(vetId, data)).rejects.toThrow('db down');

      expect(CageAssignment.updateOne).toHaveBeenCalledWith({ _id: 'holdAssign' }, { releasedAt: null });
    });

    it('không xoá assignment nếu CageAssignment.create lỗi (chưa có assignment)', async () => {
      CageAssignment.create.mockRejectedValue(new Error('fail'));

      await expect(service.create(vetId, data)).rejects.toThrow('fail');

      expect(Cage.updateOne).toHaveBeenCalledWith({ _id: 'cage1' }, { status: 'Available' });
      expect(CageAssignment.deleteOne).not.toHaveBeenCalled();
    });

    it('chuyển lỗi trùng khoá (11000) thành 409', async () => {
      InpatientRecord.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
      await expectServiceError(service.create(vetId, data), 409, 'Thú cưng đang trong đợt nội trú khác');
    });

    it('vẫn ném lỗi gốc dù một bước hoàn tác thất bại', async () => {
      InpatientRecord.create.mockRejectedValue(new Error('original'));
      Cage.updateOne.mockRejectedValue(new Error('rollback failed'));

      await expect(service.create(vetId, data)).rejects.toThrow('original');
    });
  });

  describe('email thông báo nhập viện', () => {
    it('gửi email tới chủ có email đã xác thực', async () => {
      enableEmail();

      await service.create(vetId, data);
      await flush();

      expect(User.findById).toHaveBeenCalledWith('owner1');
      expect(nodemailer.createTransport).toHaveBeenCalledWith({
        service: 'gmail',
        auth: { user: 'clinic@example.com', pass: 'secret' },
      });
      expect(sendMail).toHaveBeenCalledTimes(1);
      const mail = sendMail.mock.calls[0][0];
      expect(mail.to).toBe('owner@example.com');
      expect(mail.from).toContain('clinic@example.com');
      expect(mail.subject).toBe('[VCMOS] Thông báo nhập viện nội trú của Mimi');
      expect(mail.text).toContain('Mimi');
      expect(mail.text).toContain('Chẩn đoán ban đầu: Viêm ruột.');
      expect(mail.html).toContain('BS. Lan');
      expect(mail.html).toContain('A1');
    });

    it('bỏ dòng chẩn đoán khi không có chẩn đoán ban đầu', async () => {
      enableEmail();
      InpatientRecord.findById.mockReturnValue(query(populatedRecord({ initialDiagnosis: '' })));

      await service.create(vetId, data);
      await flush();

      const mail = sendMail.mock.calls[0][0];
      expect(mail.text).not.toContain('Chẩn đoán ban đầu');
      expect(mail.html).not.toContain('Chẩn đoán ban đầu');
    });

    it('escape HTML trong tên thú cưng và tên chủ', async () => {
      enableEmail();
      InpatientRecord.findById.mockReturnValue(
        query(populatedRecord({ petId: { _id: 'pet1', name: '<script>x</script>', ownerId: 'owner1' } }))
      );
      User.findById.mockReturnValue(query(owner({ fullName: 'A & "B"' })));

      await service.create(vetId, data);
      await flush();

      const { html } = sendMail.mock.calls[0][0];
      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
      expect(html).toContain('A &amp; &quot;B&quot;');
    });

    it('không gửi khi email chủ chưa xác thực', async () => {
      enableEmail();
      User.findById.mockReturnValue(query(owner({ isEmailVerified: false })));

      await service.create(vetId, data);
      await flush();

      expect(sendMail).not.toHaveBeenCalled();
    });

    it('không gửi khi chủ không có email hoặc không tồn tại', async () => {
      enableEmail();
      User.findById.mockReturnValue(query(owner({ email: '' })));
      await service.create(vetId, data);
      await flush();

      User.findById.mockReturnValue(query(null));
      InpatientRecord.findById.mockReturnValue(query(populatedRecord()));
      await service.create(vetId, data);
      await flush();

      expect(sendMail).not.toHaveBeenCalled();
    });

    it('không gửi khi thiếu EMAIL_USER/EMAIL_PASS (chỉ in log dev)', async () => {
      enableEmail();
      delete process.env.EMAIL_PASS;
      // Service in log "[DEV EMAIL INPATIENT]" ở chế độ dev → chặn để không làm bẩn output của Jest
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

      await service.create(vetId, data);
      await flush();

      expect(nodemailer.createTransport).not.toHaveBeenCalled();
      expect(sendMail).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('[DEV EMAIL INPATIENT] Gửi tới owner@example.com')
      );
    });

    it('không gửi khi NODE_ENV=test', async () => {
      enableEmail();
      process.env.NODE_ENV = 'test';

      await service.create(vetId, data);
      await flush();

      expect(sendMail).not.toHaveBeenCalled();
    });

    it('lỗi gửi mail không làm hỏng việc nhập viện (chỉ log lỗi)', async () => {
      enableEmail();
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      sendMail.mockRejectedValue(new Error('smtp down'));

      await expect(service.create(vetId, data)).resolves.toEqual(populatedRecord());
      await flush();

      expect(errorSpy).toHaveBeenCalledWith('Không gửi được email thông báo nhập viện:', 'smtp down');
    });
  });
});

// ---------------------------------------------------------------- list

describe('list', () => {
  const setup = (items = [{ _id: 'r1' }], total = 1) => {
    const q = query(items);
    InpatientRecord.find.mockReturnValue(q);
    InpatientRecord.countDocuments.mockResolvedValue(total);
    return q;
  };

  it('không có bộ lọc → filter rỗng', async () => {
    setup();
    await service.list('vet1', { page: 1, limit: 10 });
    expect(InpatientRecord.find).toHaveBeenCalledWith({});
    expect(InpatientRecord.countDocuments).toHaveBeenCalledWith({});
  });

  it('áp dụng status, petId, attendingVetId', async () => {
    setup();
    await service.list('vet1', { status: 'Admitted', petId: 'pet1', attendingVetId: 'vet2', page: 1, limit: 10 });
    expect(InpatientRecord.find).toHaveBeenCalledWith({
      status: 'Admitted',
      petId: 'pet1',
      attendingVetId: 'vet2',
    });
  });

  it('mine=true dùng bác sĩ đang đăng nhập và ưu tiên hơn attendingVetId', async () => {
    setup();
    await service.list('vet1', { mine: true, attendingVetId: 'vet2', page: 1, limit: 10 });
    expect(InpatientRecord.find).toHaveBeenCalledWith({ attendingVetId: 'vet1' });
  });

  it('phân trang, sắp xếp mới nhất trước, bỏ dailyLogs và chỉ populate 4 trường đầu', async () => {
    const q = setup([{ _id: 'r1' }], 25);

    const result = await service.list('vet1', { page: 3, limit: 10 });

    expect(q.select).toHaveBeenCalledWith('-dailyLogs');
    expect(q.sort).toHaveBeenCalledWith({ admittedAt: -1 });
    expect(q.skip).toHaveBeenCalledWith(20);
    expect(q.limit).toHaveBeenCalledWith(10);
    const populateArg = q.populate.mock.calls[0][0];
    expect(populateArg).toHaveLength(4);
    expect(populateArg.map((p) => p.path)).toEqual(['petId', 'attendingVetId', 'cageId', 'orderId']);
    expect(result).toEqual({ items: [{ _id: 'r1' }], total: 25, page: 3, limit: 10, totalPages: 3 });
  });

  it('totalPages = 0 khi không có kết quả', async () => {
    setup([], 0);
    const result = await service.list('vet1', { page: 1, limit: 10 });
    expect(result.totalPages).toBe(0);
    expect(result.items).toEqual([]);
  });
});

// ---------------------------------------------------------------- getById

describe('getById', () => {
  it('trả về hồ sơ đã populate', async () => {
    const q = query({ _id: 'rec1' });
    InpatientRecord.findById.mockReturnValue(q);

    await expect(service.getById('rec1')).resolves.toEqual({ _id: 'rec1' });
    expect(InpatientRecord.findById).toHaveBeenCalledWith('rec1');
    expect(q.populate.mock.calls[0][0]).toHaveLength(5);
  });

  it('404 khi không tồn tại', async () => {
    InpatientRecord.findById.mockReturnValue(query(null));
    await expectServiceError(service.getById('nope'), 404, 'Không tìm thấy hồ sơ nội trú');
  });
});

// ---------------------------------------------------------------- createLog

describe('createLog', () => {
  // 2026-12-11 10:00 UTC = 17:00 ngày 2026-12-11 giờ VN
  const NOW = new Date('2026-12-11T10:00:00Z');
  const TODAY_VN = '2026-12-11';

  const admittedRecord = (overrides = {}) => ({
    status: 'Admitted',
    admittedAt: new Date('2026-12-09T03:00:00Z'),
    ...overrides,
  });

  /** findOneAndUpdate trả về hồ sơ gồm 1 log cũ + log vừa push (lấy _id từ lệnh update). */
  const mockPush = () => {
    InpatientRecord.findOneAndUpdate.mockImplementation((_filter, update) =>
      query({ dailyLogs: [{ _id: 'older-log' }, update.$push.dailyLogs] })
    );
  };

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    InpatientRecord.findById.mockReturnValue(query(admittedRecord()));
    mockPush();
  });

  it('404 khi không tìm thấy hồ sơ', async () => {
    InpatientRecord.findById.mockReturnValue(query(null));
    await expectServiceError(service.createLog('rec1', 'vet1', {}), 404, 'Không tìm thấy hồ sơ nội trú');
  });

  it('400 khi hồ sơ đã xuất viện', async () => {
    InpatientRecord.findById.mockReturnValue(query(admittedRecord({ status: 'Discharged' })));
    await expectServiceError(
      service.createLog('rec1', 'vet1', {}),
      400,
      'Hồ sơ nội trú đã xuất viện, không thể thêm nhật ký'
    );
    expect(InpatientRecord.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('400 khi ghi nhật ký cho ngày tương lai', async () => {
    await expectServiceError(
      service.createLog('rec1', 'vet1', { date: '2026-12-12' }),
      400,
      'Không thể ghi nhật ký cho ngày trong tương lai'
    );
  });

  it('400 khi ngày trước ngày nhập viện', async () => {
    await expectServiceError(
      service.createLog('rec1', 'vet1', { date: '2026-12-08' }),
      400,
      'Ngày ghi nhật ký không được trước ngày nhập viện'
    );
  });

  it('so sánh ngày nhập viện theo giờ VN, không phải UTC', async () => {
    // 18:00 UTC ngày 10 = 01:00 ngày 11 giờ VN → ngày nhập viện (VN) là 2026-12-11
    InpatientRecord.findById.mockReturnValue(
      query(admittedRecord({ admittedAt: new Date('2026-12-10T18:00:00Z') }))
    );
    await expectServiceError(
      service.createLog('rec1', 'vet1', { date: '2026-12-10' }),
      400,
      'Ngày ghi nhật ký không được trước ngày nhập viện'
    );
  });

  it('mặc định date là hôm nay theo giờ VN', async () => {
    // 20:00 UTC ngày 11 = 03:00 ngày 12 giờ VN
    jest.setSystemTime(new Date('2026-12-11T20:00:00Z'));

    const log = await service.createLog('rec1', 'vet1', { observations: 'ổn' });

    expect(log.date).toBe('2026-12-12');
  });

  it('cho phép ngày bằng ngày nhập viện và ngày bằng hôm nay', async () => {
    await expect(service.createLog('rec1', 'vet1', { date: '2026-12-09' })).resolves.toBeDefined();
    await expect(service.createLog('rec1', 'vet1', { date: TODAY_VN })).resolves.toBeDefined();
  });

  it('push log với recordedById là bác sĩ đăng nhập, chặn race với xuất viện', async () => {
    const data = { date: TODAY_VN, observations: 'Ăn uống tốt', notes: 'Theo dõi thêm' };

    await service.createLog('rec1', 'vet1', data);

    const [filter, update, options] = InpatientRecord.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: 'rec1', status: 'Admitted' });
    expect(update.$push.dailyLogs).toEqual(
      expect.objectContaining({
        date: TODAY_VN,
        recordedById: 'vet1',
        observations: 'Ăn uống tốt',
        notes: 'Theo dõi thêm',
      })
    );
    expect(options).toEqual({ new: true });
  });

  it('trả về đúng log vừa thêm (theo _id sinh trước), không phải log khác', async () => {
    const log = await service.createLog('rec1', 'vet1', { date: TODAY_VN, observations: 'x' });

    expect(log._id).toBeDefined();
    expect(log._id).not.toBe('older-log');
    expect(log.observations).toBe('x');
  });

  it('400 khi hồ sơ vừa được xuất viện giữa hai bước (race)', async () => {
    InpatientRecord.findOneAndUpdate.mockReturnValue(query(null));
    await expectServiceError(
      service.createLog('rec1', 'vet1', { date: TODAY_VN }),
      400,
      'Hồ sơ nội trú đã xuất viện, không thể thêm nhật ký'
    );
  });

  it('tải ảnh nhật ký lên Cloudinary thành công và lưu imageUrls', async () => {
    let idx = 0;
    cloudinary.uploader.upload_stream.mockImplementation((options, cb) => ({
      end: () => {
        idx += 1;
        cb(null, {
          public_id: `${options.folder}/log_${idx}`,
          secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${options.folder}/log_${idx}.jpg`,
        });
      },
    }));

    const files = [
      { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), mimetype: 'image/jpeg', size: 4 },
      { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), mimetype: 'image/jpeg', size: 4 },
    ];
    const log = await service.createLog('rec1', 'vet1', { date: TODAY_VN, observations: 'Vết mổ khô' }, files);

    expect(cloudinary.uploader.upload_stream).toHaveBeenCalledTimes(2);
    expect(log.imageUrls).toEqual([
      'https://res.cloudinary.com/demo/image/upload/v1/inpatient-logs/rec1/log_1.jpg',
      'https://res.cloudinary.com/demo/image/upload/v1/inpatient-logs/rec1/log_2.jpg',
    ]);
  });

  it('502 và dọn sạch ảnh đã tải nếu Cloudinary lỗi giữa chừng', async () => {
    let idx = 0;
    cloudinary.uploader.upload_stream.mockImplementation((options, cb) => ({
      end: () => {
        idx += 1;
        if (idx === 1) {
          cb(null, {
            public_id: `${options.folder}/ok_1`,
            secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${options.folder}/ok_1.jpg`,
          });
        } else {
          cb(new Error('upload failed'));
        }
      },
    }));
    cloudinary.uploader.destroy.mockResolvedValue({ result: 'ok' });

    const files = [
      { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), mimetype: 'image/jpeg', size: 4 },
      { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), mimetype: 'image/jpeg', size: 4 },
    ];
    await expectServiceError(
      service.createLog('rec1', 'vet1', { date: TODAY_VN, observations: 'Có ảnh' }, files),
      502,
      'Không thể tải ảnh nhật ký nội trú lên hệ thống, vui lòng thử lại sau'
    );
    expect(cloudinary.uploader.destroy).toHaveBeenCalledWith('inpatient-logs/rec1/ok_1', {
      resource_type: 'image',
    });
    expect(InpatientRecord.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('dọn sạch ảnh đã tải nếu hồ sơ vừa xuất viện giữa chừng (race)', async () => {
    cloudinary.uploader.upload_stream.mockImplementation((options, cb) => ({
      end: () => {
        cb(null, {
          public_id: `${options.folder}/race_1`,
          secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${options.folder}/race_1.jpg`,
        });
      },
    }));
    cloudinary.uploader.destroy.mockResolvedValue({ result: 'ok' });
    InpatientRecord.findOneAndUpdate.mockReturnValue(query(null));

    const files = [
      { buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), mimetype: 'image/jpeg', size: 4 },
    ];
    await expectServiceError(
      service.createLog('rec1', 'vet1', { date: TODAY_VN, observations: 'Có ảnh' }, files),
      400,
      'Hồ sơ nội trú đã xuất viện, không thể thêm nhật ký'
    );
    expect(cloudinary.uploader.destroy).toHaveBeenCalledWith('inpatient-logs/rec1/race_1', {
      resource_type: 'image',
    });
  });
});

// ---------------------------------------------------------------- listLogs

describe('listLogs', () => {
  const logs = [
    { _id: 'a', date: '2026-12-09', createdAt: '2026-12-09T08:00:00Z' },
    { _id: 'b', date: '2026-12-10', createdAt: '2026-12-10T08:00:00Z' },
    { _id: 'c', date: '2026-12-10', createdAt: '2026-12-10T15:00:00Z' },
    { _id: 'd', date: '2026-12-11', createdAt: '2026-12-11T08:00:00Z' },
  ];
  const ids = (res) => res.items.map((l) => l._id);

  beforeEach(() => {
    InpatientRecord.findById.mockReturnValue(query({ dailyLogs: logs }));
  });

  it('404 khi không tìm thấy hồ sơ', async () => {
    InpatientRecord.findById.mockReturnValue(query(null));
    await expectServiceError(service.listLogs('rec1', {}), 404, 'Không tìm thấy hồ sơ nội trú');
  });

  it('sắp xếp ngày mới nhất trước, cùng ngày thì createdAt mới nhất trước', async () => {
    const res = await service.listLogs('rec1', {});
    expect(ids(res)).toEqual(['d', 'c', 'b', 'a']);
    expect(res.total).toBe(4);
  });

  it('lọc theo đúng ngày', async () => {
    const res = await service.listLogs('rec1', { date: '2026-12-10' });
    expect(ids(res)).toEqual(['c', 'b']);
    expect(res.total).toBe(2);
  });

  it('lọc khoảng from/to gồm cả hai đầu', async () => {
    const res = await service.listLogs('rec1', { from: '2026-12-10', to: '2026-12-11' });
    expect(ids(res)).toEqual(['d', 'c', 'b']);
  });

  it('chỉ from hoặc chỉ to', async () => {
    expect(ids(await service.listLogs('rec1', { from: '2026-12-11' }))).toEqual(['d']);
    expect(ids(await service.listLogs('rec1', { to: '2026-12-09' }))).toEqual(['a']);
  });

  it('trả về rỗng khi không khớp', async () => {
    const res = await service.listLogs('rec1', { date: '2020-01-01' });
    expect(res).toEqual({ items: [], total: 0 });
  });
});

// ---------------------------------------------------------------- listLogsForOwner

describe('listLogsForOwner', () => {
  const rec1 = {
    _id: 'rec1',
    dailyLogs: [
      { _id: 'l1', date: '2026-12-01', createdAt: '2026-12-01T08:00:00Z' },
      { _id: 'l2', date: '2026-12-03', createdAt: '2026-12-03T08:00:00Z' },
    ],
  };
  const rec2 = {
    _id: 'rec2',
    dailyLogs: [
      { _id: 'l3', date: '2026-12-02', createdAt: '2026-12-02T08:00:00Z' },
      { _id: 'l4', date: '2026-12-04', createdAt: '2026-12-04T08:00:00Z' },
    ],
  };

  beforeEach(() => {
    Pet.findOne.mockReturnValue(query({ _id: 'pet1' }));
    InpatientRecord.find.mockReturnValue(query([rec1, rec2]));
  });

  it('404 khi thú cưng không thuộc chủ (hoặc không Active)', async () => {
    Pet.findOne.mockReturnValue(query(null));
    await expectServiceError(
      service.listLogsForOwner('owner1', 'pet1', { page: 1, limit: 10 }),
      404,
      'Không tìm thấy thú cưng'
    );
    expect(Pet.findOne).toHaveBeenCalledWith({ _id: 'pet1', ownerId: 'owner1', status: 'Active' });
    expect(InpatientRecord.find).not.toHaveBeenCalled();
  });

  it('gộp nhật ký mọi đợt nội trú, mới nhất trước, gắn inpatientRecordId', async () => {
    const res = await service.listLogsForOwner('owner1', 'pet1', { page: 1, limit: 10 });

    expect(InpatientRecord.find).toHaveBeenCalledWith({ petId: 'pet1' });
    expect(res.items.map((l) => l._id)).toEqual(['l4', 'l2', 'l3', 'l1']);
    expect(res.items.find((l) => l._id === 'l3').inpatientRecordId).toBe('rec2');
    expect(res.items.find((l) => l._id === 'l1').inpatientRecordId).toBe('rec1');
    expect(res.total).toBe(4);
  });

  it('chỉ populate tên bác sĩ cho chủ thú cưng', async () => {
    const q = query([rec1]);
    InpatientRecord.find.mockReturnValue(q);

    await service.listLogsForOwner('owner1', 'pet1', { page: 1, limit: 10 });

    expect(q.populate).toHaveBeenCalledWith({ path: 'dailyLogs.recordedById', select: 'fullName' });
  });

  it('lọc theo recordId', async () => {
    InpatientRecord.find.mockReturnValue(query([rec2]));

    const res = await service.listLogsForOwner('owner1', 'pet1', { recordId: 'rec2', page: 1, limit: 10 });

    expect(InpatientRecord.find).toHaveBeenCalledWith({ petId: 'pet1', _id: 'rec2' });
    expect(res.items.map((l) => l._id)).toEqual(['l4', 'l3']);
    expect(res.items.every((l) => Array.isArray(l.imageUrls) && l.imageUrls.length === 0)).toBe(true);
  });

  it('404 khi recordId không thuộc thú cưng', async () => {
    InpatientRecord.find.mockReturnValue(query([]));
    await expectServiceError(
      service.listLogsForOwner('owner1', 'pet1', { recordId: 'foreign', page: 1, limit: 10 }),
      404,
      'Không tìm thấy hồ sơ nội trú'
    );
  });

  it('trả về danh sách rỗng khi thú cưng chưa từng nội trú', async () => {
    InpatientRecord.find.mockReturnValue(query([]));
    const res = await service.listLogsForOwner('owner1', 'pet1', { page: 1, limit: 10 });
    expect(res).toEqual({ items: [], total: 0, page: 1, limit: 10, totalPages: 0 });
  });

  it('áp dụng bộ lọc ngày trước khi phân trang', async () => {
    const res = await service.listLogsForOwner('owner1', 'pet1', {
      from: '2026-12-02',
      to: '2026-12-03',
      page: 1,
      limit: 10,
    });
    expect(res.items.map((l) => l._id)).toEqual(['l2', 'l3']);
    expect(res.total).toBe(2);
  });

  it('phân trang đúng', async () => {
    const page1 = await service.listLogsForOwner('owner1', 'pet1', { page: 1, limit: 3 });
    const page2 = await service.listLogsForOwner('owner1', 'pet1', { page: 2, limit: 3 });

    expect(page1.items.map((l) => l._id)).toEqual(['l4', 'l2', 'l3']);
    expect(page2.items.map((l) => l._id)).toEqual(['l1']);
    expect(page1.total).toBe(4);
    expect(page1.totalPages).toBe(2);
  });
});

// ---------------------------------------------------------------- discharge

describe('discharge (xuất viện)', () => {
  it('chuyển Admitted → Discharged nguyên tử và ghi dischargedAt', async () => {
    const q = query(populatedRecord({ status: 'Discharged' }));
    InpatientRecord.findOneAndUpdate.mockReturnValue(q);
    User.findById.mockReturnValue(query(owner()));

    const result = await service.discharge('rec1');

    expect(InpatientRecord.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'rec1', status: 'Admitted' },
      { status: 'Discharged', dischargedAt: expect.any(Date) },
      { new: true }
    );
    expect(q.populate.mock.calls[0][0]).toHaveLength(5);
    expect(result.status).toBe('Discharged');
  });

  it('không đụng tới Cage / CageAssignment', async () => {
    InpatientRecord.findOneAndUpdate.mockReturnValue(query(populatedRecord()));
    User.findById.mockReturnValue(query(owner()));

    await service.discharge('rec1');

    expect(Cage.updateOne).not.toHaveBeenCalled();
    expect(Cage.findOneAndUpdate).not.toHaveBeenCalled();
    expect(CageAssignment.updateOne).not.toHaveBeenCalled();
    expect(CageAssignment.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('404 khi hồ sơ không tồn tại', async () => {
    InpatientRecord.findOneAndUpdate.mockReturnValue(query(null));
    InpatientRecord.exists.mockResolvedValue(null);
    await expectServiceError(service.discharge('nope'), 404, 'Không tìm thấy hồ sơ nội trú');
  });

  it('409 khi hồ sơ đã xuất viện', async () => {
    InpatientRecord.findOneAndUpdate.mockReturnValue(query(null));
    InpatientRecord.exists.mockResolvedValue({ _id: 'rec1' });
    await expectServiceError(service.discharge('rec1'), 409, 'Hồ sơ nội trú đã xuất viện');
    expect(InpatientRecord.exists).toHaveBeenCalledWith({ _id: 'rec1' });
  });

  describe('email thông báo xuất viện', () => {
    beforeEach(() => {
      InpatientRecord.findOneAndUpdate.mockReturnValue(query(populatedRecord({ status: 'Discharged' })));
      User.findById.mockReturnValue(query(owner()));
    });

    it('gửi email tới chủ có email đã xác thực', async () => {
      enableEmail();

      await service.discharge('rec1');
      await flush();

      expect(sendMail).toHaveBeenCalledTimes(1);
      const mail = sendMail.mock.calls[0][0];
      expect(mail.to).toBe('owner@example.com');
      expect(mail.subject).toBe('[VCMOS] Thông báo xuất viện của Mimi');
      expect(mail.text).toContain('vui lòng đến phòng khám để đón bé');
      expect(mail.html).toContain('A1');
    });

    it('không gửi khi email chưa xác thực', async () => {
      enableEmail();
      User.findById.mockReturnValue(query(owner({ isEmailVerified: false })));

      await service.discharge('rec1');
      await flush();

      expect(sendMail).not.toHaveBeenCalled();
    });

    it('không gửi khi NODE_ENV=test', async () => {
      await service.discharge('rec1');
      await flush();

      expect(sendMail).not.toHaveBeenCalled();
    });

    it('lỗi gửi mail không làm hỏng việc xuất viện (chỉ log lỗi)', async () => {
      enableEmail();
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      sendMail.mockRejectedValue(new Error('smtp down'));

      await expect(service.discharge('rec1')).resolves.toMatchObject({ status: 'Discharged' });
      await flush();

      expect(errorSpy).toHaveBeenCalledWith('Không gửi được email thông báo xuất viện:', 'smtp down');
    });
  });
});

// ---------------------------------------------------------------- ServiceError

describe('ServiceError', () => {
  it('mang status và message', () => {
    const err = new ServiceError(418, 'teapot');
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(418);
    expect(err.message).toBe('teapot');
  });
});