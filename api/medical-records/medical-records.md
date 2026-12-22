# API Bệnh Án SOAP, Kê Đơn & Nhiều Ảnh Khám Lâm Sàng (`/api/medical-records`)

> **Tài liệu tích hợp dành cho Frontend (`SCR-18` — `ExamRecord`, `MedicalRecordView`, `PetMedicalHistory`)**
> - **Mục đích:** Ngoài 4 trường chữ chuẩn **S - O - A - P** và đơn thuốc (`prescriptions`), Bác sĩ có thể đính kèm **tối đa 10 ảnh khám lâm sàng** (`JPG` / `PNG` / `WebP`, mỗi ảnh `<= 5MB`) khi **Lưu nháp** (`PUT`) hoặc **Hoàn tất ca khám** (`POST /complete`).
> - **Lưu trữ & Bảo mật:** Ảnh được kiểm tra **Magic Bytes**, tải lên Cloudinary thư mục `medical-records/<appointmentServiceId>`, lưu URL HTTPS vào `medicalRecord.imageUrls[]`, và **không bao giờ lọt sang bài chia sẻ Cộng đồng (`BR-18`)**.
> - **Tương thích ngược:** Nếu ca khám không có ảnh mới và không đổi danh sách ảnh cũ, FE vẫn gửi `application/json` như bình thường.

---

## Tổng quan 5 Endpoint

| # | Method & Endpoint | Quyền | Chức năng |
| :-: | :--- | :--- | :--- |
| 1 | `POST /api/medical-records/service/:appointmentServiceId/start` | `Veterinarian` (đúng BS phụ trách) | Bắt đầu khám (`Waiting → InProgress`), nhả chuồng chờ (`BR-10`), tạo bản nháp & khóa chữ `S` |
| 2 | `PUT /api/medical-records/service/:appointmentServiceId` | `Veterinarian` (đúng BS phụ trách) | Lưu nháp SOAP, cân nặng `Pet.weight`, đơn thuốc (`BR-16`), **tải/giữ/xóa ảnh khám** |
| 3 | `POST /api/medical-records/service/:appointmentServiceId/complete` | `Veterinarian` (đúng BS phụ trách) | Hoàn tất khám (`BR-13`), chặn nếu còn Sub-task (`MSG26`), giữ `Draft` (`BR-14`), **tải/giữ/xóa ảnh** & chọn `waitingCageId` |
| 4 | `GET /api/medical-records/service/:appointmentServiceId` | 5 roles *(Chủ nuôi theo `BR-23`)* | Xem chi tiết bệnh án SOAP kèm `imageUrls[]` |
| 5 | `GET /api/medical-records/pet/:petId` | 5 roles *(Chủ nuôi theo `BR-23`)* | Xem **Tiền sử bệnh lý** của thú cưng (`{ pet, records }`), mới nhất trước, kèm `imageUrls[]` |

---

## Cơ chế xử lý 3 chế độ ảnh cho FE (`PUT` & `POST /complete`)

Khi gọi `PUT /service/:id` hoặc `POST /service/:id/complete`, FE xử lý theo **1 trong 3 cách** dưới đây (tổng ảnh giữ lại + ảnh mới **tối đa 10 ảnh**):

