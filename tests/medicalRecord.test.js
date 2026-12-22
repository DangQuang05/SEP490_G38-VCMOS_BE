// Test luồng Bác sĩ khám lâm sàng, ghi bệnh án chuẩn SOAP, kê đơn thuốc & hoàn tất ca khám (SCR-18, UC-32, UC-36, UC-37)
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_secret';

const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const app = require('../server');

const User = require('../src/models/User');
const Pet = require('../src/models/Pet');
const Service = require('../src/models/Service');
const Product = require('../src/models/Product');
const Cage = require('../src/models/Cage');
const CageAssignment = require('../src/models/CageAssignment');
const AppointmentOrder = require('../src/models/AppointmentOrder');
const AppointmentService = require('../src/models/AppointmentService');
const MedicalRecord = require('../src/models/MedicalRecord');
const SubtaskRequest = require('../src/models/SubtaskRequest');
const InpatientRecord = require('../src/models/InpatientRecord');
const Room = require('../src/models/Room');
const cloudinary = require('../src/config/cloudinary');

const TEST_URI = process.env.MONGO_URI_TEST || 'mongodb://127.0.0.1:27017/vcmos_test';

let vetToken;
let otherVetToken;
let ownerToken;
let otherOwnerToken;
let receptionistToken;

let vetUser;
let otherVetUser;
let ownerUser;
let otherOwnerUser;
let petDoc;
let examService;
let vaccineService;
let activeMedicine;
let inactiveMedicine;
let waitingCage;
let finishCage;

const signToken = (user) =>
  jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1d' });

