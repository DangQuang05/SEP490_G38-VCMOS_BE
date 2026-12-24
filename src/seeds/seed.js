// CẢNH BÁO: script XÓA TOÀN BỘ users, services, rooms, products, cages trước khi thêm mới.

require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const User = require('../models/User');
const Service = require('../models/Service');
const Room = require('../models/Room');
const Product = require('../models/Product');
const Cage = require('../models/Cage');

const MONGO_URI = process.env.MONGO_URI;
const DEFAULT_PASSWORD = 'Vcmos12345';

// ---------- Người dùng: 1 tài khoản Active cho mỗi vai trò ----------
const USERS = [
  { code: 'USR001', fullName: 'Nguyễn Thị Mai', phone: '0901000001', role: 'PetOwner' },
  { code: 'USR002', fullName: 'Trần Thu Hà', phone: '0901000002', role: 'Receptionist' },
  { code: 'USR003', fullName: 'Lê Minh Quân', phone: '0901000003', role: 'Veterinarian' },
  { code: 'USR004', fullName: 'Phạm Đức Anh', phone: '0901000004', role: 'Groomer' },
  { code: 'USR005', fullName: 'Hoàng Văn Nam', phone: '0901000005', role: 'Admin' },
];

// ---------- Dịch vụ: giá VND, thời lượng tính bằng phút ----------
const service = (code, category, name, defaultDuration, basePrice, description) => ({
  code,
  category,
  name,
  requiredRole: category === 'Grooming' ? 'Groomer' : 'Veterinarian',
  defaultDuration,
  basePrice,
  description,
  status: 'Active',
});

const SERVICES = [
  service('DV-KB01', 'Examination', 'Khám tổng quát', 30, 150000, 'Kiểm tra sức khỏe tổng thể cho thú cưng'),
  service('DV-KB02', 'Examination', 'Khám da liễu', 30, 200000, 'Khám và tư vấn các bệnh về da, lông'),
  service('DV-KB03', 'Examination', 'Khám tiêu hóa', 30, 200000, 'Khám các triệu chứng nôn, tiêu chảy, biếng ăn'),

  service('DV-TP01', 'Vaccination', 'Tiêm phòng dại', 15, 120000, 'Tiêm vắc-xin phòng bệnh dại cho chó, mèo'),
  service('DV-TP02', 'Vaccination', 'Tiêm phòng tổng hợp cho chó', 15, 220000, 'Tiêm vắc-xin phòng nhiều bệnh trên chó'),
  service('DV-TP03', 'Vaccination', 'Tiêm phòng tổng hợp cho mèo', 15, 250000, 'Tiêm vắc-xin phòng nhiều bệnh trên mèo'),

  service('DV-SP01', 'Grooming', 'Tắm và sấy', 45, 150000, 'Tắm sạch, sấy khô và chải lông'),
  service('DV-SP02', 'Grooming', 'Cắt tỉa lông tạo kiểu', 90, 300000, 'Cắt tỉa lông theo yêu cầu'),
  service('DV-SP03', 'Grooming', 'Vệ sinh tai và cắt móng', 20, 80000, 'Làm sạch tai, cắt và dũa móng'),

  service('DV-CLS01', 'Paraclinical', 'Xét nghiệm máu', 30, 250000, 'Xét nghiệm công thức máu'),
  service('DV-CLS02', 'Paraclinical', 'Siêu âm ổ bụng', 30, 200000, 'Siêu âm kiểm tra các cơ quan trong ổ bụng'),
  service('DV-CLS03', 'Paraclinical', 'Chụp X-quang', 20, 220000, 'Chụp X-quang chẩn đoán hình ảnh'),

  // Nội trú: chỉ 1 dịch vụ, tính theo ngày (1440 phút)
  service('DV-NT01', 'Inpatient', 'Lưu viện nội trú (theo ngày)', 1440, 300000, 'Chăm sóc và theo dõi nội trú, tính phí theo ngày'),
];

// ---------- Phòng mặc định: 1 phòng cho mỗi vai trò, không chỉ định nhân sự ----------
const ROOMS = [
  { code: 'P-BS01', name: 'Phòng khám mặc định', allowedRole: 'Veterinarian' },
  { code: 'P-GR01', name: 'Phòng spa mặc định', allowedRole: 'Groomer' },
];

// ---------- Sản phẩm: 3 sản phẩm Active cho mỗi loại ----------
const product = (code, category, name, unit, unitPrice) => ({
  code,
  category,
  name,
  unit,
  unitPrice,
  status: 'Active',
});