| Tình huống trên UI của Bác sĩ | Cách FE gửi lên BE | Hành vi của BE |
| :--- | :--- | :--- |
| **1. Không thay đổi ảnh** (chỉ sửa chữ SOAP / thuốc / cân nặng, hoặc bấm Hoàn tất luôn) | Gửi **`application/json`** bình thường, **không gửi** field `imageUrls` và không gửi file | Giữ nguyên toàn bộ `imageUrls` đang có trong bản nháp (nếu mới tạo thì mặc định `[]`). |
| **2. Chỉ chụp / thêm ảnh mới vào bản nháp hiện tại** | Gửi **`multipart/form-data`**, đính kèm các file mới vào trường **`images`** (hoặc `image`), **không cần gửi** `imageUrls` | Giữ toàn bộ ảnh cũ đã có và **nối thêm** các ảnh mới vừa upload vào cuối `imageUrls[]`. |
| **3. Xóa bớt ảnh cũ (hoặc vừa xóa bớt ảnh cũ vừa thêm ảnh mới)** | Gửi **`JSON`** *(nếu chỉ xóa ảnh)* hoặc **`multipart/form-data`** *(nếu vừa xóa vừa thêm file mới)*, truyền kèm **`imageUrls`** là danh sách các URL ảnh cũ **muốn giữ lại** (dạng mảng JSON hoặc `JSON.stringify(keptUrls)` trong `FormData`; gửi `'[]'` nếu muốn xóa sạch toàn bộ ảnh cũ) | - Kiểm tra mọi URL trong `imageUrls` phải thuộc chính bệnh án này (nếu chèn URL lạ → `400`).<br>- Giữ các URL được chọn + nối thêm ảnh mới vừa upload.<br>- **Tự động xóa khỏi Cloudinary** những ảnh cũ bị bác sĩ gỡ bỏ sau khi lưu DB thành công. |

> **Lưu ý quan trọng khi gửi `multipart/form-data`:**
> - Các field mảng/cấu trúc như **`prescriptions`** và **`imageUrls`** khi bỏ vào `FormData` phải bọc **`JSON.stringify(...)`** (ví dụ: `formData.append('prescriptions', JSON.stringify(prescriptions))`).
> - Không gửi `subjectiveNote` vì chữ **S** tự động lấy từ ghi chú đơn khám và luôn khóa chỉ đọc (nếu gửi BE sẽ bỏ qua).

---

## 1. Bắt đầu ca khám (`POST /api/medical-records/service/:appointmentServiceId/start`)

- **Method / URL:** `POST http://localhost:9999/api/medical-records/service/:appointmentServiceId/start`
- **Auth:** `Bearer <token>` (`Veterinarian` được phân công)
- **Body:** Không cần
- **Response `200 OK`:**
  ```json
  {
    "appointmentService": { "_id": "...", "status": "InProgress", "dequeueAt": "2026-12-05T08:15:00.000Z" },
    "medicalRecord": {
      "_id": "...",
      "appointmentServiceId": "...",
      "petId": "...",
      "subjectiveNote": "Bé bị nổi mẩn đỏ ở vùng lưng và gãi nhiều 2 ngày nay",
      "imageUrls": [],
      "prescriptions": [],
      "status": "Draft"
    },
    "releasedCageAssignment": null
  }
  ```

---

## 2. Lưu nháp bệnh án & ảnh (`PUT /api/medical-records/service/:appointmentServiceId`)

- **Method / URL:** `PUT http://localhost:9999/api/medical-records/service/:appointmentServiceId`
- **Auth:** `Bearer <token>` (`Veterinarian` được phân công)
- **Content-Type:** `application/json` **hoặc** `multipart/form-data`

### Danh sách trường đầu vào

| Trường | Kiểu (`JSON` / `FormData`) | Bắt buộc | Quy tắc |
| :--- | :--- | :-: | :--- |
| `objectiveNote` | `string` | Không | Tối đa `3000` ký tự |
| `assessment` | `string` | Không | Tối đa `3000` ký tự |
| `plan` | `string` | Không | Tối đa `3000` ký tự |
| `notes` | `string` | Không | Tối đa `3000` ký tự |
| `weight` | `number` / `string` | Không | `> 0` và `<= 500` (kg), tự cập nhật sang `Pet.weight` |
| `prescriptions` | `Prescription[]` / JSON string | Không | Thuốc/Vaccine phải `Active` (`BR-16`). Mỗi phần tử gồm `productId*`, `dosage*`, `frequency*`, `instructions?`, `durationDays* (1..365)` |
| `imageUrls` | `string[]` / JSON string | Không | Danh sách URL cũ của chính bệnh án muốn giữ lại (`http/https`, tối đa 10) |
| `images` *(hoặc `image`)* | `File[]` (`JPG`/`PNG`/`WebP`) | Không | Chỉ dùng khi `multipart/form-data`, mỗi file `<= 5MB`, tổng (giữ lại + mới) `<= 10` |

