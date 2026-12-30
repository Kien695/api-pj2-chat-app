const { getIO } = require("../socket");
const Payment = require("../model/payment.model");
const User = require("../model/user.model");
const { writeLog } = require("../utils/structuredLogger");
const { readVnpayConfig, verifyVnpayQuery } = require("../utils/vnpay");
const {
  createVnpayPayment,
  hasTransactionNo,
  isPaidPayment,
  isVnpayPaymentSuccessful,
  reconcileVnpayPayment,
  settleVerifiedPayment,
} = require("../service/vnpayPayment.service");

function notifyUpgrade(result) {
  if (!result?.upgrade) return;
  const { userId, plan } = result.upgrade;
  try {
    getIO().to(userId).emit("SERVER_AI_PLUS_UPGRADED", {
      ...plan,
      message: "Bạn đã nâng cấp gói AI Plus thành công.",
    });
  } catch (error) {
    writeLog("error", "vnpay_upgrade_notification_failed", { userId, error });
  }
}

async function createPaymentUrl(req, res) {
  const config = readVnpayConfig();
  if (!config) {
    return res.status(503).json({ success: false, message: "VNPay chưa được cấu hình" });
  }

  const payment = await createVnpayPayment({
    userId: res.locals.userId,
    ipAddress: req.ip || req.socket.remoteAddress,
    config,
  });
  return res.json({ success: true, ...payment });
}

async function handleIpn(req, res) {
  const reply = (RspCode, Message) => res.json({ RspCode, Message });
  const config = readVnpayConfig();
  if (!config) return reply("99", "Payment configuration unavailable");

  try {
    const params = verifyVnpayQuery(req.query, config.hashSecret);
    if (!params || params.vnp_TmnCode !== config.tmnCode) {
      return reply("97", "Invalid signature or merchant");
    }
    if (!params.vnp_TxnRef) return reply("01", "Order not found");
    if (!params.vnp_ResponseCode || !params.vnp_TransactionStatus) {
      return reply("99", "Missing transaction result");
    }

    const result = await settleVerifiedPayment(params);
    notifyUpgrade(result);
    return reply(result.code, result.message);
  } catch (error) {
    writeLog("error", "vnpay_ipn_failed", { error });
    return reply("99", "Unknown error");
  }
}

const validTxnRef = (value) => typeof value === "string" && /^[a-zA-Z0-9]{1,100}$/.test(value);

async function sendPaymentStatus(res, payment) {
  res.set("Cache-Control", "no-store");
  if (!payment) return res.status(404).json({ message: "Không tìm thấy giao dịch." });
  const paid = isPaidPayment(payment.status);
  const plan = paid ? await User.findById(payment.userId)
    .select("aiPlan aiPlusStartedAt aiPlusExpiredAt -_id")
    .lean() : undefined;
  return res.json({ status: paid ? "PAID" : payment.status, amountVnd: payment.amountVnd, plan });
}

async function getPaymentStatus(req, res) {
  const { txnRef } = req.params;
  if (!validTxnRef(txnRef)) {
    return res.status(400).json({ message: "Mã giao dịch không hợp lệ." });
  }

  // Trang quay về chỉ đọc đơn của người dùng đang đăng nhập.
  const payment = await Payment.findOne({ txnRef, userId: res.locals.userId }).lean();
  return sendPaymentStatus(res, payment);
}

async function reconcileOwnedPayment(res, { txnRef, config, returnedParams }) {
  if (!validTxnRef(txnRef)) {
    return res.status(400).json({ message: "Mã giao dịch không hợp lệ." });
  }
  const filter = { txnRef, userId: res.locals.userId };
  const payment = await Payment.findOne(filter).lean();
  if (!payment || (payment.vnpTmnCode && payment.vnpTmnCode !== config.tmnCode)) {
    return res.status(404).json({ message: "Không tìm thấy giao dịch." });
  }
  if (returnedParams && returnedParams.vnp_Amount !== String(payment.amountVnd * 100)) {
    return res.status(400).json({ message: "Số tiền trả về không khớp với đơn." });
  }
  if (payment.status !== "PENDING") return sendPaymentStatus(res, payment);

  // Khi test trên localhost, xác nhận từ Return URL đã kiểm chữ ký và đối chiếu đơn.
  if (returnedParams && config.allowSignedReturn) {
    const result = await settleVerifiedPayment(returnedParams, { userId: res.locals.userId });
    notifyUpgrade(result);
    return sendPaymentStatus(res, await Payment.findOne(filter).lean());
  }

  if (!config.queryUrl) {
    return res.status(503).json({ message: "Chưa cấu hình URL QueryDr của VNPay." });
  }
  const returnedTransactionNo = returnedParams && isVnpayPaymentSuccessful(returnedParams)
    ? returnedParams.vnp_TransactionNo : undefined;
  try {
    const result = await reconcileVnpayPayment(payment, config, returnedTransactionNo);
    notifyUpgrade(result);
  } catch (error) {
    writeLog("error", "vnpay_querydr_failed", { error });
    if (error.code === "VNPAY_UNSIGNED_99") {
      return res.status(502).json({
        code: "VNPAY_QUERYDR_UNAVAILABLE",
        amountVnd: payment.amountVnd,
        message: "VNPay Sandbox báo lỗi đối soát (mã 99). Đơn vẫn đang chờ xác nhận. Hãy kiểm tra lại đơn này sau.",
      });
    }
    return res.status(502).json({ message: "Chưa xác minh được với VNPay. Bạn có thể kiểm tra lại." });
  }
  return sendPaymentStatus(res, await Payment.findOne(filter).lean());
}

async function confirmVnpayReturn(req, res) {
  const config = readVnpayConfig();
  if (!config) return res.status(503).json({ message: "VNPay chưa được cấu hình." });
  const query = req.body?.returnQuery;
  if (typeof query !== "string" || query.length > 4096) {
    return res.status(400).json({ message: "Dữ liệu trả về của VNPay không hợp lệ." });
  }
  const entries = [...new URLSearchParams(query)].filter(([key]) => key.startsWith("vnp_"));
  const fields = Object.fromEntries(entries);
  const params = entries.length === Object.keys(fields).length
    ? verifyVnpayQuery(fields, config.hashSecret) : null;
  if (
    !params || params.vnp_TmnCode !== config.tmnCode ||
    !/^\d{2}$/.test(params.vnp_ResponseCode ?? "") ||
    !/^\d{2}$/.test(params.vnp_TransactionStatus ?? "") ||
    (isVnpayPaymentSuccessful(params) && !hasTransactionNo(params.vnp_TransactionNo))
  ) {
    return res.status(400).json({ message: "Kết quả trả về của VNPay không hợp lệ." });
  }
  return reconcileOwnedPayment(res, { txnRef: params.vnp_TxnRef, config, returnedParams: params });
}

async function reconcileOrder(req, res) {
  const config = readVnpayConfig();
  if (!config) return res.status(503).json({ message: "VNPay chưa được cấu hình." });
  return reconcileOwnedPayment(res, { txnRef: req.params.txnRef, config });
}

module.exports = { confirmVnpayReturn, createPaymentUrl, getPaymentStatus, handleIpn, reconcileOrder };
