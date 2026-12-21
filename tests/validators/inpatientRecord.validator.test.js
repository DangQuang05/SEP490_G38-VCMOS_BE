/**
 * Unit tests for src/validators/inpatientRecord.validator.js
 *
 * Validator là hàm thuần (chỉ dùng mongoose.isValidObjectId) nên không cần mock.
 */

const {
  validateCreate,
  validateListQuery,
  validateCreateLog,
  validateLogQuery,
  validateOwnerLogQuery,
  isId,
} = require('../../src/validators/inpatientRecord.validator');

const ID_1 = '507f1f77bcf86cd799439011';
const ID_2 = '507f1f77bcf86cd799439012';
const ID_3 = '507f1f77bcf86cd799439013';

// ---------------------------------------------------------------- isId

describe('isId', () => {
  it('chấp nhận ObjectId dạng chuỗi hex 24 ký tự', () => {
    expect(isId(ID_1)).toBe(true);
  });

  it.each([
    ['chuỗi rỗng', ''],
    ['chuỗi ngẫu nhiên', 'not-an-id'],
    ['hex thiếu ký tự', '507f1f77bcf86cd79943901'],
    ['hex dư ký tự', '507f1f77bcf86cd7994390111'],
    ['số', 123],
    ['null', null],
    ['undefined', undefined],
    ['object', { id: ID_1 }],
    ['mảng', [ID_1]],
  ])('từ chối %s', (_label, value) => {
    expect(isId(value)).toBe(false);
  });
});

// ---------------------------------------------------------------- validateCreate

describe('validateCreate', () => {
  const valid = {
    petId: ID_1,
    orderId: ID_2,
    cageId: ID_3,
    initialDiagnosis: 'Viêm ruột',
    treatmentPlan: 'Truyền dịch',
  };

  it('hợp lệ → không có lỗi và trả về value', () => {
    const { errors, value } = validateCreate(valid);
    expect(errors).toEqual([]);
    expect(value).toEqual(valid);
  });

  it('trim initialDiagnosis và treatmentPlan', () => {
    const { value } = validateCreate({
      ...valid,
      initialDiagnosis: '  Viêm ruột  ',
      treatmentPlan: '\n Truyền dịch \t',
    });
    expect(value.initialDiagnosis).toBe('Viêm ruột');
    expect(value.treatmentPlan).toBe('Truyền dịch');
  });

  it.each([undefined, null])('initialDiagnosis và treatmentPlan là tuỳ chọn (%s)', (empty) => {
    const { errors, value } = validateCreate({
      ...valid,
      initialDiagnosis: empty,
      treatmentPlan: empty,
    });
    expect(errors).toEqual([]);
    expect(value.initialDiagnosis).toBeUndefined();
    expect(value.treatmentPlan).toBeUndefined();
  });

  it('body mặc định là {} → báo lỗi 3 id bắt buộc', () => {
    const { errors } = validateCreate();
    expect(errors).toEqual(['petId không hợp lệ', 'orderId không hợp lệ', 'cageId không hợp lệ']);
  });

  it.each(['petId', 'orderId', 'cageId'])('báo lỗi khi %s thiếu', (field) => {
    const body = { ...valid };
    delete body[field];
    expect(validateCreate(body).errors).toEqual([`${field} không hợp lệ`]);
  });

  it.each(['petId', 'orderId', 'cageId'])('báo lỗi khi %s không phải ObjectId', (field) => {
    expect(validateCreate({ ...valid, [field]: 'abc' }).errors).toEqual([`${field} không hợp lệ`]);
    expect(validateCreate({ ...valid, [field]: 123 }).errors).toEqual([`${field} không hợp lệ`]);
  });

  it('gom tất cả lỗi, không dừng ở lỗi đầu tiên', () => {
    const { errors } = validateCreate({ petId: 'x', orderId: 'y', cageId: 'z' });
    expect(errors).toHaveLength(3);
  });

  it('không cắt chuỗi rỗng thành undefined (giữ nguyên chuỗi rỗng sau trim)', () => {
    const { value } = validateCreate({ ...valid, initialDiagnosis: '   ' });
    expect(value.initialDiagnosis).toBe('');
  });

  // BUG: `initialDiagnosis?.trim()` chỉ bảo vệ null/undefined, nên với số/object sẽ ném
  // TypeError ("trim is not a function") thay vì trả về lỗi validation như đã định.
  // Khi đã sửa (vd. `typeof x === 'string' ? x.trim() : undefined`), test.failing này sẽ
  // tự báo fail → đổi `it.failing` thành `it` để giữ làm test hồi quy.
  describe('giá trị không phải chuỗi', () => {
    it.failing('initialDiagnosis là số → trả về lỗi thay vì ném exception', () => {
      const { errors } = validateCreate({ ...valid, initialDiagnosis: 123 });
      expect(errors).toContain('initialDiagnosis phải là chuỗi');
    });

    it.failing('treatmentPlan là object → trả về lỗi thay vì ném exception', () => {
      const { errors } = validateCreate({ ...valid, treatmentPlan: { a: 1 } });
      expect(errors).toContain('treatmentPlan phải là chuỗi');
    });
  });
});

