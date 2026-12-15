const { success } = require('../utils/response');
const { asyncRoute } = require('../utils/asyncRoute');

function createLeaveRequestController(service) {
  return {
    submit: asyncRoute(async (req, res) => success(res, await service.submit(req.auth, req.body), 'ส่งใบลาแล้ว', 201)),
    mine: asyncRoute(async (req, res) => success(res, await service.mine(req.auth), 'ใบลาของฉัน')),
    inbox: asyncRoute(async (req, res) => success(res, await service.inbox(req.auth, req.query), 'ใบลาที่รอพิจารณา')),
    decide: asyncRoute(async (req, res) => success(res, await service.decide(req.auth, req.params.requestUid, req.body), 'บันทึกผลการพิจารณาแล้ว')),
    cancel: asyncRoute(async (req, res) => success(res, await service.cancel(req.auth, req.params.requestUid), 'ยกเลิกใบลาแล้ว')),
  };
}

module.exports = { createLeaveRequestController };
