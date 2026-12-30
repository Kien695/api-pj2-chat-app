const { randomBytes } = require("node:crypto");
const Payment = require("../model/payment.model");
const User = require("../model/user.model");
const runMongoTransaction = require("../utils/mongoTransaction");
const { queryVnpayPayment } = require("./vnpayQuery.service");
const {
  formatVnpayDate,
  serializeVnpayParams,
  signVnpayParams,
} = require("../utils/vnpay");

const amountVnd = 200_000;
const plusDurationMs = 30 * 24 * 60 * 60 * 1000;
const checkoutDurationMs = 15 * 60 * 1000;
const queryCooldownMs = 10_000;

const isPaidPayment = (status) => status === "PAID" || status === "SUCCESS";
const isVnpayPaymentSuccessful = (params) =>
  params.vnp_ResponseCode === "00" && params.vnp_TransactionStatus === "00";
const hasTransactionNo = (value) => /^\d{1,15}$/.test(String(value)) && Number(value) > 0;

async function createVnpayPayment({ userId, ipAddress, config }) {
  const now = new Date();
  const txnRef = `${userId}${now.getTime()}${randomBytes(8).toString("hex")}`;
  const params = {
    vnp_Version: "2.1.0",
    vnp_Command: "pay",
    vnp_TmnCode: config.tmnCode,
    vnp_Amount: amountVnd * 100,
    vnp_CurrCode: "VND",
    vnp_TxnRef: txnRef,
    vnp_OrderInfo: "Nang cap goi AI Plus 30 ngay",
    vnp_OrderType: "other",
    vnp_Locale: "vn",
    vnp_ReturnUrl: config.returnUrl,
    vnp_IpAddr: ipAddress.replace(/^::ffff:/i, ""),
    vnp_CreateDate: formatVnpayDate(now),
    vnp_ExpireDate: formatVnpayDate(new Date(now.getTime() + checkoutDurationMs)),
  };

  const url = new URL(config.paymentUrl);
  if (url.protocol !== "https:" || url.search || url.hash) {
    throw new Error("Invalid VNP_URL");
  }
  const query = serializeVnpayParams(params);
  const signature = signVnpayParams(params, config.hashSecret);
  await Payment.create({
    userId, txnRef, amountVnd,
    vnpTmnCode: params.vnp_TmnCode,
    vnpCreateDate: params.vnp_CreateDate,
  });
  return { txnRef, paymentUrl: `${url.href}?${query}&vnp_SecureHash=${signature}` };
}

async function settleVerifiedPayment(params, { userId } = {}) {
  return runMongoTransaction(async (session) => {
    const filter = { txnRef: params.vnp_TxnRef, ...(userId ? { userId } : {}) };
    const payment = await Payment.findOne(filter).session(session);
    if (!payment || (payment.vnpTmnCode && payment.vnpTmnCode !== params.vnp_TmnCode)) {
      return { code: "01", message: "Order not found" };
    }
    if (String(params.vnp_Amount) !== String(payment.amountVnd * 100)) {
      return { code: "04", message: "Invalid amount" };
    }
    if (payment.status !== "PENDING") {
      return { code: "02", message: "Order already confirmed" };
    }

    const paid = isVnpayPaymentSuccessful(params);
    if (paid && !hasTransactionNo(params.vnp_TransactionNo)) {
      return { code: "99", message: "Invalid transaction number" };
    }
    if (!paid && params.vnp_TransactionStatus !== "02") {
      return { code: "00", message: "Confirmation pending" };
    }

    const now = new Date();
    payment.status = paid ? "PAID" : "FAILED";
    payment.vnpTransactionNo = params.vnp_TransactionNo;
    payment.vnpResponseCode = params.vnp_ResponseCode;
    payment.vnpTransactionStatus = params.vnp_TransactionStatus;
    payment.processedAt = now;
    await payment.save({ session });

    const confirmed = { code: "00", message: "Confirm Success" };
    if (!paid) return confirmed;

    // Mỗi đơn gia hạn một lần và cộng thêm thời hạn nếu Plus vẫn còn hiệu lực.
    const current = await User.findById(payment.userId)
      .select("aiPlan aiPlusStartedAt aiPlusExpiredAt")
      .session(session)
      .lean();
    if (!current) throw new Error("VNPay payment user not found");
    const activePeriod = current.aiPlan === "PLUS" && current.aiPlusExpiredAt > now;
    const baseDate = activePeriod ? current.aiPlusExpiredAt : now;
    const plan = {
      aiPlan: "PLUS",
      aiPlusStartedAt: activePeriod ? current.aiPlusStartedAt ?? now : now,
      aiPlusExpiredAt: new Date(baseDate.getTime() + plusDurationMs),
    };
    const user = await User.updateOne({ _id: payment.userId }, { $set: plan }, { session });
    if (user.matchedCount !== 1) throw new Error("VNPay payment user not found");
    return { ...confirmed, upgrade: { userId: String(payment.userId), plan } };
  });
}

async function reconcileVnpayPayment(payment, config, returnedTransactionNo) {
  // Giới hạn một truy vấn cho mỗi đơn trong khoảng chờ, kể cả khi chạy nhiều instance.
  const now = new Date();
  const claimed = await Payment.updateOne(
    {
      _id: payment._id,
      status: "PENDING",
      $or: [
        { lastQueryAt: null },
        { lastQueryAt: { $lte: new Date(now.getTime() - queryCooldownMs) } },
      ],
    },
    { $set: { lastQueryAt: now } },
  );
  if (!claimed.matchedCount) return null;

  const result = await queryVnpayPayment(payment, config, returnedTransactionNo);
  if (["91", "94"].includes(result.vnp_ResponseCode)) return null;
  if (
    result.vnp_ResponseCode !== "00" ||
    result.vnp_Command !== "querydr" ||
    result.vnp_TransactionType !== "01" ||
    result.vnp_TmnCode !== config.tmnCode ||
    result.vnp_TxnRef !== payment.txnRef ||
    String(result.vnp_Amount) !== String(payment.amountVnd * 100)
  ) {
    throw new Error("VNPay QueryDr result does not match the payment");
  }
  if (isVnpayPaymentSuccessful(result)) {
    const transactionNo = String(result.vnp_TransactionNo);
    if (!hasTransactionNo(transactionNo) ||
      (returnedTransactionNo && returnedTransactionNo !== transactionNo)) {
      throw new Error("VNPay QueryDr transaction number does not match");
    }
  } else if (result.vnp_TransactionStatus !== "02") {
    // Các trạng thái đang xử lý hoặc cần đối soát vẫn có thể kiểm tra lại.
    return null;
  }
  return settleVerifiedPayment(result);
}

module.exports = {
  createVnpayPayment,
  hasTransactionNo,
  isPaidPayment,
  isVnpayPaymentSuccessful,
  reconcileVnpayPayment,
  settleVerifiedPayment,
};