// ---------------------------------------------------------------- validateListQuery

describe('validateListQuery', () => {
  it('query rỗng → giá trị mặc định', () => {
    expect(validateListQuery()).toEqual({
      errors: [],
      value: {
        status: undefined,
        petId: undefined,
        attendingVetId: undefined,
        mine: false,
        page: 1,
        limit: 20,
      },
    });
  });

  it('hợp lệ → truyền nguyên giá trị và ép kiểu page/limit', () => {
    const { errors, value } = validateListQuery({
      status: 'Admitted',
      petId: ID_1,
      attendingVetId: ID_2,
      mine: 'true',
      page: '3',
      limit: '50',
    });
    expect(errors).toEqual([]);
    expect(value).toEqual({
      status: 'Admitted',
      petId: ID_1,
      attendingVetId: ID_2,
      mine: true,
      page: 3,
      limit: 50,
    });
  });

  describe('status', () => {
    it.each(['Admitted', 'Discharged'])('chấp nhận %s', (status) => {
      expect(validateListQuery({ status }).errors).toEqual([]);
    });

    it.each(['admitted', 'Cancelled', '', 'DISCHARGED'])('từ chối "%s"', (status) => {
      expect(validateListQuery({ status }).errors).toEqual(['status không hợp lệ']);
    });
  });

  it('báo lỗi petId và attendingVetId không hợp lệ', () => {
    const { errors } = validateListQuery({ petId: 'abc', attendingVetId: 'xyz' });
    expect(errors).toEqual(['petId không hợp lệ', 'attendingVetId không hợp lệ']);
  });

  it('gom nhiều lỗi cùng lúc', () => {
    const { errors } = validateListQuery({ status: 'x', petId: 'y', attendingVetId: 'z' });
    expect(errors).toHaveLength(3);
  });

  describe('mine', () => {
    it('chỉ "true" mới là true', () => {
      expect(validateListQuery({ mine: 'true' }).value.mine).toBe(true);
    });

    it.each(['false', '1', 'TRUE', 'yes', '', true, 1])('%p → false', (mine) => {
      expect(validateListQuery({ mine }).value.mine).toBe(false);
    });
  });

  describe('page', () => {
    it.each([
      ['1', 1],
      ['7', 7],
      ['2.9', 2],
      ['0', 1],
      ['-5', 1],
      ['abc', 1],
      ['', 1],
      [undefined, 1],
    ])('page=%p → %p', (page, expected) => {
      expect(validateListQuery({ page }).value.page).toBe(expected);
    });
  });

  describe('limit', () => {
    it.each([
      ['10', 10],
      ['100', 100],
      ['101', 100],
      ['5000', 100],
      ['1', 1],
      ['0', 20], // 0 là falsy → rơi về mặc định 20
      ['-5', 1], // âm → kẹp về tối thiểu 1
      ['abc', 20],
      ['', 20],
      [undefined, 20],
    ])('limit=%p → %p', (limit, expected) => {
      expect(validateListQuery({ limit }).value.limit).toBe(expected);
    });
  });
});

