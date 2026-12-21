/**
 * Rule Engine tất định đối chiếu yêu cầu đánh giá AI với Knowledge Base thú y (UC-14, BR-20).
 * Kết quả dùng để nhúng tri thức vào prompt và làm lưới an toàn CHỈ NÂNG mức khẩn cấp.
 */
const knowledgeBase = require('../data/veterinaryKnowledgeBase.json');

const URGENCY_RANK = { Routine: 1, Monitor: 2, Urgent: 3 };
const DEFAULT_SOURCE_IDS = ['MSD_VET_MANUAL', 'WSAVA_GUIDELINES'];
const FALLBACK_CONTRAINDICATION =
  'Không tự ý cho thú cưng dùng thuốc của người hoặc tự gây nôn khi chưa có chỉ định của bác sĩ thú y.';

const toArray = (value) => {
  if (value === undefined || value === null || value === '') return [];
  return Array.isArray(value) ? value : [value];
};

/** Chữ thường + bỏ dấu tiếng Việt. */
const removeDiacritics = (text) =>
  String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');

const tokenize = (text) =>
  String(text || '')
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);

/** Tách thành từng câu để từ khóa không khớp vắt qua hai câu / hai triệu chứng. */
const toSegments = (texts) =>
  texts
    .flatMap((text) => String(text || '').split(/[.!?;\n]+/))
    .map(tokenize)
    .filter((tokens) => tokens.length > 0);

const NEGATION_WORDS = new Set(['không', 'khong', 'chưa', 'chua', 'chẳng', 'chang', 'ko', 'đừng', 'dung']);
const NEGATION_BRIDGE_WORDS = new Set(['bị', 'bi', 'có', 'co', 'thấy', 'thay', 'hề', 'he']);

/**
 * Một từ khớp khi giống hệt từ khóa, hoặc khi chủ nuôi gõ KHÔNG DẤU và giống bản bỏ dấu của từ khóa.
 * Không bỏ dấu từ đã gõ có dấu, tránh nhầm "bị tiêu" với "bí tiểu", "nhỏ" với "nho", "tôi" với "toi".
 */
const isSameWord = (typed, expected) =>
  typed === expected ||
  (typed === removeDiacritics(typed) && typed === removeDiacritics(expected));

/** Kiểm tra ngay trước vị trí khớp từ khóa có từ phủ định ("không khó thở", "không bị co giật"...) hay không. */
const isPrecededByNegation = (tokens, start) => {
  if (start <= 0) return false;
  const prev1 = tokens[start - 1];
  if (NEGATION_WORDS.has(prev1)) return true;
  if (start >= 2 && NEGATION_BRIDGE_WORDS.has(prev1) && NEGATION_WORDS.has(tokens[start - 2])) {
    return true;
  }
  return false;
};

/** Loại bỏ tên thú cưng khỏi câu mô tả trước khi quét từ khóa (tránh tên như "Cà Phê" bị bắt nhầm thành ngộ độc). */
const stripPetNameFromText = (text, petName) => {
  const cleanName = String(petName || '').trim();
  if (cleanName.length < 2) return String(text || '');
  const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(text || '').replace(new RegExp(escaped, 'giu'), ' ');
};

/** So khớp theo cụm từ nguyên vẹn (không khớp một phần bên trong từ và bỏ qua trường hợp phủ định). */
const matchesAny = (segments, keywords) =>
  toArray(keywords).some((keyword) => {
    const words = tokenize(keyword);
    if (words.length === 0) return false;
    const keywordStartsWithNegation = NEGATION_WORDS.has(words[0]);
    return segments.some((tokens) =>
      tokens.some((_, start) => {
        if (!keywordStartsWithNegation && isPrecededByNegation(tokens, start)) return false;
        return words.every(
          (word, i) => tokens[start + i] !== undefined && isSameWord(tokens[start + i], word)
        );
      })
    );
  });

/** Trả về 'Dog' | 'Cat' | null (null = chưa rõ, áp dụng toàn bộ rule để an toàn). */
const normalizeSpecies = (species) => {
  const value = String(species || '').trim().normalize('NFC').toLowerCase();
  if (['dog', 'chó'].includes(value)) return 'Dog';
  if (['cat', 'mèo'].includes(value)) return 'Cat';
  return null;
};

const appliesToSpecies = (item, species) => {
  const allowed = toArray(item.species);
  if (!species || allowed.length === 0) return true;
  return allowed.some((value) => normalizeSpecies(value) === species);
};

