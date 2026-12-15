const { HttpError } = require('../utils/httpError');

const bad = (message) => new HttpError(400, 'VALIDATION_ERROR', message);

const SIGNATURE_MAX_BYTES = 150 * 1024;
const SIGNATURE_MAX_WIDTH = 1200;
const SIGNATURE_MAX_HEIGHT = 600;
const ATTACHMENT_MAX_COUNT = 3;
const ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const MAGIC = {
  'application/pdf': (b) => b.length > 4 && b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
};

function decodeBase64(text, field) {
  if (typeof text !== 'string' || text.length === 0 || text.length % 4 !== 0 || !BASE64.test(text)) throw bad(`${field} is not valid base64`);
  return Buffer.from(text, 'base64');
}

/**
 * A drawn signature: a PNG data URL, bounded in size and pixel dimensions (the printed form embeds it). Returns the
 * canonical data URL to store. Whether the person drew something meaningful is the person's act, not checkable here.
 */
function parseSignature(value, field) {
  if (typeof value !== 'string') throw bad(`${field} is required`);
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!m) throw bad(`${field} must be a PNG image`);
  const bytes = decodeBase64(m[1], field);
  if (bytes.length > SIGNATURE_MAX_BYTES) throw bad(`${field} is too large`);
  if (!MAGIC['image/png'](bytes) || bytes.length < 33) throw bad(`${field} is not a PNG image`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1 || width > SIGNATURE_MAX_WIDTH || height > SIGNATURE_MAX_HEIGHT) throw bad(`${field} has unsupported dimensions`);
  return value;
}

/** A file name safe to store and to put in a header: no path, no control characters, bounded. */
function cleanFileName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop();
  const kept = [...base].filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f && !'"<>|:*?'.includes(ch)).join('').trim();
  return kept.slice(0, 120) || 'attachment';
}

/** Up to three PDF/JPEG/PNG files, each ≤ 2 MB, verified by content (magic bytes), not by the declared type alone. */
function parseAttachments(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw bad('attachments must be a list');
  if (list.length > ATTACHMENT_MAX_COUNT) throw bad(`at most ${ATTACHMENT_MAX_COUNT} attachments`);
  return list.map((item, i) => {
    if (!item || typeof item !== 'object') throw bad(`attachment ${i + 1} is invalid`);
    const check = MAGIC[item.contentType];
    if (!check) throw bad(`attachment ${i + 1}: only PDF, JPEG or PNG files are accepted`);
    const content = decodeBase64(item.dataBase64, `attachment ${i + 1}`);
    if (content.length > ATTACHMENT_MAX_BYTES) throw bad(`attachment ${i + 1} is larger than 2 MB`);
    if (!check(content)) throw bad(`attachment ${i + 1} does not match its file type`);
    return { fileName: cleanFileName(item.fileName), contentType: item.contentType, sizeBytes: content.length, content };
  });
}

module.exports = { parseSignature, parseAttachments, cleanFileName, ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_BYTES };