// ---------------------------------------------------------------- validateCreateLog

describe('validateCreateLog', () => {
  const DATE_ERR = 'date phải có định dạng YYYY-MM-DD và là ngày hợp lệ';
  const NEED_ONE = 'Cần nhập ít nhất observations hoặc notes';

  it('hợp lệ → không lỗi, value được trim', () => {
    const { errors, value } = validateCreateLog({
      date: '2026-12-11',
      observations: '  Ăn uống tốt  ',
      notes: ' Theo dõi thêm ',
    });
    expect(errors).toEqual([]);
    expect(value).toEqual({
      date: '2026-12-11',
      observations: 'Ăn uống tốt',
      notes: 'Theo dõi thêm',
    });
  });

  it('chỉ cần observations', () => {
    const { errors, value } = validateCreateLog({ observations: 'ổn' });
    expect(errors).toEqual([]);
    expect(value).toEqual({ date: undefined, observations: 'ổn', notes: undefined });
  });

  it('chỉ cần notes', () => {
    const { errors, value } = validateCreateLog({ notes: 'ghi chú' });
    expect(errors).toEqual([]);
    expect(value).toEqual({ date: undefined, observations: undefined, notes: 'ghi chú' });
  });

  describe('yêu cầu ít nhất observations hoặc notes', () => {
    it('body mặc định → lỗi', () => {
      expect(validateCreateLog().errors).toEqual([NEED_ONE]);
    });

    it.each([
      ['cả hai thiếu', {}],
      ['cả hai null', { observations: null, notes: null }],
      ['cả hai rỗng', { observations: '', notes: '' }],
      ['cả hai chỉ có khoảng trắng', { observations: '   ', notes: '\n\t' }],
    ])('%s → lỗi', (_label, body) => {
      expect(validateCreateLog(body).errors).toEqual([NEED_ONE]);
    });

    it('chuỗi rỗng sau trim được chuyển thành undefined trong value', () => {
      const { value } = validateCreateLog({ observations: 'ổn', notes: '   ' });
      expect(value.notes).toBeUndefined();
    });

    it('không thêm lỗi "ít nhất một" khi đã có lỗi khác', () => {
      const { errors } = validateCreateLog({ date: 'bad' });
      expect(errors).toEqual([DATE_ERR]);
    });
  });

  describe('date', () => {
    it.each([undefined, null])('tuỳ chọn khi là %p', (date) => {
      const { errors, value } = validateCreateLog({ date, observations: 'ổn' });
      expect(errors).toEqual([]);
      expect(value.date).toBeUndefined();
    });

    it.each([
      '2026-12-11',
      '2024-02-29', // năm nhuận
      '2026-01-31',
      '2026-12-31',
    ])('chấp nhận %s', (date) => {
      expect(validateCreateLog({ date, observations: 'ổn' }).errors).toEqual([]);
    });

    it.each([
      ['sai định dạng', '11/12/2026'],
      ['thiếu số 0 đầu', '2026-1-5'],
      ['có giờ', '2026-12-11T10:00:00Z'],
      ['khoảng trắng thừa', ' 2026-12-11'],
      ['ngày 30/2', '2026-02-30'],
      ['29/2 năm không nhuận', '2026-02-29'],
      ['tháng 13', '2026-13-01'],
      ['tháng 0', '2026-00-10'],
      ['ngày 0', '2026-12-00'],
      ['ngày 32', '2026-12-32'],
      ['31/4', '2026-04-31'],
      ['chuỗi rỗng', ''],
      ['số', 20261211],
      ['object', {}],
    ])('từ chối %s', (_label, date) => {
      expect(validateCreateLog({ date, observations: 'ổn' }).errors).toEqual([DATE_ERR]);
    });
  });

  describe.each(['observations', 'notes'])('%s', (field) => {
    const other = field === 'observations' ? 'notes' : 'observations';

    it.each([
      ['số', 123],
      ['boolean', true],
      ['object', { a: 1 }],
      ['mảng', ['a']],
    ])(`từ chối ${field} là %s`, (_label, v) => {
      const { errors } = validateCreateLog({ [field]: v, [other]: 'ổn' });
      expect(errors).toEqual([`${field} phải là chuỗi`]);
    });

    it('chấp nhận đúng 2000 ký tự', () => {
      const { errors } = validateCreateLog({ [field]: 'a'.repeat(2000) });
      expect(errors).toEqual([]);
    });

    it('từ chối 2001 ký tự', () => {
      const { errors } = validateCreateLog({ [field]: 'a'.repeat(2001) });
      expect(errors).toEqual([`${field} không được vượt quá 2000 ký tự`]);
    });

    it('đếm độ dài sau khi trim', () => {
      const padded = `   ${'a'.repeat(2000)}   `;
      expect(validateCreateLog({ [field]: padded }).errors).toEqual([]);
    });
  });

  it('gom lỗi của nhiều trường', () => {
    const { errors } = validateCreateLog({ date: 'bad', observations: 5, notes: 'a'.repeat(2001) });
    expect(errors).toEqual([
      DATE_ERR,
      'observations phải là chuỗi',
      'notes không được vượt quá 2000 ký tự',
    ]);
  });

  describe('ảnh đính kèm (tối đa 10 ảnh)', () => {
    const validJpegFile = {
      mimetype: 'image/jpeg',
      size: 1024,
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    };

    it('chấp nhận chỉ gửi ảnh hợp lệ (không bắt buộc text)', () => {
      const { errors } = validateCreateLog({}, [validJpegFile]);
      expect(errors).toEqual([]);
    });

    it('từ chối khi gửi quá 10 ảnh', () => {
      const files = Array.from({ length: 11 }, () => validJpegFile);
      expect(validateCreateLog({ observations: 'ổn' }, files).errors).toEqual([
        'Chỉ được tải lên tối đa 10 ảnh nhật ký nội trú',
      ]);
    });

    it('từ chối tệp giả mạo chữ ký ảnh hoặc sai MIME', () => {
      const fakeFile = {
        mimetype: 'image/jpeg',
        size: 1024,
        buffer: Buffer.from('not-an-image'),
      };
      expect(validateCreateLog({ observations: 'ổn' }, [fakeFile]).errors).toEqual([
        'Mỗi ảnh nhật ký nội trú chỉ chấp nhận định dạng JPG, PNG hoặc WebP và tối đa 5MB',
      ]);
    });
  });
});