/** Lấy mã triệu chứng của guideline, ví dụ "vomiting" hoặc "SYM_VOMITING" -> "vomiting". */
const getSymptomCode = (guideline, key) =>
  String(
    guideline.symptom || guideline.symptomCode || guideline.symptomKey || guideline.code || guideline.id || key
  )
    .trim()
    .toLowerCase()
    .replace(/^(symptom|sym|sg|guide|guideline)_/, '');

const uniqueStrings = (values) => [
  ...new Set(values.map((value) => String(value || '').trim()).filter(Boolean)),
];

const buildReferences = (sourceIds, kb) => {
  const registry = kb.sourcesRegistry || kb.metadata?.sourcesRegistry || {};
  const findSource = (sourceId) =>
    Array.isArray(registry)
      ? registry.find((source) => (source.sourceId || source.id) === sourceId)
      : registry[sourceId];

  return uniqueStrings(sourceIds)
    .map((sourceId) => {
      const source = findSource(sourceId);
      if (!source) return null;
      const organization = source.organization || source.name;
      const url = source.url;
      // Schema AiAssessment bắt buộc đủ các trường này, bỏ qua nguồn thiếu dữ liệu
      if (!organization || !url) return null;
      return { sourceId, organization, title: source.title || source.documentTitle || organization, url };
    })
    .filter(Boolean);
};

const evaluateClinicalKnowledgeBase = (
  { petSnapshot = {}, symptoms = [], description = '', clinicContext = {} } = {},
  kb = knowledgeBase
) => {
  const species = normalizeSpecies(petSnapshot.species);
  const sanitizedDescription = stripPetNameFromText(description, petSnapshot.name);
  const segments = toSegments([sanitizedDescription, ...toArray(symptoms)]);

  let minRequiredUrgency = 'Routine';
  const raiseTo = (urgency) => {
    if (URGENCY_RANK[urgency] > URGENCY_RANK[minRequiredUrgency]) {
      minRequiredUrgency = urgency;
    }
  };

  const matchByKeywords = (items) =>
    toArray(items).filter(
      (item) => appliesToSpecies(item, species) && matchesAny(segments, item.keywords)
    );

  const matchedRedFlags = matchByKeywords(kb.redFlags);
  if (matchedRedFlags.length > 0) raiseTo('Urgent');

  const matchedToxins = matchByKeywords(kb.toxins);
  for (const toxin of matchedToxins) {
    raiseTo(toxin.minUrgency || 'Urgent');
    if (matchesAny(segments, toxin.escalateToUrgentKeywords)) raiseTo('Urgent');
  }

  const selectedSymptoms = new Set(
    toArray(symptoms).map((symptom) => String(symptom).trim().toLowerCase())
  );
  const rawGuidelines = kb.symptomGuidelines || [];
  const matchedGuidelines = Object.entries(rawGuidelines)
    .filter(
      ([key, guideline]) =>
        selectedSymptoms.has(getSymptomCode(guideline, key)) && appliesToSpecies(guideline, species)
    )
    .map(([, guideline]) => guideline);

  for (const guideline of matchedGuidelines) {
    raiseTo(guideline.defaultMinUrgency);
    if (matchesAny(segments, guideline.monitorKeywords)) raiseTo('Monitor');
    if (matchesAny(segments, guideline.urgentKeywords)) raiseTo('Urgent');
  }

  if (clinicContext?.summaryStats?.hasActiveInpatient === true) raiseTo('Monitor');

  const dangerMatches = [...matchedRedFlags, ...matchedToxins];
  const allMatches = [...dangerMatches, ...matchedGuidelines];

  const mandatoryRedFlags = uniqueStrings(
    dangerMatches.map((item) => item.title || item.name || item.clinicalSummary)
  );

  let mandatoryContraindications = uniqueStrings(
    allMatches.flatMap((item) => toArray(item.contraindication))
  );
  if (allMatches.length > 0 && mandatoryContraindications.length === 0) {
    const globalItems = toArray(kb.globalContraindications).map((item) =>
      typeof item === 'string' ? item : item.text || item.contraindication || item.description
    );
    mandatoryContraindications = uniqueStrings(globalItems);
    if (mandatoryContraindications.length === 0) {
      mandatoryContraindications = [FALLBACK_CONTRAINDICATION];
    }
  }

  let references = buildReferences(allMatches.flatMap((item) => toArray(item.sourceIds)), kb);
  if (references.length === 0) references = buildReferences(DEFAULT_SOURCE_IDS, kb);

  return {
    minRequiredUrgency,
    matchedRedFlags,
    matchedToxins,
    matchedGuidelines,
    mandatoryRedFlags,
    mandatoryContraindications,
    references,
  };
};

module.exports = {
  URGENCY_RANK,
  removeDiacritics,
  evaluateClinicalKnowledgeBase,
};