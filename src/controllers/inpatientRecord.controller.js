const service = require('../services/inpatientRecord.service');
const {
  validateCreate,
  validateListQuery,
  validateCreateLog,
  validateLogQuery,
  validateOwnerLogQuery,
  isId,
} = require('../validators/inpatientRecord.validator');

const handleError = (res, err) => {
  if (err instanceof service.ServiceError) {
    return res.status(err.status).json({ message: err.message });
  }
  console.error(err);
  return res.status(500).json({ message: 'Lỗi máy chủ' });
};

const create = async (req, res) => {
  const { errors, value } = validateCreate(req.body);
  if (errors.length) return res.status(400).json({ message: 'Dữ liệu không hợp lệ', errors });

  try {
    const record = await service.create(req.user.id, value);
    return res.status(201).json(record);
  } catch (err) {
    return handleError(res, err);
  }
};

const list = async (req, res) => {
  const { errors, value } = validateListQuery(req.query);
  if (errors.length) return res.status(400).json({ message: 'Dữ liệu không hợp lệ', errors });

  try {
    return res.json(await service.list(req.user.id, value));
  } catch (err) {
    return handleError(res, err);
  }
};

const getById = async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ message: 'id không hợp lệ' });

  try {
    return res.json(await service.getById(req.params.id));
  } catch (err) {
    return handleError(res, err);
  }
};

const collectUploadedImages = (req) => {
  if (!req.files || typeof req.files !== 'object') return [];
  const list = [];
  if (Array.isArray(req.files.images)) list.push(...req.files.images);
  if (Array.isArray(req.files.image)) list.push(...req.files.image);
  return list;
};

const createLog = async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ message: 'id không hợp lệ' });
  const files = collectUploadedImages(req);
  const { errors, value } = validateCreateLog(req.body || {}, files);
  if (errors.length) return res.status(400).json({ message: 'Dữ liệu không hợp lệ', errors });

  try {
    const log = await service.createLog(req.params.id, req.user.id, value, files);
    return res.status(201).json(log);
  } catch (err) {
    return handleError(res, err);
  }
};

const listLogs = async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ message: 'id không hợp lệ' });
  const { errors, value } = validateLogQuery(req.query);
  if (errors.length) return res.status(400).json({ message: 'Dữ liệu không hợp lệ', errors });

  try {
    return res.json(await service.listLogs(req.params.id, value));
  } catch (err) {
    return handleError(res, err);
  }
};

// Chủ thú cưng xem nhật ký nội trú của thú cưng của mình
const listMyPetLogs = async (req, res) => {
  if (!isId(req.params.petId)) return res.status(400).json({ message: 'petId không hợp lệ' });
  const { errors, value } = validateOwnerLogQuery(req.query);
  if (errors.length) return res.status(400).json({ message: 'Dữ liệu không hợp lệ', errors });

  try {
    return res.json(await service.listLogsForOwner(req.user.id, req.params.petId, value));
  } catch (err) {
    return handleError(res, err);
  }
};

const discharge = async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ message: 'id không hợp lệ' });

  try {
    return res.json(await service.discharge(req.params.id));
  } catch (err) {
    return handleError(res, err);
  }
};

module.exports = { create, list, getById, createLog, listLogs, listMyPetLogs, discharge };