// ---------------------------------------------------------------- validateLogQuery

describe('validateLogQuery', () => {
  const msg = (name) => `${name} phải có định dạng YYYY-MM-DD và là ngày hợp lệ`;

  it('query rỗng (hoặc mặc định) → hợp lệ', () => {
    expect(validateLogQuery()).toEqual({
      errors: [],
      value: { date: undefined, from: undefined, to: undefined },
    });
    expect(validateLogQuery({}).errors).toEqual([]);
  });

  it('truyền nguyên date/from/to khi hợp lệ', () => {
    const query = { date: '2026-12-10', from: '2026-12-01', to: '2026-12-31' };
    expect(validateLogQuery(query)).toEqual({ errors: [], value: query });
  });

  it.each(['date', 'from', 'to'])('báo lỗi %s sai định dạng', (name) => {
    expect(validateLogQuery({ [name]: '10-12-2026' }).errors).toEqual([msg(name)]);
  });

  it.each(['date', 'from', 'to'])('báo lỗi %s là ngày không có thật', (name) => {
    expect(validateLogQuery({ [name]: '2026-02-30' }).errors).toEqual([msg(name)]);
  });

  it('chuỗi rỗng bị coi là không hợp lệ (khác undefined)', () => {
    expect(validateLogQuery({ date: '' }).errors).toEqual([msg('date')]);
  });

  it('gom lỗi của cả ba trường', () => {
    const { errors } = validateLogQuery({ date: 'a', from: 'b', to: 'c' });
    expect(errors).toEqual([msg('date'), msg('from'), msg('to')]);
  });

  describe('from/to', () => {
    it('from sau to → lỗi', () => {
      expect(validateLogQuery({ from: '2026-12-11', to: '2026-12-10' }).errors).toEqual([
        'from không được sau to',
      ]);
    });

    it('from bằng to → hợp lệ', () => {
      expect(validateLogQuery({ from: '2026-12-10', to: '2026-12-10' }).errors).toEqual([]);
    });

    it('from trước to → hợp lệ', () => {
      expect(validateLogQuery({ from: '2026-12-01', to: '2026-12-10' }).errors).toEqual([]);
    });

    it('chỉ from hoặc chỉ to → không so sánh', () => {
      expect(validateLogQuery({ from: '2026-12-11' }).errors).toEqual([]);
      expect(validateLogQuery({ to: '2026-12-10' }).errors).toEqual([]);
    });

    it('so sánh qua tháng/năm đúng theo thứ tự chuỗi ISO', () => {
      expect(validateLogQuery({ from: '2026-11-30', to: '2027-01-01' }).errors).toEqual([]);
      expect(validateLogQuery({ from: '2027-01-01', to: '2026-11-30' }).errors).toEqual([
        'from không được sau to',
      ]);
    });

    it('không kiểm tra thứ tự khi đã có lỗi định dạng', () => {
      const { errors } = validateLogQuery({ date: 'bad', from: '2026-12-11', to: '2026-12-10' });
      expect(errors).toEqual([msg('date')]);
    });
  });
});

