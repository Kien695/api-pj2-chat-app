const { randomBytes } = require("node:crypto");
const { isIP } = require("node:net");
const { formatVnpayDate, signVnpayData, verifyVnpayHash } = require("../utils/vnpay");

const responseFields = [
  "vnp_ResponseId", "vnp_Command", "vnp_ResponseCode", "vnp_Message",
  "vnp_TmnCode", "vnp_TxnRef", "vnp_Amount", "vnp_BankCode",
  "vnp_PayDate", "vnp_TransactionNo", "vnp_TransactionType",
  "vnp_TransactionStatus", "vnp_OrderInfo",
];

const promotionFields = ["vnp_PromotionCode", "vnp_PromotionAmount"];

function originalTransactionDate(payment) {
  if (payment.vnpCreateDate) return payment.vnpCreateDate;
  // Mã đơn cũ chứa đúng timestamp đã dùng để lập vnp_CreateDate.
  const timestamp = /^[0-9a-f]{24}(\d{13})[0-9a-f]{16}$/.exec(payment.txnRef)?.[1];
  return formatVnpayDate(timestamp ? new Date(Number(timestamp)) : payment.createdAt);
}

function verifyQueryResponse(result, secret) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const fields = [...responseFields, ...promotionFields];
  if (fields.some((key) => {
    const value = result[key];
    return value != null && typeof value !== "string" && !Number.isSafeInteger(value);
  })) return false;

  const verifyFields = (keys) => verifyVnpayHash(
    result.vnp_SecureHash,
    signVnpayData(keys.map((key) => result[key] ?? "").join("|"), secret),
  );

  // Đặc tả cũ không có hai trường khuyến mại. Chỉ chấp nhận khi chúng thực sự vắng mặt.
  return verifyFields(fields) ||
    (promotionFields.every((key) => result[key] == null) && verifyFields(responseFields));
}

async function queryVnpayPayment(payment, config, transactionNo) {
  const url = new URL(config.queryUrl);
  if (url.protocol !== "https:" || url.username || url.password || !isIP(config.queryIp)) {
    throw new Error("Invalid VNPay QueryDr configuration");
  }
  const body = {
    vnp_RequestId: randomBytes(16).toString("hex"),
    vnp_Version: "2.1.0",
    vnp_Command: "querydr",
    vnp_TmnCode: config.tmnCode,
    vnp_TxnRef: payment.txnRef,
    vnp_TransactionDate: originalTransactionDate(payment),
    vnp_CreateDate: formatVnpayDate(new Date()),
    vnp_IpAddr: config.queryIp,
    vnp_OrderInfo: `Truy van don hang ${payment.txnRef}`,
  };
  // QueryDr ký các giá trị theo thứ tự cố định và gửi JSON qua HTTPS.
  body.vnp_SecureHash = signVnpayData(Object.values(body).join("|"), config.hashSecret);
  // Mã giao dịch từ Return URL đã xác minh, nằm ngoài chuỗi ký QueryDr.
  if (transactionNo) body.vnp_TransactionNo = transactionNo;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("VNPay QueryDr HTTP error");
  const result = await response.json();
  if (!verifyQueryResponse(result, config.hashSecret)) {
    const error = new Error("Invalid VNPay QueryDr response signature");
    // Mã lỗi chỉ giúp tra log. Phản hồi thiếu chữ ký không được dùng để cập nhật đơn.
    error.code = /^\d{2}$/.test(result?.vnp_ResponseCode ?? "")
      ? `VNPAY_UNSIGNED_${result.vnp_ResponseCode}`
      : "VNPAY_INVALID_SIGNATURE";
    throw error;
  }
  return result;
}

module.exports = { queryVnpayPayment };