beforeAll(async () => {
  await mongoose.connect(TEST_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all([
    User.syncIndexes(),
    Pet.syncIndexes(),
    Service.syncIndexes(),
    Product.syncIndexes(),
    Cage.syncIndexes(),
    CageAssignment.syncIndexes(),
    AppointmentOrder.syncIndexes(),
    AppointmentService.syncIndexes(),
    MedicalRecord.syncIndexes(),
    SubtaskRequest.syncIndexes(),
  ]);

  const passwordHash = await bcrypt.hash('password123', 10);

  [vetUser, otherVetUser, ownerUser, otherOwnerUser] = await User.create([
    {
      code: 'USR-VET101',
      fullName: 'BS. Trần Quốc Bảo',
      phone: '0911000001',
      passwordHash,
      role: 'Veterinarian',
      status: 'Active',
    },
    {
      code: 'USR-VET102',
      fullName: 'BS. Lê Thu Hà',
      phone: '0911000002',
      passwordHash,
      role: 'Veterinarian',
      status: 'Active',
    },
    {
      code: 'USR-OWN101',
      fullName: 'Chủ Nuôi Mochi',
      phone: '0911000003',
      passwordHash,
      role: 'PetOwner',
      status: 'Active',
    },
    {
      code: 'USR-OWN102',
      fullName: 'Chủ Nuôi Khác',
      phone: '0911000004',
      passwordHash,
      role: 'PetOwner',
      status: 'Active',
    },
  ]);

  const receptionist = await User.create({
    code: 'USR-REC101',
    fullName: 'Lễ Tân Minh Anh',
    phone: '0911000005',
    passwordHash,
    role: 'Receptionist',
    status: 'Active',
  });

  vetToken = signToken(vetUser);
  otherVetToken = signToken(otherVetUser);
  ownerToken = signToken(ownerUser);
  otherOwnerToken = signToken(otherOwnerUser);
  receptionistToken = signToken(receptionist);

  petDoc = await Pet.create({
    code: 'PET-100001',
    ownerId: ownerUser._id,
    name: 'Mochi',
    species: 'Dog',
    breed: 'Corgi',
    gender: 'Male',
    weight: 8.5,
    status: 'Active',
  });

  [examService, vaccineService] = await Service.create([
    {
      code: 'SRV-EX101',
      name: 'Khám nội khoa tổng quát',
      category: 'Examination',
      basePrice: 200000,
      durationMinutes: 30,
      status: 'Active',
    },
    {
      code: 'SRV-EX102',
      name: 'Tiêm phòng dại',
      category: 'Examination',
      basePrice: 150000,
      durationMinutes: 20,
      status: 'Active',
    },
  ]);

  [activeMedicine, inactiveMedicine] = await Product.create([
    {
      code: 'PRD-MED101',
      name: 'Amoxicillin 250mg',
      category: 'Medicine',
      unit: 'Viên',
      unitPrice: 12000,
      status: 'Active',
    },
    {
      code: 'PRD-MED102',
      name: 'Thuốc Nhỏ Tai Hết Hàng',
      category: 'Medicine',
      unit: 'Lọ',
      unitPrice: 85000,
      status: 'Inactive',
    },
  ]);

  [waitingCage, finishCage] = await Cage.create([
    {
      label: 'W-01',
      size: 'M',
      zone: 'Holding',
      gridRow: 1,
      gridCol: 1,
      status: 'Available',
    },
    {
      label: 'W-02',
      size: 'M',
      zone: 'Holding',
      gridRow: 1,
      gridCol: 2,
      status: 'Available',
    },
  ]);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
});

describe('MedicalRecord Workflow (/api/medical-records)', () => {
  let orderDoc;
  let firstServiceDoc;
  let secondServiceDoc;

  beforeAll(async () => {
    orderDoc = await AppointmentOrder.create({
      code: 'APO-MED001',
      ownerId: ownerUser._id,
      petId: petDoc._id,
      date: '2026-11-10',
      note: 'Bỏ ăn 2 ngày, nôn khan buổi sáng',
      derivedStatus: 'CheckedIn',
      checkedInAt: new Date(),
    });

    [firstServiceDoc, secondServiceDoc] = await AppointmentService.create([
      {
        orderId: orderDoc._id,
        serviceId: examService._id,
        assignedStaffId: vetUser._id,
        sequenceNo: 1,
        priceSnapshot: 200000,
        status: 'Waiting',
        enqueueAt: new Date(),
      },
      {
        orderId: orderDoc._id,
        serviceId: vaccineService._id,
        assignedStaffId: vetUser._id,
        sequenceNo: 2,
        priceSnapshot: 150000,
        status: 'Waiting',
        enqueueAt: new Date(),
      },
    ]);

    // Xếp thú cưng vào chuồng chờ W-01 lúc vừa check-in
    await Cage.findByIdAndUpdate(waitingCage._id, { $set: { status: 'Occupied' } });
    await CageAssignment.create({
      cageId: waitingCage._id,
      orderId: orderDoc._id,
      assignedById: vetUser._id,
      assignedAt: new Date(),
      releasedAt: null,
    });
  });

  describe('1. POST /api/medical-records/service/:appointmentServiceId/start', () => {
    it('chặn bác sĩ khác không được phân công ca khám (403)', async () => {
      const res = await request(app)
        .post(`/api/medical-records/service/${firstServiceDoc._id}/start`)
        .set('Authorization', `Bearer ${otherVetToken}`);

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/không phải là bác sĩ được phân công/i);
    });

    it('chặn bắt đầu dịch vụ số 2 khi dịch vụ số 1 chưa hoàn thành theo BR-12 (409)', async () => {
      const res = await request(app)
        .post(`/api/medical-records/service/${secondServiceDoc._id}/start`)
        .set('Authorization', `Bearer ${vetToken}`);

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/Dịch vụ đứng trước/i);
    });

    it('bắt đầu ca khám số 1 thành công: chuyển sang InProgress, tự động nhả chuồng chờ (BR-10), tạo bản nháp và copy nguyên văn ghi chú tiếp nhận vào chữ S', async () => {
      const res = await request(app)
        .post(`/api/medical-records/service/${firstServiceDoc._id}/start`)
        .set('Authorization', `Bearer ${vetToken}`);

      expect(res.status).toBe(200);
      expect(res.body.appointmentService.status).toBe('InProgress');
      expect(res.body.medicalRecord.status).toBe('Draft');
      expect(res.body.medicalRecord.subjectiveNote).toBe('Bỏ ăn 2 ngày, nôn khan buổi sáng');
      expect(res.body.releasedCageAssignment).toBeTruthy();
      expect(res.body.releasedCageAssignment.releasedAt).toBeTruthy();

      const cageAfter = await Cage.findById(waitingCage._id).lean();
      expect(cageAfter.status).toBe('Available');

      const orderAfter = await AppointmentOrder.findById(orderDoc._id).lean();
      expect(orderAfter.derivedStatus).toBe('InProgress');
    });
  });

  describe('2. PUT /api/medical-records/service/:appointmentServiceId (Lưu nháp SOAP & Kê đơn)', () => {
    it('chặn kê thuốc đang hết hàng / Inactive theo BR-16 (400)', async () => {
      const res = await request(app)
        .put(`/api/medical-records/service/${firstServiceDoc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          subjectiveNote: 'Bỏ ăn 2 ngày, mệt mỏi',
          prescriptions: [
            {
              productId: String(inactiveMedicine._id),
              dosage: '2 giọt',
              frequency: '2 lần/ngày',
              durationDays: 5,
            },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/hết hàng \(Inactive\)/i);
    });

    it('lưu nháp bệnh án SOAP (khóa chữ S không cho sửa đè), chụp snapshot đơn thuốc (UC-36) và tự động cập nhật cân nặng thú cưng (T-33)', async () => {
      const res = await request(app)
        .put(`/api/medical-records/service/${firstServiceDoc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          subjectiveNote: 'Bác sĩ cố tình sửa đè lời khai chữ S',
          objectiveNote: 'Nhiệt độ 39.2 độ C, niêm mạc hồng nhạt',
          assessment: 'Viêm dạ dày ruột cấp nhẹ',
          weight: 9.2,
          prescriptions: [
            {
              productId: String(activeMedicine._id),
              dosage: '1 viên',
              frequency: '2 lần/ngày sau ăn',
              instructions: 'Nghiền nhỏ trộn thức ăn mềm',
              durationDays: 5,
            },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('Draft');
      // Chữ S được khóa read-only theo ghi chú tiếp nhận ban đầu, không bị ghi đè bởi payload PUT
      expect(res.body.subjectiveNote).toBe('Bỏ ăn 2 ngày, nôn khan buổi sáng');
      expect(res.body.prescriptions).toHaveLength(1);
      expect(res.body.prescriptions[0].productNameSnapshot).toBe('Amoxicillin 250mg');
      expect(res.body.prescriptions[0].unitSnapshot).toBe('Viên');

      const updatedPet = await Pet.findById(petDoc._id).lean();
      expect(updatedPet.weight).toBe(9.2);
    });
  });

  describe('3. POST /api/medical-records/service/:appointmentServiceId/complete (Hoàn tất bệnh án)', () => {
    it('chặn hoàn tất nếu thiếu trường O - A - P theo BR-13 (400)', async () => {
      // Bản nháp mới có S, O, A nhưng chưa có Plan (P)
      const res = await request(app)
        .post(`/api/medical-records/service/${firstServiceDoc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.errors.plan).toBeDefined();
    });

    it('chặn hoàn tất ca khám khi vẫn còn SubtaskRequest cận lâm sàng chưa hoàn thành theo MSG26 (409)', async () => {
      const Room = require('../src/models/Room');
      const labRoom = await Room.create({
        code: 'RM-MED001',
        name: 'Paraclinical Room MED',
        allowedRole: 'Veterinarian',
        status: 'Active',
      });

      const subtask = await SubtaskRequest.create({
        code: 'SUB-MED001',
        roomId: labRoom._id,
        appointmentServiceId: firstServiceDoc._id,
        requestedById: vetUser._id,
        assignedStaffId: otherVetUser._id,
        taskType: 'Xét nghiệm máu tổng quát',
        instructions: 'Lấy mẫu máu tĩnh mạch chân trước',
        status: 'Pending',
      });

      const res = await request(app)
        .post(`/api/medical-records/service/${firstServiceDoc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          plan: 'Uống kháng sinh 5 ngày, tái khám sau 1 tuần',
        });

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/cận lâm sàng \(Sub-task\) chưa hoàn thành/i);

      // Giả lập Sub-task đã hoàn thành để đi tiếp
      await SubtaskRequest.findByIdAndUpdate(subtask._id, {
        $set: { status: 'Completed', completedAt: new Date() },
      });
    });

    it('hoàn tất ca khám số 1 thành công: giữ bệnh án ở trạng thái Draft theo BR-14 (chờ thu tiền mới Finalized), chuyển dịch vụ sang Done', async () => {
      const res = await request(app)
        .post(`/api/medical-records/service/${firstServiceDoc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          plan: 'Uống kháng sinh 5 ngày, ăn cháo thịt băm, tái khám sau 1 tuần',
          notes: 'Theo dõi phân và triệu chứng nôn',
        });

      expect(res.status).toBe(200);
      // BR-14: Bệnh án vẫn ở Draft cho đến khi hóa đơn được thanh toán (Invoice Paid)
      expect(res.body.medicalRecord.status).toBe('Draft');
      expect(res.body.medicalRecord.subjectiveNote).toBe('Bỏ ăn 2 ngày, nôn khan buổi sáng');
      expect(res.body.appointmentService.status).toBe('Done');
      // Còn dịch vụ số 2 chưa làm nên đơn hẹn vẫn ở InProgress
      expect(res.body.appointmentOrder.derivedStatus).toBe('InProgress');
    });

    it('chặn chỉnh sửa bệnh án sau khi đã khóa Finalized (khi hóa đơn đã thanh toán) theo BR-14 (409)', async () => {
      // Giả lập hóa đơn đã thanh toán (Paid) -> Bệnh án được khóa Finalized
      await MedicalRecord.findOneAndUpdate(
        { appointmentServiceId: firstServiceDoc._id },
        { $set: { status: 'Finalized' } }
      );

      const res = await request(app)
        .put(`/api/medical-records/service/${firstServiceDoc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          assessment: 'Sửa lại chẩn đoán sau khi đã khóa',
        });

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/đã được khóa \(Finalized\)/i);
    });

    it('cho phép Bác sĩ (Veterinarian) gọi GET /api/cages để lấy danh sách chuồng trống chọn waitingCageId (BR-10, UC-27) và chặn PetOwner (403)', async () => {
      const vetListRes = await request(app)
        .get('/api/cages?status=Available')
        .set('Authorization', `Bearer ${vetToken}`);
      expect(vetListRes.status).toBe(200);
      expect(vetListRes.body.success).toBe(true);
      expect(Array.isArray(vetListRes.body.data.items)).toBe(true);

      const vetDetailRes = await request(app)
        .get(`/api/cages/${finishCage._id}`)
        .set('Authorization', `Bearer ${vetToken}`);
      expect(vetDetailRes.status).toBe(200);

      const ownerListRes = await request(app)
        .get('/api/cages?status=Available')
        .set('Authorization', `Bearer ${ownerToken}`);
      expect(ownerListRes.status).toBe(403);
    });

    it('bắt đầu và hoàn tất nốt dịch vụ số 2 -> kiểm tra tải trọng chuồng (BR-11), tự động chuyển đơn hẹn sang WaitOwner (BR-09) và gán chuồng chờ đón (BR-10)', async () => {
      const startRes = await request(app)
        .post(`/api/medical-records/service/${secondServiceDoc._id}/start`)
        .set('Authorization', `Bearer ${vetToken}`);
      expect(startRes.status).toBe(200);

      // Tạo 1 chuồng cỡ S (<= 5kg) để kiểm tra chặn BR-11 vì Mochi đang nặng 9.2kg
      const smallCage = await Cage.create({
        label: 'W-SMALL',
        size: 'S',
        zone: 'Holding',
        gridRow: 2,
        gridCol: 1,
        status: 'Available',
      });

      const overWeightRes = await request(app)
        .post(`/api/medical-records/service/${secondServiceDoc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          subjectiveNote: 'Khách yêu cầu tiêm phòng dại định kỳ',
          objectiveNote: 'Thể trạng đủ điều kiện tiêm',
          assessment: 'Đủ điều kiện tiêm chủng',
          plan: 'Tiêm 1 mũi vaccine Rabies dưới da, theo dõi 30 phút tại chuồng chờ',
          waitingCageId: String(smallCage._id),
        });
      expect(overWeightRes.status).toBe(400);
      expect(overWeightRes.body.message).toMatch(/Chuồng cỡ S/i);

      const completeRes = await request(app)
        .post(`/api/medical-records/service/${secondServiceDoc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          subjectiveNote: 'Khách yêu cầu tiêm phòng dại định kỳ',
          objectiveNote: 'Thể trạng đủ điều kiện tiêm',
          assessment: 'Đủ điều kiện tiêm chủng',
          plan: 'Tiêm 1 mũi vaccine Rabies dưới da, theo dõi 30 phút tại chuồng chờ',
          waitingCageId: String(finishCage._id),
        });

      expect(completeRes.status).toBe(200);
      expect(completeRes.body.appointmentService.status).toBe('Done');
      expect(completeRes.body.appointmentOrder.derivedStatus).toBe('WaitOwner');
      expect(completeRes.body.waitingCageAssignment).toBeTruthy();

      const finishCageAfter = await Cage.findById(finishCage._id).lean();
      expect(finishCageAfter.status).toBe('Occupied');
    });
  });

  describe('4. Xem chi tiết bệnh án & Tiền sử bệnh lý thú cưng (UC-32, BR-23)', () => {
    it('cho phép đúng chủ nuôi xem chi tiết bệnh án của thú cưng mình', async () => {
      const res = await request(app)
        .get(`/api/medical-records/service/${firstServiceDoc._id}`)
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
      expect(res.body.assessment).toBe('Viêm dạ dày ruột cấp nhẹ');
    });

    it('chặn chủ nuôi khác xem trộm bệnh án thú cưng không phải của mình theo BR-23 (403)', async () => {
      const res = await request(app)
        .get(`/api/medical-records/service/${firstServiceDoc._id}`)
        .set('Authorization', `Bearer ${otherOwnerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/không có quyền truy cập/i);
    });

    it('cho phép bác sĩ và đúng chủ nuôi xem danh sách tiền sử bệnh lý của thú cưng (GET /api/medical-records/pet/:petId)', async () => {
      const vetRes = await request(app)
        .get(`/api/medical-records/pet/${petDoc._id}`)
        .set('Authorization', `Bearer ${vetToken}`);

      expect(vetRes.status).toBe(200);
      expect(vetRes.body.pet.name).toBe('Mochi');
      expect(vetRes.body.records).toHaveLength(2);

      const otherOwnerRes = await request(app)
        .get(`/api/medical-records/pet/${petDoc._id}`)
        .set('Authorization', `Bearer ${otherOwnerToken}`);
      expect(otherOwnerRes.status).toBe(403);
    });
  });

  describe('5. Ràng buộc đi tắt qua Lưu nháp / Hoàn tất bệnh án (BR-10, BR-12)', () => {
    it('chặn lưu nháp bệnh án khi dịch vụ còn Booked (khách chưa Check-in) và chặn đi tắt nhảy bước BR-12, đồng thời tự nhả chuồng chờ BR-10 khi hợp lệ', async () => {
      const bookedOrder = await AppointmentOrder.create({
        code: 'APO-MED002',
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-11-12',
        derivedStatus: 'Booked',
      });

      const bookedService = await AppointmentService.create({
        orderId: bookedOrder._id,
        serviceId: examService._id,
        assignedStaffId: vetUser._id,
        sequenceNo: 1,
        priceSnapshot: 200000,
        status: 'Booked',
      });

      // 1. Chưa Check-in (Booked) không được lưu nháp bệnh án -> 409
      const draftBookedRes = await request(app)
        .put(`/api/medical-records/service/${bookedService._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({ subjectiveNote: 'Ghi trước khi khách đến' });
      expect(draftBookedRes.status).toBe(409);

      // 2. Đơn CheckedIn có 2 dịch vụ Waiting + đang giữ chuồng chờ
      const checkedOrder = await AppointmentOrder.create({
        code: 'APO-MED003',
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-11-13',
        derivedStatus: 'CheckedIn',
        checkedInAt: new Date(),
      });

      const [step1Svc, step2Svc] = await AppointmentService.create([
        {
          orderId: checkedOrder._id,
          serviceId: examService._id,
          assignedStaffId: vetUser._id,
          sequenceNo: 1,
          priceSnapshot: 200000,
          status: 'Waiting',
          enqueueAt: new Date(),
        },
        {
          orderId: checkedOrder._id,
          serviceId: vaccineService._id,
          assignedStaffId: vetUser._id,
          sequenceNo: 2,
          priceSnapshot: 150000,
          status: 'Waiting',
          enqueueAt: new Date(),
        },
      ]);

      await Cage.findByIdAndUpdate(waitingCage._id, { $set: { status: 'Occupied' } });
      await CageAssignment.create({
        cageId: waitingCage._id,
        orderId: checkedOrder._id,
        assignedById: vetUser._id,
        assignedAt: new Date(),
        releasedAt: null,
      });

      // 2a. Bỏ qua /start mà lưu nháp hoặc hoàn tất thẳng bước 2 khi bước 1 chưa xong -> 409 (BR-12)
      const skipDraftRes = await request(app)
        .put(`/api/medical-records/service/${step2Svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({ subjectiveNote: 'Nhảy bước 2' });
      expect(skipDraftRes.status).toBe(409);

      const skipCompleteRes = await request(app)
        .post(`/api/medical-records/service/${step2Svc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          subjectiveNote: 'S',
          objectiveNote: 'O',
          assessment: 'A',
          plan: 'P',
        });
      expect(skipCompleteRes.status).toBe(409);

      // 2b. Lưu nháp thẳng ở bước 1 từ Waiting -> thành công 200, chuyển InProgress và tự nhả chuồng chờ (BR-10)
      const validDirectDraftRes = await request(app)
        .put(`/api/medical-records/service/${step1Svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({ subjectiveNote: 'Khám bước 1 trực tiếp từ Waiting' });
      expect(validDirectDraftRes.status).toBe(200);

      const cageAfter = await Cage.findById(waitingCage._id).lean();
      const closedAssignment = await CageAssignment.findOne({ orderId: checkedOrder._id }).lean();
      expect(cageAfter.status).toBe('Available');
      expect(closedAssignment.releasedAt).toBeTruthy();
    });
  });

  describe('6. Đính kèm nhiều ảnh khám lâm sàng (SOAP Exam Photos) & dọn ảnh Cloudinary', () => {
    const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const validWebp = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'binary');

    const mockCloudinarySuccess = (prefix = 'exam') => {
      let counter = 0;
      const uploadSpy = jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation((options, cb) => {
        const idx = ++counter;
        return {
          end: () => {
            cb(null, {
              public_id: `${options.folder}/${prefix}_${idx}`,
              secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${options.folder}/${prefix}_${idx}.jpg`,
            });
          },
        };
      });
      const destroySpy = jest.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });
      return { uploadSpy, destroySpy };
    };

    const createConsultationService = async (code = 'APO-IMG001') => {
      const order = await AppointmentOrder.create({
        code,
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-11-15',
        derivedStatus: 'CheckedIn',
        note: 'Thú cưng bị nổi mẩn đỏ vùng da lưng',
        checkedInAt: new Date(),
      });
      const svc = await AppointmentService.create({
        orderId: order._id,
        serviceId: examService._id,
        assignedStaffId: vetUser._id,
        sequenceNo: 1,
        priceSnapshot: 200000,
        status: 'Waiting',
        enqueueAt: new Date(),
      });
      return { order, svc };
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('upload nhiều ảnh khám khi lưu nháp, nối thêm ảnh mới, giữ ảnh chọn lọc và tự xóa ảnh cũ bị gỡ khỏi Cloudinary', async () => {
      const { uploadSpy, destroySpy } = mockCloudinarySuccess('soap');
      const { svc } = await createConsultationService('APO-IMG001');

      await request(app)
        .post(`/api/medical-records/service/${svc._id}/start`)
        .set('Authorization', `Bearer ${vetToken}`)
        .expect(200);

      // 1. Upload 2 ảnh đầu tiên + đơn thuốc JSON string qua multipart/form-data
      const firstUploadRes = await request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .field('objectiveNote', 'Vùng da lưng có mảng ban đỏ rải rác')
        .field(
          'prescriptions',
          JSON.stringify([
            {
              productId: String(activeMedicine._id),
              dosage: '1 viên',
              frequency: '2 lần/ngày',
              durationDays: 5,
            },
          ])
        )
        .attach('images', validJpeg, { filename: 'skin1.jpg', contentType: 'image/jpeg' })
        .attach('images', validPng, { filename: 'skin2.png', contentType: 'image/png' });

      expect(firstUploadRes.status).toBe(200);
      expect(uploadSpy).toHaveBeenCalledTimes(2);
      expect(firstUploadRes.body.imageUrls).toHaveLength(2);
      expect(firstUploadRes.body.prescriptions).toHaveLength(1);
      const [url1, url2] = firstUploadRes.body.imageUrls;

      // 2. Upload thêm 1 ảnh mới mà KHÔNG truyền imageUrls -> giữ nguyên 2 ảnh cũ + nối thêm ảnh 3
      const appendRes = await request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .attach('images', validWebp, { filename: 'skin3.webp', contentType: 'image/webp' });

      expect(appendRes.status).toBe(200);
      expect(appendRes.body.imageUrls).toHaveLength(3);
      const url3 = appendRes.body.imageUrls[2];

      // 3. Chỉ giữ lại url1 & url3 (gỡ url2) -> tự gọi destroy đúng publicId của url2
      const pruneRes = await request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({ imageUrls: [url1, url3] });

      expect(pruneRes.status).toBe(200);
      expect(pruneRes.body.imageUrls).toEqual([url1, url3]);
      expect(destroySpy).toHaveBeenCalledTimes(1);
      expect(destroySpy).toHaveBeenCalledWith(`medical-records/${svc._id}/soap_2`, {
        resource_type: 'image',
      });

      // 4. Hoàn tất ca khám bằng JSON bình thường (không gửi imageUrls) -> bảo toàn đủ ảnh đã lưu
      const completeRes = await request(app)
        .post(`/api/medical-records/service/${svc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({
          objectiveNote: 'Đã chụp ảnh tổn thương da',
          assessment: 'Viêm da dị ứng',
          plan: 'Bôi thuốc và tái khám sau 7 ngày',
        });

      expect(completeRes.status).toBe(200);
      expect(completeRes.body.medicalRecord.imageUrls).toEqual([url1, url3]);

      // 5. Xem chi tiết & Xem tiền sử bệnh lý thú cưng đều thấy đủ imageUrls
      const [detailRes, historyRes] = await Promise.all([
        request(app)
          .get(`/api/medical-records/service/${svc._id}`)
          .set('Authorization', `Bearer ${ownerToken}`),
        request(app)
          .get(`/api/medical-records/pet/${petDoc._id}`)
          .set('Authorization', `Bearer ${vetToken}`),
      ]);

      expect(detailRes.status).toBe(200);
      expect(detailRes.body.imageUrls).toEqual([url1, url3]);
      expect(historyRes.status).toBe(200);
      const matchedRecord = historyRes.body.records.find(
        (r) => String(r._id) === String(completeRes.body.medicalRecord._id)
      );
      expect(matchedRecord.imageUrls).toEqual([url1, url3]);
    });

    it('tải thêm ảnh trực tiếp ngay trong lúc complete ca khám & chặn chỉnh sửa ảnh khi bệnh án đã Finalized (409)', async () => {
      mockCloudinarySuccess('complete');
      const { svc } = await createConsultationService('APO-IMG002');

      await request(app)
        .post(`/api/medical-records/service/${svc._id}/start`)
        .set('Authorization', `Bearer ${vetToken}`)
        .expect(200);

      const completeRes = await request(app)
        .post(`/api/medical-records/service/${svc._id}/complete`)
        .set('Authorization', `Bearer ${vetToken}`)
        .field('objectiveNote', 'Nhiệt độ 38.7°C')
        .field('assessment', 'Nhiễm trùng tai ngoài')
        .field('plan', 'Nhỏ tai 2 lần/ngày trong 7 ngày')
        .attach('images', validJpeg, { filename: 'ear.jpg', contentType: 'image/jpeg' });

      expect(completeRes.status).toBe(200);
      expect(completeRes.body.medicalRecord.imageUrls).toHaveLength(1);

      // Giả lập hóa đơn đã thanh toán khóa bệnh án -> Finalized
      await MedicalRecord.findByIdAndUpdate(completeRes.body.medicalRecord._id, {
        $set: { status: 'Finalized' },
      });

      const lockedRes = await request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .attach('images', validPng, { filename: 'late.png', contentType: 'image/png' });

      expect(lockedRes.status).toBe(409);
    });

    it('chặn URL ngoài tự truyền, tệp giả mạo chữ ký ảnh, vượt quá 10 ảnh (400) và dọn ảnh nếu upload Cloudinary lỗi giữa chừng (502)', async () => {
      const { svc } = await createConsultationService('APO-IMG003');
      await request(app)
        .post(`/api/medical-records/service/${svc._id}/start`)
        .set('Authorization', `Bearer ${vetToken}`)
        .expect(200);

      // 1. Từ chối URL lạ không phải của bệnh án (400)
      const untrustedUrlRes = await request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .send({ imageUrls: ['https://evil.example.com/fake.jpg'] });
      expect(untrustedUrlRes.status).toBe(400);
      expect(untrustedUrlRes.body.errors.imageUrls).toBeDefined();

      // 2. Từ chối tệp giả mạo đuôi .jpg nhưng nội dung không phải Magic Bytes ảnh (400)
      const fakeFileRes = await request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .attach('images', Buffer.from('fake-executable-bytes'), {
          filename: 'fake.jpg',
          contentType: 'image/jpeg',
        });
      expect(fakeFileRes.status).toBe(400);
      expect(fakeFileRes.body.errors.images).toBeDefined();

      // 3. Vượt quá 10 ảnh (cố đính kèm 11 ảnh) -> Multer chặn 400
      let reqTooMany = request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`);
      for (let i = 0; i < 11; i++) {
        reqTooMany = reqTooMany.attach('images', validJpeg, {
          filename: `img${i}.jpg`,
          contentType: 'image/jpeg',
        });
      }
      const tooManyRes = await reqTooMany;
      expect(tooManyRes.status).toBe(400);

      // 4. Upload 2 ảnh nhưng ảnh thứ 2 lỗi mạng Cloudinary -> xóa ngược ảnh 1 và trả 502
      let callCount = 0;
      jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation((options, cb) => {
        callCount += 1;
        const current = callCount;
        return {
          end: () => {
            if (current === 1) {
              cb(null, {
                public_id: `${options.folder}/partial_1`,
                secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${options.folder}/partial_1.jpg`,
              });
            } else {
              cb(new Error('Cloudinary network error'));
            }
          },
        };
      });
      const destroySpy = jest.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });

      const partialFailRes = await request(app)
        .put(`/api/medical-records/service/${svc._id}`)
        .set('Authorization', `Bearer ${vetToken}`)
        .attach('images', validJpeg, { filename: 'p1.jpg', contentType: 'image/jpeg' })
        .attach('images', validPng, { filename: 'p2.png', contentType: 'image/png' });

      expect(partialFailRes.status).toBe(502);
      expect(destroySpy).toHaveBeenCalledTimes(1);
      expect(destroySpy).toHaveBeenCalledWith(`medical-records/${svc._id}/partial_1`, {
        resource_type: 'image',
      });
    });
  });

  describe('Xuất phiếu khám PDF (GET /api/medical-records/service/:appointmentServiceId/pdf)', () => {
    let adminToken;
    let groomerToken;
    let fullServiceDoc;
    let minimalServiceDoc;
    let noRecordServiceDoc;

    beforeAll(async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      const [adminUser, groomerUser] = await User.create([
        {
          code: 'USR-ADM901',
          fullName: 'Quản Trị Viên PDF',
          phone: '0911000091',
          passwordHash,
          role: 'Admin',
          status: 'Active',
        },
        {
          code: 'USR-GRM901',
          fullName: 'Nhân Viên Groomer PDF',
          phone: '0911000092',
          passwordHash,
          role: 'Groomer',
          status: 'Active',
        },
      ]);
      adminToken = signToken(adminUser);
      groomerToken = signToken(groomerUser);

      // Cập nhật dob cho petDoc để test định dạng ngày sinh trên PDF
      await Pet.findByIdAndUpdate(petDoc._id, { $set: { dob: new Date('2024-03-15T00:00:00.000Z') } });

      const paraclinicalRoom = await Room.create({
        code: 'RM-PDF01',
        name: 'Phòng Xét Nghiệm PDF',
        allowedRole: 'Veterinarian',
        status: 'Active',
      });

      const bloodTestService = await Service.create({
        code: 'SRV-PDF01',
        name: 'Xét nghiệm công thức máu',
        category: 'Paraclinical',
        basePrice: 180000,
        durationMinutes: 20,
        status: 'Active',
      });

      const groomingService = await Service.create({
        code: 'SRV-PDF02',
        name: 'Tắm vệ sinh & sấy lông',
        category: 'Grooming',
        basePrice: 120000,
        durationMinutes: 45,
        status: 'Active',
      });

      const inpatientCage = await Cage.create({
        label: 'NT-PDF01',
        size: 'L',
        zone: 'InpatientWard',
        gridRow: 1,
        gridCol: 1,
        status: 'Available',
      });

      // Ca 1: Đầy đủ SOAP + ảnh lâm sàng + Cận lâm sàng Completed kèm ảnh + Đơn thuốc + Nội trú + GroomingNote
      const fullOrder = await AppointmentOrder.create({
        code: 'APO-PDF001',
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-12-20',
        note: 'Bé mệt mỏi, bỏ ăn từ hôm qua',
        derivedStatus: 'Done',
        checkedInAt: new Date(),
      });
      fullServiceDoc = await AppointmentService.create({
        orderId: fullOrder._id,
        serviceId: examService._id,
        assignedStaffId: vetUser._id,
        sequenceNo: 1,
        status: 'Done',
      });
      // Dịch vụ Grooming đi kèm trong cùng đơn khám (có groomingNote + ảnh trước/sau)
      await AppointmentService.create({
        orderId: fullOrder._id,
        serviceId: groomingService._id,
        assignedStaffId: groomerUser._id,
        sequenceNo: 2,
        status: 'Done',
        groomingNote: {
          beforeNote: 'Lông hơi rối vùng tai và đuôi',
          afterNote: 'Đã gỡ rối, tắm sạch và sấy khô hoàn toàn',
          beforePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/groom/before.webp',
          afterPhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/groom/after.png',
          recommendations: 'Chải lông 2 ngày/lần để tránh bết lông',
          createdAt: new Date('2026-12-20T04:15:00.000Z'),
        },
      });
      await MedicalRecord.create({
        appointmentServiceId: fullServiceDoc._id,
        petId: petDoc._id,
        subjectiveNote: 'Bé mệt mỏi, bỏ ăn từ hôm qua',
        objectiveNote: 'Thân nhiệt 39.1°C, niêm mạc hồng, bụng mềm',
        assessment: 'Viêm đường tiêu hóa mức độ nhẹ',
        plan: 'Uống kháng sinh 5 ngày và theo dõi ăn uống',
        notes: 'Tái khám sau 5 ngày nếu chưa cải thiện',
        imageUrls: [
          'https://res.cloudinary.com/demo/image/upload/v1/medical-records/exam1.png',
          'https://res.cloudinary.com/demo/image/upload/v1/medical-records/exam2.webp',
        ],
        prescriptions: [
          {
            productId: activeMedicine._id,
            productNameSnapshot: activeMedicine.name,
            unitSnapshot: activeMedicine.unit,
            dosage: '1 viên',
            frequency: '2 lần/ngày',
            durationDays: 5,
            instructions: 'Uống sau ăn 30 phút',
          },
        ],
        status: 'Finalized',
      });
      await SubtaskRequest.create([
        {
          code: 'SUB-PDF001',
          appointmentServiceId: fullServiceDoc._id,
          serviceId: bloodTestService._id,
          roomId: paraclinicalRoom._id,
          requestedById: vetUser._id,
          assignedStaffId: otherVetUser._id,
          taskType: 'Xét nghiệm máu',
          instructions: 'Kiểm tra bạch cầu',
          resultText: 'Bạch cầu tăng nhẹ 18.5 K/uL, hồng cầu bình thường',
          resultImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/subtasks/blood.png',
          status: 'Completed',
          completedAt: new Date('2026-12-20T03:30:00.000Z'),
        },
        {
          code: 'SUB-PDF002',
          appointmentServiceId: fullServiceDoc._id,
          roomId: paraclinicalRoom._id,
          requestedById: vetUser._id,
          taskType: 'Siêu âm ổ bụng chưa xong',
          status: 'Pending',
        },
      ]);
      await InpatientRecord.create({
        petId: petDoc._id,
        orderId: fullOrder._id,
        attendingVetId: vetUser._id,
        cageId: inpatientCage._id,
        initialDiagnosis: 'Viêm dạ dày ruột cần truyền dịch theo dõi',
        treatmentPlan: 'Truyền Ringer Lactate và theo dõi thân nhiệt mỗi 6 giờ',
        admittedAt: new Date('2026-12-20T04:30:00.000Z'),
        dischargedAt: new Date('2026-12-21T03:00:00.000Z'),
        status: 'Discharged',
        dailyLogs: [
          {
            date: '2026-12-20',
            recordedById: vetUser._id,
            observations: 'Bé tỉnh táo hơn sau truyền dịch, hết nôn',
            notes: 'Tiếp tục theo dõi qua đêm',
            imageUrls: [
              'https://res.cloudinary.com/demo/image/upload/v1/inpatient-logs/day1.webp',
            ],
          },
          {
            date: '2026-12-21',
            recordedById: vetUser._id,
            observations: 'Ăn hết khẩu phần cháo loãng, thân nhiệt 38.5°C',
            notes: 'Đủ điều kiện xuất viện',
            imageUrls: [],
          },
        ],
      });

      // Ca 2: Tối thiểu — không có cận lâm sàng Completed và không có đơn thuốc
      const minOrder = await AppointmentOrder.create({
        code: 'APO-PDF002',
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-12-21',
        note: 'Khám kiểm tra định kỳ',
        derivedStatus: 'WaitOwner',
        checkedInAt: new Date(),
      });
      minimalServiceDoc = await AppointmentService.create({
        orderId: minOrder._id,
        serviceId: examService._id,
        assignedStaffId: vetUser._id,
        sequenceNo: 1,
        status: 'Done',
      });
      await MedicalRecord.create({
        appointmentServiceId: minimalServiceDoc._id,
        petId: petDoc._id,
        subjectiveNote: 'Khám kiểm tra định kỳ',
        objectiveNote: 'Thể trạng tốt, thân nhiệt 38.5°C',
        assessment: 'Sức khỏe bình thường',
        plan: 'Duy trì chế độ dinh dưỡng hiện tại',
        notes: '',
        prescriptions: [],
        status: 'Draft',
      });

      // Ca 3: Dịch vụ chưa có MedicalRecord -> trả 404
      noRecordServiceDoc = await AppointmentService.create({
        orderId: minOrder._id,
        serviceId: vaccineService._id,
        assignedStaffId: vetUser._id,
        sequenceNo: 2,
        status: 'Waiting',
      });
    });

    it('trả 401 khi chưa đăng nhập và 400 khi appointmentServiceId không hợp lệ', async () => {
      const noAuthRes = await request(app).get(
        `/api/medical-records/service/${fullServiceDoc._id}/pdf`
      );
      expect(noAuthRes.status).toBe(401);

      const invalidIdRes = await request(app)
        .get('/api/medical-records/service/invalid-id/pdf')
        .set('Authorization', `Bearer ${vetToken}`);
      expect(invalidIdRes.status).toBe(400);
      expect(invalidIdRes.body.errors).toBeDefined();
    });

    it('trả 404 khi dịch vụ khám chưa có hồ sơ bệnh án', async () => {
      const res = await request(app)
        .get(`/api/medical-records/service/${noRecordServiceDoc._id}/pdf`)
        .set('Authorization', `Bearer ${vetToken}`);
      expect(res.status).toBe(404);
    });

    it('chặn Groomer (403) và chặn IDOR khi PetOwner khác cố tải PDF bệnh án của thú cưng không thuộc sở hữu (403)', async () => {
      const groomerRes = await request(app)
        .get(`/api/medical-records/service/${fullServiceDoc._id}/pdf`)
        .set('Authorization', `Bearer ${groomerToken}`);
      expect(groomerRes.status).toBe(403);

      const idorRes = await request(app)
        .get(`/api/medical-records/service/${fullServiceDoc._id}/pdf`)
        .set('Authorization', `Bearer ${otherOwnerToken}`);
      expect(idorRes.status).toBe(403);
    });

    it('cho phép Veterinarian, Receptionist, Admin và đúng PetOwner tải file PDF hợp lệ (đầy đủ SOAP, ảnh, cận lâm sàng, đơn thuốc, nội trú, groomingNote)', async () => {
      // PNG 1x1 hợp lệ để kiểm tra pdfmake nhúng trực tiếp hình ảnh từ Cloudinary (gồm cả chuyển WebP -> f_jpg)
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
        'base64'
      );
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        arrayBuffer: async () => tinyPng.buffer.slice(tinyPng.byteOffset, tinyPng.byteOffset + tinyPng.byteLength),
      });

      try {
        const allowedTokens = [vetToken, receptionistToken, adminToken, ownerToken];

        for (const token of allowedTokens) {
          const res = await request(app)
            .get(`/api/medical-records/service/${fullServiceDoc._id}/pdf`)
            .set('Authorization', `Bearer ${token}`);

          expect(res.status).toBe(200);
          expect(res.headers['content-type']).toContain('application/pdf');
          expect(res.headers['content-disposition']).toContain('phieu-kham-APO-PDF001.pdf');
          const buf = Buffer.from(res.body);
          expect(buf.toString('utf8', 0, 4)).toBe('%PDF');
          expect(buf.length).toBeGreaterThan(1500);
        }

        // Xác nhận URL Cloudinary đã được tự động thêm f_jpg,q_auto,w_900 khi tải ảnh nhúng PDF (kể cả ảnh nhật ký nội trú)
        const fetchedUrls = fetchSpy.mock.calls.map(([url]) => url);
        expect(fetchedUrls.some((u) => u.includes('/image/upload/f_jpg,q_auto,w_900/'))).toBe(true);
        expect(fetchedUrls.some((u) => u.includes('inpatient-logs/day1.webp'))).toBe(true);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('vẫn xuất PDF 200 hợp lệ (fallback sang link) khi ảnh từ Cloudinary bị lỗi mạng', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Network timeout'));
      try {
        const res = await request(app)
          .get(`/api/medical-records/service/${fullServiceDoc._id}/pdf`)
          .set('Authorization', `Bearer ${vetToken}`);

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('application/pdf');
        expect(Buffer.from(res.body).toString('utf8', 0, 4)).toBe('%PDF');
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('xuất PDF bình thường khi bệnh án không có cận lâm sàng Completed, đơn thuốc, nội trú hay groomingNote', async () => {
      const res = await request(app)
        .get(`/api/medical-records/service/${minimalServiceDoc._id}/pdf`)
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(res.headers['content-disposition']).toContain('phieu-kham-APO-PDF002.pdf');
      expect(Buffer.from(res.body).toString('utf8', 0, 4)).toBe('%PDF');
    });
  });

  describe('Xuất phiếu khám tổng hợp PDF theo đơn hẹn (GET /api/medical-records/order/:orderId/pdf)', () => {
    let adminToken;
    let groomerToken;
    let fullSummaryOrder;
    let groomingOnlyOrder;
    let minimalBookedOrder;

    beforeAll(async () => {
      const passwordHash = await bcrypt.hash('password123', 10);
      const [adminUser, groomerUser] = await User.create([
        {
          code: 'USR-ADM951',
          fullName: 'Quản Trị Viên Tổng PDF',
          phone: '0911000095',
          passwordHash,
          role: 'Admin',
          status: 'Active',
        },
        {
          code: 'USR-GRM951',
          fullName: 'Nhân Viên Spa Tổng PDF',
          phone: '0911000096',
          passwordHash,
          role: 'Groomer',
          status: 'Active',
        },
      ]);
      adminToken = signToken(adminUser);
      groomerToken = signToken(groomerUser);

      const paraclinicalRoom = await Room.create({
        code: 'RM-SUM01',
        name: 'Phòng Cận Lâm Sàng Tổng PDF',
        allowedRole: 'Veterinarian',
        status: 'Active',
      });

      const xrayService = await Service.create({
        code: 'SRV-SUM01',
        name: 'Chụp X-quang ngực bụng',
        category: 'Paraclinical',
        basePrice: 220000,
        durationMinutes: 20,
        status: 'Active',
      });

      const spaService = await Service.create({
        code: 'SRV-SUM02',
        name: 'Tắm & cắt tỉa vệ sinh',
        category: 'Grooming',
        basePrice: 150000,
        durationMinutes: 45,
        status: 'Active',
      });

      const holdingCage = await Cage.create({
        label: 'H-SUM01',
        size: 'M',
        zone: 'Holding',
        gridRow: 5,
        gridCol: 1,
        status: 'Available',
      });

      const inpatientCage = await Cage.create({
        label: 'NT-SUM01',
        size: 'L',
        zone: 'InpatientWard',
        gridRow: 5,
        gridCol: 2,
        status: 'Available',
      });

      // Đơn 1: Đầy đủ 2 dịch vụ khám + 1 Grooming + 1 dịch vụ hủy + Subtask (Completed & Pending) + Nội trú + Lưu chuồng
      fullSummaryOrder = await AppointmentOrder.create({
        code: 'APT-SUM001',
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-12-22',
        slotStart: '09:00',
        slotEnd: '10:30',
        note: 'Bé nôn nhẹ và cần tắm vệ sinh sau khi khám',
        isOnline: true,
        derivedStatus: 'Done',
        checkedInAt: new Date('2026-12-22T02:00:00.000Z'),
        endedAt: new Date('2026-12-22T04:00:00.000Z'),
      });

      const [examSvc1, examSvc2, spaSvc3] = await AppointmentService.create([
        {
          orderId: fullSummaryOrder._id,
          serviceId: examService._id,
          assignedStaffId: vetUser._id,
          sequenceNo: 1,
          status: 'Done',
          isEmergency: true,
          scheduledStart: '09:00',
          scheduledEnd: '09:30',
        },
        {
          orderId: fullSummaryOrder._id,
          serviceId: vaccineService._id,
          assignedStaffId: otherVetUser._id,
          sequenceNo: 2,
          status: 'Done',
          scheduledStart: '09:30',
          scheduledEnd: '09:50',
        },
        {
          orderId: fullSummaryOrder._id,
          serviceId: spaService._id,
          assignedStaffId: groomerUser._id,
          sequenceNo: 3,
          status: 'Done',
          scheduledStart: '09:50',
          scheduledEnd: '10:30',
          groomingNote: {
            beforeNote: 'Lông bết nhẹ vùng cổ',
            afterNote: 'Đã tắm sạch, sấy bông hoàn toàn',
            beforePhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/sum/groom_before.webp',
            afterPhotoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/sum/groom_after.png',
            recommendations: 'Chải lông 3 lần/tuần',
            createdAt: new Date('2026-12-22T03:45:00.000Z'),
          },
        },
        {
          orderId: fullSummaryOrder._id,
          serviceId: examService._id,
          sequenceNo: 4,
          status: 'Cancelled',
          cancelReason: 'Chủ nuôi đổi ý không làm dịch vụ này',
        },
      ]);

      await MedicalRecord.create([
        {
          appointmentServiceId: examSvc1._id,
          petId: petDoc._id,
          subjectiveNote: 'Bé nôn nhẹ từ tối qua',
          objectiveNote: 'Thân nhiệt 38.8°C, bụng mềm, niêm mạc hồng',
          assessment: 'Viêm dạ dày nhẹ',
          plan: 'Uống thuốc bảo vệ niêm mạc và kháng sinh 5 ngày',
          notes: 'Theo dõi phân và nước uống',
          imageUrls: [
            'https://res.cloudinary.com/demo/image/upload/v1/sum/exam_1.jpg',
          ],
          prescriptions: [
            {
              productId: activeMedicine._id,
              productNameSnapshot: activeMedicine.name,
              unitSnapshot: activeMedicine.unit,
              dosage: '1 viên',
              frequency: '2 lần/ngày',
              durationDays: 5,
              instructions: 'Uống sau ăn',
            },
          ],
          status: 'Finalized',
        },
        {
          appointmentServiceId: examSvc2._id,
          petId: petDoc._id,
          subjectiveNote: 'Kiểm tra điều kiện tiêm nhắc lại',
          objectiveNote: 'Tim phổi đều, đủ điều kiện tiêm',
          assessment: 'Đủ điều kiện tiêm phòng',
          plan: 'Hoãn tiêm 7 ngày sau khi ổn định tiêu hóa',
          notes: '',
          imageUrls: [],
          prescriptions: [],
          status: 'Finalized',
        },
      ]);

      await SubtaskRequest.create([
        {
          code: 'SUB-SUM001',
          appointmentServiceId: examSvc1._id,
          serviceId: xrayService._id,
          roomId: paraclinicalRoom._id,
          requestedById: vetUser._id,
          assignedStaffId: otherVetUser._id,
          taskType: 'Chụp X-quang ổ bụng',
          instructions: 'Loại trừ dị vật cản quang',
          resultText: 'Không ghi nhận dị vật cản quang đường tiêu hóa',
          resultImageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/sum/xray.webp',
          status: 'Completed',
          completedAt: new Date('2026-12-22T02:40:00.000Z'),
        },
        {
          code: 'SUB-SUM002',
          appointmentServiceId: examSvc1._id,
          roomId: paraclinicalRoom._id,
          requestedById: vetUser._id,
          taskType: 'Theo dõi điện giải bổ sung',
          instructions: 'Kiểm tra nếu bé còn nôn',
          status: 'Pending',
        },
      ]);

      await InpatientRecord.create({
        petId: petDoc._id,
        orderId: fullSummaryOrder._id,
        attendingVetId: vetUser._id,
        cageId: inpatientCage._id,
        initialDiagnosis: 'Cần truyền dịch ngắn theo dõi tiêu hóa',
        treatmentPlan: 'Truyền Ringer Lactate và theo dõi thân nhiệt',
        admittedAt: new Date('2026-12-22T04:15:00.000Z'),
        dischargedAt: new Date('2026-12-22T09:00:00.000Z'),
        status: 'Discharged',
        dailyLogs: [
          {
            date: '2026-12-22',
            recordedById: vetUser._id,
            observations: 'Bé tỉnh táo, không còn nôn, ăn được cháo loãng',
            notes: 'Đủ điều kiện xuất viện trong ngày',
            imageUrls: ['https://res.cloudinary.com/demo/image/upload/v1/sum/inp_log1.png'],
          },
        ],
      });

      await CageAssignment.create({
        cageId: holdingCage._id,
        orderId: fullSummaryOrder._id,
        assignedById: vetUser._id,
        assignedAt: new Date('2026-12-22T02:05:00.000Z'),
        releasedAt: new Date('2026-12-22T03:55:00.000Z'),
      });

      // Đơn 2: Chỉ có dịch vụ Grooming (không có MedicalRecord) -> vẫn xuất PDF tổng 200
      groomingOnlyOrder = await AppointmentOrder.create({
        code: 'APT-SUM002',
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-12-22',
        isOnline: false,
        derivedStatus: 'Done',
      });
      await AppointmentService.create({
        orderId: groomingOnlyOrder._id,
        serviceId: spaService._id,
        assignedStaffId: groomerUser._id,
        sequenceNo: 1,
        status: 'Done',
        groomingNote: {
          beforeNote: 'Móng dài nhẹ',
          afterNote: 'Đã cắt tỉa gọn gàng',
          recommendations: 'Tỉa móng định kỳ 4 tuần/lần',
        },
      });

      // Đơn 3: Mới Booked, chưa có bệnh án / cận lâm sàng / nội trú / lưu chuồng -> vẫn xuất PDF tổng 200
      minimalBookedOrder = await AppointmentOrder.create({
        code: 'APT-SUM003',
        ownerId: ownerUser._id,
        petId: petDoc._id,
        date: '2026-12-23',
        slotStart: '16:00',
        slotEnd: '16:30',
        isOnline: true,
        derivedStatus: 'Booked',
      });
      await AppointmentService.create({
        orderId: minimalBookedOrder._id,
        serviceId: examService._id,
        sequenceNo: 1,
        status: 'Booked',
      });
    });

    it('trả 401 khi chưa đăng nhập, 400 khi orderId không hợp lệ và 404 khi đơn hẹn không tồn tại', async () => {
      const noAuthRes = await request(app).get(
        `/api/medical-records/order/${fullSummaryOrder._id}/pdf`
      );
      expect(noAuthRes.status).toBe(401);

      const badIdRes = await request(app)
        .get('/api/medical-records/order/not-an-id/pdf')
        .set('Authorization', `Bearer ${vetToken}`);
      expect(badIdRes.status).toBe(400);
      expect(badIdRes.body.errors).toBeDefined();

      const fakeOrderId = new mongoose.Types.ObjectId();
      const notFoundRes = await request(app)
        .get(`/api/medical-records/order/${fakeOrderId}/pdf`)
        .set('Authorization', `Bearer ${vetToken}`);
      expect(notFoundRes.status).toBe(404);
    });

    it('chặn Groomer (403) và chặn IDOR khi PetOwner khác cố tải phiếu khám tổng của đơn không phải mình (403)', async () => {
      const groomerRes = await request(app)
        .get(`/api/medical-records/order/${fullSummaryOrder._id}/pdf`)
        .set('Authorization', `Bearer ${groomerToken}`);
      expect(groomerRes.status).toBe(403);

      const idorRes = await request(app)
        .get(`/api/medical-records/order/${fullSummaryOrder._id}/pdf`)
        .set('Authorization', `Bearer ${otherOwnerToken}`);
      expect(idorRes.status).toBe(403);
    });

    it('cho phép Veterinarian, Receptionist, Admin và đúng PetOwner xem/in (inline) và tải về (?download=true -> attachment) PDF tổng hợp đầy đủ', async () => {
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
        'base64'
      );
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        arrayBuffer: async () =>
          tinyPng.buffer.slice(tinyPng.byteOffset, tinyPng.byteOffset + tinyPng.byteLength),
      });

      try {
        // Kiểm tra 4 vai trò hợp lệ ở chế độ xem/in mặc định (inline)
        for (const token of [vetToken, receptionistToken, adminToken, ownerToken]) {
          const res = await request(app)
            .get(`/api/medical-records/order/${fullSummaryOrder._id}/pdf`)
            .set('Authorization', `Bearer ${token}`);

          expect(res.status).toBe(200);
          expect(res.headers['content-type']).toContain('application/pdf');
          expect(res.headers['content-disposition']).toBe(
            'inline; filename="phieu-kham-tong-APT-SUM001.pdf"'
          );
          const buf = Buffer.from(res.body);
          expect(buf.toString('utf8', 0, 4)).toBe('%PDF');
          expect(buf.length).toBeGreaterThan(2000);
        }

        // Kiểm tra chế độ ép tải file về máy (?download=true -> attachment)
        const downloadRes = await request(app)
          .get(`/api/medical-records/order/${fullSummaryOrder._id}/pdf?download=true`)
          .set('Authorization', `Bearer ${receptionistToken}`);

        expect(downloadRes.status).toBe(200);
        expect(downloadRes.headers['content-type']).toContain('application/pdf');
        expect(downloadRes.headers['content-disposition']).toBe(
          'attachment; filename="phieu-kham-tong-APT-SUM001.pdf"'
        );
        expect(Buffer.from(downloadRes.body).toString('utf8', 0, 4)).toBe('%PDF');

        // Xác nhận toàn bộ nhóm ảnh (bệnh án, X-quang, grooming, nhật ký nội trú) đều đã được tải qua transform f_jpg
        const fetchedUrls = fetchSpy.mock.calls.map(([url]) => url);
        expect(fetchedUrls.some((u) => u.includes('sum/exam_1.jpg'))).toBe(true);
        expect(fetchedUrls.some((u) => u.includes('sum/xray.webp'))).toBe(true);
        expect(fetchedUrls.some((u) => u.includes('sum/groom_before.webp'))).toBe(true);
        expect(fetchedUrls.some((u) => u.includes('sum/inp_log1.png'))).toBe(true);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('xuất PDF tổng 200 hợp lệ cho đơn chỉ có Grooming (không có MedicalRecord), đơn mới Booked và khi ảnh Cloudinary lỗi mạng', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('Network timeout'));
      try {
        const spaOnlyRes = await request(app)
          .get(`/api/medical-records/order/${groomingOnlyOrder._id}/pdf`)
          .set('Authorization', `Bearer ${ownerToken}`);
        expect(spaOnlyRes.status).toBe(200);
        expect(spaOnlyRes.headers['content-disposition']).toContain(
          'phieu-kham-tong-APT-SUM002.pdf'
        );
        expect(Buffer.from(spaOnlyRes.body).toString('utf8', 0, 4)).toBe('%PDF');

        const bookedRes = await request(app)
          .get(`/api/medical-records/order/${minimalBookedOrder._id}/pdf`)
          .set('Authorization', `Bearer ${receptionistToken}`);
        expect(bookedRes.status).toBe(200);
        expect(bookedRes.headers['content-disposition']).toContain(
          'phieu-kham-tong-APT-SUM003.pdf'
        );
        expect(Buffer.from(bookedRes.body).toString('utf8', 0, 4)).toBe('%PDF');

        const fallbackRes = await request(app)
          .get(`/api/medical-records/order/${fullSummaryOrder._id}/pdf`)
          .set('Authorization', `Bearer ${vetToken}`);
        expect(fallbackRes.status).toBe(200);
        expect(Buffer.from(fallbackRes.body).toString('utf8', 0, 4)).toBe('%PDF');
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });
});