### Ví dụ gọi API từ FE (Axios + TypeScript — tự động chọn JSON hoặc FormData)

```ts
export interface SaveMedicalRecordInput {
  objectiveNote?: string;
  assessment?: string;
  plan?: string;
  notes?: string;
  weight?: number;
  prescriptions?: PrescriptionPayload[];
  keptImageUrls?: string[]; // chỉ truyền khi muốn lọc/xóa bớt ảnh cũ
  newFiles?: File[];        // danh sách file ảnh mới từ <Upload multiple />
  waitingCageId?: string | null; // dùng ở API /complete
}

function buildMedicalPayload(input: SaveMedicalRecordInput) {
  const hasFiles = Boolean(input.newFiles && input.newFiles.length > 0);

  if (!hasFiles) {
    // Không có ảnh mới -> gửi JSON gọn nhẹ như cũ
    return {
      objectiveNote: input.objectiveNote,
      assessment: input.assessment,
      plan: input.plan,
      notes: input.notes,
      weight: input.weight,
      prescriptions: input.prescriptions,
      ...(input.keptImageUrls !== undefined ? { imageUrls: input.keptImageUrls } : {}),
      ...(input.waitingCageId ? { waitingCageId: input.waitingCageId } : {}),
    };
  }

  // Có ảnh mới -> đóng gói multipart/form-data
  const formData = new FormData();
  if (input.objectiveNote !== undefined) formData.append('objectiveNote', input.objectiveNote);
  if (input.assessment !== undefined) formData.append('assessment', input.assessment);
  if (input.plan !== undefined) formData.append('plan', input.plan);
  if (input.notes !== undefined) formData.append('notes', input.notes);
  if (input.weight !== undefined) formData.append('weight', String(input.weight));
  if (input.prescriptions !== undefined) {
    formData.append('prescriptions', JSON.stringify(input.prescriptions));
  }
  if (input.keptImageUrls !== undefined) {
    formData.append('imageUrls', JSON.stringify(input.keptImageUrls));
  }
  if (input.waitingCageId) {
    formData.append('waitingCageId', input.waitingCageId);
  }
  input.newFiles!.forEach((file) => formData.append('images', file));
  return formData;
}
```

### Response `200 OK`

```json
{
  "_id": "6751a2b3c4d5e6f708092001",
  "appointmentServiceId": "6751a2b3c4d5e6f708091001",
  "petId": {
    "_id": "6751a2b3c4d5e6f708090001",
    "code": "PET-K7M2QX",
    "name": "Mochi",
    "species": "Dog",
    "breed": "Corgi",
    "weight": 9.2
  },
  "subjectiveNote": "Bé bị nổi mẩn đỏ ở vùng lưng và gãi nhiều 2 ngày nay",
  "objectiveNote": "Vùng da lưng có mảng ban đỏ rải rác, không có bọ chét",
  "assessment": "Viêm da dị ứng cấp tính",
  "plan": "Tắm dung dịch dịu da, uống thuốc 5 ngày",
  "notes": "Theo dõi mức độ gãi sau 3 ngày",
  "imageUrls": [
    "https://res.cloudinary.com/demo/image/upload/v1/medical-records/6751a2b3.../skin_1.jpg",
    "https://res.cloudinary.com/demo/image/upload/v1/medical-records/6751a2b3.../skin_2.png"
  ],
  "prescriptions": [
    {
      "_id": "...",
      "productId": "...",
      "productNameSnapshot": "Thuốc kháng viêm da A",
      "unitSnapshot": "Viên",
      "dosage": "1 viên",
      "frequency": "2 lần/ngày",
      "instructions": "Uống sau ăn",
      "durationDays": 5
    }
  ],
  "status": "Draft",
  "createdAt": "2026-12-05T08:15:00.000Z",
  "updatedAt": "2026-12-05T08:22:00.000Z"
}
```

---

## 3. Hoàn tất ca khám (`POST /api/medical-records/service/:appointmentServiceId/complete`)