const PRODUCTS = [
  product('TH001', 'Medicine', 'Thuốc kháng sinh Amoxicillin 250mg', 'Viên', 5000),
  product('TH002', 'Medicine', 'Thuốc tẩy giun Drontal', 'Viên', 60000),
  product('TH003', 'Medicine', 'Thuốc nhỏ tai Otifar', 'Chai', 85000),

  product('VX001', 'Vaccine', 'Vắc-xin dại Rabisin', 'Liều', 90000),
  product('VX002', 'Vaccine', 'Vắc-xin Vanguard Plus 5 cho chó', 'Liều', 180000),
  product('VX003', 'Vaccine', 'Vắc-xin Felocell 3 cho mèo', 'Liều', 210000),

  product('BL001', 'Retail', 'Thức ăn hạt cho chó 1,5kg', 'Túi', 185000),
  product('BL002', 'Retail', 'Pate cho mèo 85g', 'Hộp', 25000),
  product('BL003', 'Retail', 'Sữa tắm cho chó mèo 500ml', 'Chai', 135000),
];

// ---------- Chuồng: 8 chuồng lưu giữ (2 cách ly) + 4 chuồng nội trú, mỗi size 3 chuồng ----------
const MAX_WEIGHT_KG = { S: 5, M: 10, L: 25, XL: 45 };

const cage = (label, size, zone, gridRow, gridCol, isIsolated = false) => ({
  label,
  size,
  maxWeightKg: MAX_WEIGHT_KG[size],
  zone,
  isIsolated,
  gridRow,
  gridCol,
  status: 'Available',
});

const CAGES = [
  // Khu lưu giữ: 6 chuồng thường
  cage('LG-01', 'S', 'Holding', 1, 1),
  cage('LG-02', 'M', 'Holding', 1, 2),
  cage('LG-03', 'L', 'Holding', 1, 3),
  cage('LG-04', 'XL', 'Holding', 2, 1),
  cage('LG-05', 'S', 'Holding', 2, 2),
  cage('LG-06', 'M', 'Holding', 2, 3),
  // Khu lưu giữ: 2 chuồng cách ly (lưới riêng)
  cage('CL-01', 'L', 'Holding', 1, 1, true),
  cage('CL-02', 'XL', 'Holding', 1, 2, true),
  // Khu nội trú
  cage('NT-01', 'S', 'InpatientWard', 1, 1),
  cage('NT-02', 'M', 'InpatientWard', 1, 2),
  cage('NT-03', 'L', 'InpatientWard', 1, 3),
  cage('NT-04', 'XL', 'InpatientWard', 1, 4),
];

async function seed() {
  if (!MONGO_URI) throw new Error('Thiếu biến môi trường MONGODB_URI (hoặc MONGO_URI)');
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Không được chạy seed trên môi trường production');
  }

  await mongoose.connect(MONGO_URI);
  console.log(`Đã kết nối database: ${mongoose.connection.name}`);

  const models = [User, Service, Room, Product, Cage];
  await Promise.all(models.map((model) => model.init())); // đảm bảo index đã được tạo
  await Promise.all(models.map((model) => model.deleteMany({})));

  // Mỗi user được băm riêng để có salt khác nhau
  const users = await Promise.all(
    USERS.map(async (user) => ({
      ...user,
      email: `${user.role.toLowerCase()}@vcmos.com`,
      isEmailVerified: true,
      passwordHash: await bcrypt.hash(DEFAULT_PASSWORD, 10),
      status: 'Active',
    }))
  );
  await User.insertMany(users);

  // Tạo sẵn _id của phòng để liên kết 2 chiều Service <-> Room
  const rooms = ROOMS.map((room) => ({ ...room, _id: new mongoose.Types.ObjectId() }));
  const roomIdByRole = Object.fromEntries(rooms.map((room) => [room.allowedRole, room._id]));

  const services = await Service.insertMany(
    SERVICES.map((item) => ({ ...item, defaultRoomId: roomIdByRole[item.requiredRole] }))
  );

  await Room.insertMany(
    rooms.map((room) => ({
      ...room,
      staffIds: [],
      serviceIds: services.filter((s) => s.requiredRole === room.allowedRole).map((s) => s._id),
      status: 'Active',
    }))
  );

  await Product.insertMany(PRODUCTS);
  await Cage.insertMany(CAGES);

  console.log(
    `Seed thành công: ${users.length} users, ${services.length} services, ` +
      `${rooms.length} rooms, ${PRODUCTS.length} products, ${CAGES.length} cages`
  );
}

seed()
  .catch((error) => {
    console.error('Seed thất bại:', error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());