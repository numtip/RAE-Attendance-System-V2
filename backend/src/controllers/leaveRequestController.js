const { success } = require('../utils/response');
const { asyncRoute } = require('../utils/asyncRoute');

/** RFC 5987 so a Thai file name survives the header. */
const disposition = (kind, name) => `${kind}; filename="download"; filename*=UTF-8''${encodeURIComponent(name)}`;

function send(res, file, kind) {
  const bytes = file.content || file.buffer;
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', disposition(kind, file.fileName || file.filename));
  res.setHeader('Content-Length', String(bytes.length));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(bytes);
}

function createLeaveRequestController(service) {
  return {
    submit: asyncRoute(async (req, res) => success(res, await service.submit(req.auth, req.body), 'ส่งใบลาแล้ว', 201)),
    mine: asyncRoute(async (req, res) => success(res, await service.mine(req.auth), 'ใบลาของฉัน')),
    inbox: asyncRoute(async (req, res) => success(res, await service.inbox(req.auth, req.query), 'ใบลาที่รอพิจารณา')),
    decide: asyncRoute(async (req, res) => success(res, await service.decide(req.auth, req.params.requestUid, req.body), 'บันทึกผลการพิจารณาแล้ว')),
    myCommittee: asyncRoute(async (req, res) => success(res, await service.myCommittee(req.auth), 'คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ')),
    committees: asyncRoute(async (req, res) => success(res, await service.committees(req.auth), 'คณะกรรมการผู้อนุญาตทุกกอง')),
    saveCommittee: asyncRoute(async (req, res) => success(res, await service.saveCommittee(req.auth, req.params.unitCode, req.body), 'บันทึกคณะกรรมการแล้ว')),
    cancel: asyncRoute(async (req, res) => success(res, await service.cancel(req.auth, req.params.requestUid), 'ยกเลิกใบลาแล้ว')),
    attachment: asyncRoute(async (req, res) => send(res, await service.attachment(req.auth, req.params.requestUid, req.params.attachmentUid), 'attachment')),
    form: asyncRoute(async (req, res) => send(res, await service.form(req.auth, req.params.requestUid), 'inline')),
  };
}

module.exports = { createLeaveRequestController };
