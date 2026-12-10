const { checkReadiness } = require("../service/healthCheck.service");
const { getWorkerHealth } = require("../service/workerHealth.service");
//Kiểm tra process Node.js có còn chạy hay không.
module.exports.live = (_req, res) =>
  res.status(200).json({
    status: "ok",
  });
//Kiểm tra backend đã sẵn sàng nhận request thực tế chưa.
module.exports.ready = async (_req, res) => {
  const result = await checkReadiness();
  return res.status(result.ready ? 200 : 503).json({
    status: result.ready ? "ready" : "not_ready",
    checks: result.checks,
    workers: getWorkerHealth(),
  });
};