// ---------------------------------------------------------------- validateOwnerLogQuery

describe('validateOwnerLogQuery', () => {
  it('query rỗng → mặc định page=1, limit=20', () => {
    expect(validateOwnerLogQuery()).toEqual({
      errors: [],
      value: {
        date: undefined,
        from: undefined,
        to: undefined,
        recordId: undefined,
        page: 1,
        limit: 20,
      },
    });
  });

  it('hợp lệ → gộp date/from/to, recordId và phân trang', () => {
    const { errors, value } = validateOwnerLogQuery({
      from: '2026-12-01',
      to: '2026-12-31',
      recordId: ID_1,
      page: '2',
      limit: '10',
    });
    expect(errors).toEqual([]);
    expect(value).toEqual({
      date: undefined,
      from: '2026-12-01',
      to: '2026-12-31',
      recordId: ID_1,
      page: 2,
      limit: 10,
    });
  });

  it('dùng lại kiểm tra date/from/to của validateLogQuery', () => {
    expect(validateOwnerLogQuery({ date: 'bad' }).errors).toEqual([
      'date phải có định dạng YYYY-MM-DD và là ngày hợp lệ',
    ]);
    expect(validateOwnerLogQuery({ from: '2026-12-11', to: '2026-12-10' }).errors).toEqual([
      'from không được sau to',
    ]);
  });

  it('báo lỗi recordId không hợp lệ', () => {
    expect(validateOwnerLogQuery({ recordId: 'abc' }).errors).toEqual(['recordId không hợp lệ']);
  });

  it('recordId không truyền thì hợp lệ', () => {
    expect(validateOwnerLogQuery({}).errors).toEqual([]);
  });

  it('gom lỗi ngày và lỗi recordId, lỗi ngày đứng trước', () => {
    const { errors } = validateOwnerLogQuery({ date: 'bad', recordId: 'abc' });
    expect(errors).toEqual([
      'date phải có định dạng YYYY-MM-DD và là ngày hợp lệ',
      'recordId không hợp lệ',
    ]);
  });

  it.each([
    [{ page: '0', limit: '0' }, 1, 20],
    [{ page: '-3', limit: '-3' }, 1, 1],
    [{ page: 'abc', limit: 'abc' }, 1, 20],
    [{ page: '4', limit: '999' }, 4, 100],
  ])('chuẩn hoá phân trang %j → page=%p, limit=%p', (query, page, limit) => {
    const { value } = validateOwnerLogQuery(query);
    expect(value.page).toBe(page);
    expect(value.limit).toBe(limit);
  });
});