- **Method / URL:** `POST http://localhost:9999/api/medical-records/service/:appointmentServiceId/complete`
- **Auth:** `Bearer <token>` (`Veterinarian` được phân công)
- **Content-Type:** `application/json` **hoặc** `multipart/form-data` (cùng cấu trúc trường như `PUT`, thêm `waitingCageId?` để xếp chuồng chờ đón theo `BR-10`/`BR-11`).
- **Quy tắc bắt buộc:**
  - Phải có đủ `objectiveNote`, `assessment`, `plan` (gửi mới hoặc đã lưu ở nháp — `BR-13`).
  - Không được còn `SubtaskRequest` ở trạng thái `Pending` hoặc `InProgress` (`MSG26` → `409`).
  - Bệnh án vẫn ở `status: "Draft"` (`BR-14`), chỉ khóa sang `"Finalized"` khi hóa đơn được thanh toán `"Paid"`.
- **Response `200 OK`:**
  ```json
  {
    "medicalRecord": {
      "_id": "...",
      "status": "Draft",
      "imageUrls": [
        "https://res.cloudinary.com/demo/image/upload/v1/medical-records/6751a2b3.../skin_1.jpg",
        "https://res.cloudinary.com/demo/image/upload/v1/medical-records/6751a2b3.../skin_2.png"
      ],
      "prescriptions": []
    },
    "appointmentService": { "_id": "...", "status": "Done" },
    "appointmentOrder": { "_id": "...", "derivedStatus": "WaitOwner" },
    "waitingCageAssignment": null
  }
  ```

---

## 4. Xem chi tiết & Xem Tiền sử bệnh lý kèm ảnh

### 4.1. `GET /api/medical-records/service/:appointmentServiceId`
- **Auth:** `Veterinarian`, `Groomer`, `Receptionist`, `Admin`, hoặc `PetOwner` sở hữu thú cưng (`BR-23`).
- **Response `200 OK`:** Trả trực tiếp object bệnh án SOAP (luôn có mảng `imageUrls: string[]`), đã populate `petId` và `appointmentServiceId` (`serviceId`, `assignedStaffId`, `orderId`).

### 4.2. `GET /api/medical-records/pet/:petId` (`UC-32` — Medical History Drawer)
- **Auth:** `Veterinarian`, `Groomer`, `Receptionist`, `Admin`, hoặc `PetOwner` sở hữu thú cưng (`BR-23`).
- **Response `200 OK`:**
  ```json
  {
    "pet": { "_id": "...", "code": "PET-K7M2QX", "name": "Mochi", "species": "Dog", "weight": 9.2 },
    "records": [
      {
        "_id": "...",
        "status": "Finalized",
        "subjectiveNote": "Nổi mẩn đỏ vùng lưng",
        "objectiveNote": "Ban đỏ rải rác",
        "assessment": "Viêm da dị ứng",
        "plan": "Uống thuốc 5 ngày",
        "notes": "",
        "imageUrls": [
          "https://res.cloudinary.com/demo/image/upload/v1/medical-records/.../skin_1.jpg"
        ],
        "prescriptions": [],
        "appointmentServiceId": {
          "serviceId": { "code": "SRV-01", "name": "Khám da liễu", "category": "Examination" },
          "assignedStaffId": { "code": "USR-02", "fullName": "BS. Trần Quốc Bảo", "role": "Veterinarian" },
          "orderId": { "code": "APT-01", "date": "2026-12-05", "derivedStatus": "Done" }
        },
        "createdAt": "2026-12-05T08:15:00.000Z"
      }
    ]
  }
  ```
- **Lưu ý hiển thị đồng bộ ở Timeline (`GET /api/pets/:petId/timeline`):** Mỗi phần tử trong `timeline[].services[].medicalRecord` cũng đã có sẵn `imageUrls: string[]` (xem thêm [get-pet-timeline.md](file:///d:/FA_ki9_FU_Final/FINAL_GRADE/VCMOS_Project/VCMOS_BE/api/pets/get-pet-timeline.md)).

### 4.3. Xuất & In / Tải Phiếu khám PDF

#### a) Phiếu khám lẻ theo 1 dịch vụ: `GET /api/medical-records/service/:appointmentServiceId/pdf`
- **Auth:** `Veterinarian`, `Receptionist`, `Admin`, hoặc `PetOwner` sở hữu thú cưng (`BR-23`).
- **Query tùy chọn:**
  - Mặc định (không truyền): `Content-Disposition: inline; filename="phieu-kham-<orderCode>.pdf"` (mở xem & in trực tiếp trên trình duyệt).
  - `?download=true` (hoặc `?download=1`): `Content-Disposition: attachment; filename="phieu-kham-<orderCode>.pdf"` (tải trực tiếp file PDF về máy).
- **Nội dung:** Thông tin phiếu khám, Chủ nuôi & Thú cưng, Bệnh án + ảnh lâm sàng, Kết quả Cận lâm sàng (`Completed`) + ảnh, Thuốc bác sĩ kê (`không phải hóa đơn cuối`), Hồ sơ nội trú (nếu có) + ảnh nhật ký, Ghi chú Spa (nếu có) + ảnh trước/sau, Footer chữ ký bác sĩ phụ trách.
- **Lưu ý:** Trả `404` nếu dịch vụ đó chưa có `MedicalRecord`.

#### b) Phiếu khám tổng hợp theo cả đơn lịch hẹn (`AppointmentOrder`): `GET /api/medical-records/order/:orderId/pdf`
- **Auth:** `Veterinarian`, `Receptionist`, `Admin`, hoặc `PetOwner` sở hữu đơn/thú cưng (`BR-23`).
- **Query tùy chọn:**
  - Mặc định: `Content-Disposition: inline; filename="phieu-kham-tong-<orderCode>.pdf"` (mở xem & in trực tiếp).
  - `?download=true` (hoặc `?download=1`): `Content-Disposition: attachment; filename="phieu-kham-tong-<orderCode>.pdf"` (tải file PDF về máy).
- **Nội dung (đầy đủ mọi thông tin liên quan đơn khám — KHÔNG bao gồm hóa đơn):**
  1. **Thông tin đơn lịch hẹn:** Mã đơn, ngày khám, khung giờ, hình thức (Online / Walk-in), trạng thái đơn, thời điểm check-in / hoàn tất, chuồng giữ chỗ dự kiến, ghi chú tiếp nhận, lý do hủy (nếu có).
  2. **Chủ nuôi & Thú cưng:** Thông tin liên hệ chủ nuôi + hồ sơ thú cưng đầy đủ.
  3. **Danh sách toàn bộ dịch vụ trong đơn** (theo `sequenceNo`, gồm cả dịch vụ khám, tiêm phòng, Spa, dịch vụ khẩn cấp và dịch vụ bị hủy).
  4. **Chi tiết khám bệnh & chăm sóc theo từng dịch vụ:** Bệnh án + ảnh lâm sàng, Thuốc bác sĩ kê (`không phải hóa đơn cuối`), toàn bộ Chỉ định & Kết quả Cận lâm sàng (`SubtaskRequest` mọi trạng thái + ảnh kết quả), Ghi chú Spa (`groomingNote` + ảnh trước/sau).
  5. **Hồ sơ nội trú** (nếu có): thông tin chuồng nội trú, bác sĩ điều trị, chẩn đoán/phác đồ, toàn bộ nhật ký hằng ngày + ảnh nhật ký.
  6. **Lịch sử lưu chuồng trong đợt khám** (`CageAssignment`, nếu có).
  7. **Footer:** Ngày xuất phiếu, danh sách nhân sự thực hiện và phần ký tên đại diện phòng khám.
- **Khác biệt quan trọng:** Hoạt động cho **mọi `AppointmentOrder`** tồn tại (kể cả đơn chỉ có Spa không có bệnh án, hoặc đơn có nhiều dịch vụ khám khác nhau); chỉ trả `404` khi `orderId` không tồn tại.

**Gợi ý gọi ở Frontend (vừa Xem/In vừa Tải về):**
- Xem & In trực tiếp: gọi `GET /api/medical-records/order/:orderId/pdf` với `responseType: 'blob'`, tạo `URL.createObjectURL(blob)` rồi `window.open(url)` (hoặc render vào `<iframe>` và gọi `.print()`).
- Tải về máy: gọi `GET /api/medical-records/order/:orderId/pdf?download=true` với `responseType: 'blob'` rồi tải bằng thẻ `<a download="phieu-kham-tong-<code >.pdf">`.

---

## 5. Bảng Mã Lỗi Đầy Đủ

| HTTP | Tình huống | Message / Errors mẫu |
| :-: | :--- | :--- |
| **`400`** | Sai ID / Thiếu O-A-P (`BR-13`) / Thuốc `Inactive` (`BR-16`) / Chuồng quá tải (`BR-11`) | `{ "message": "Dữ liệu bệnh án không hợp lệ", "errors": { ... } }` |
| **`400`** | Quá `10` ảnh (gửi lên hoặc `giữ lại + mới > 10`), ảnh `> 5MB`, sai tên field (`images`/`image`) | `{ "message": "Chỉ được tải lên tối đa 10 ảnh khám lâm sàng" }` hoặc `{ "message": "...", "errors": { "images": "..." } }` |
| **`400`** | File giả mạo không đúng Magic Bytes JPG/PNG/WebP | `{ "message": "Dữ liệu bệnh án không hợp lệ", "errors": { "images": "Mỗi ảnh khám lâm sàng chỉ chấp nhận định dạng JPG, PNG hoặc WebP và tối đa 5MB" } }` |
| **`400`** | `imageUrls` chứa đường dẫn lạ không thuộc bệnh án hiện tại | `{ "message": "Dữ liệu bệnh án không hợp lệ", "errors": { "imageUrls": "Chỉ có thể giữ lại ảnh đang có của bệnh án, ảnh mới phải được tải lên" } }` |
| **`401`** | Thiếu hoặc sai token JWT | `{ "message": "Chưa đăng nhập" }` |
| **`403`** | Role khác `Veterinarian` gọi API ghi / Bác sĩ khác ca khám / `PetOwner` xem pet người khác (`BR-23`) | `{ "message": "Bạn không có quyền..." }` |
| **`404`** | Không tìm thấy dịch vụ, đơn hẹn, thuốc, thú cưng hoặc chưa có bệnh án | `{ "message": "Không tìm thấy..." }` |
| **`409`** | Chưa Check-in (`Booked`), dịch vụ trước chưa xong (`BR-12`), còn Sub-task mở (`MSG26`), bệnh án đã `Finalized` (`BR-14`) | `{ "message": "Bệnh án này đã được khóa (Finalized), không thể chỉnh sửa" }` |
| **`502`** | Lỗi upload lên Cloudinary (BE tự xóa các ảnh vừa upload dở trước khi báo lỗi) | `{ "message": "Không thể tải ảnh khám lâm sàng lên hệ thống, vui lòng thử lại sau" }` |

---

## 6. Checklist nhanh cho Frontend

1. **`MedicalRecord` type & `MedicalRecordService`:** Thêm `imageUrls?: string[]` vào model `MedicalRecord`; dùng `FormData` khi có file mới (field `images`, `prescriptions` & `imageUrls` stringify) và giữ JSON khi không có file.
2. **Màn hình khám (`SoapForm`):** Thêm component upload nhiều ảnh (tối đa `10`, `<= 5MB/ảnh`, JPG/PNG/WebP), hiện danh sách ảnh đã lưu + ảnh mới chọn kèm nút gỡ từng ảnh trước khi Lưu/Hoàn tất (khóa chỉnh sửa khi `status === 'Finalized'`).
3. **Màn hình xem lại (`MedicalRecordView`, `PetMedicalHistory`, `PetTimeline`):** Hiển thị `Image.PreviewGroup` từ `medicalRecord.imageUrls` để bác sĩ phóng to xem ảnh bệnh lý ở các lần khám trước. *(Không truyền/hiển thị `medicalRecord.imageUrls` ở luồng Chia sẻ cộng đồng `BR-18`).*
