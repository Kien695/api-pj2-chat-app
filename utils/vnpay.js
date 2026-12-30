const { createHmac, timingSafeEqual } = require("node:crypto");

const readVnpayConfig = () => {
  const {
    VNP_TMN_CODE: tmnCode,
    VNP_HASH_SECRET: hashSecret,
    VNP_URL: paymentUrl,
    VNP_RETURN_URL: returnUrl,
    VNP_QUERY_URL: queryUrl,
    VNP_QUERY_IP: queryIp = "127.0.0.1",
  } = process.env;
  if (!tmnCode || !hashSecret || !paymentUrl || !returnUrl) return null;
  const paymentEndpoint = new URL(paymentUrl);
  const returnEndpoint = new URL(returnUrl);
  const sandbox = paymentEndpoint.origin === "https://sandbox.vnpayment.vn";
  return {
    tmnCode, hashSecret, paymentUrl, returnUrl, queryIp,
    allowSignedReturn: process.env.NODE_ENV === "development" && sandbox &&
      ["http:", "https:"].includes(returnEndpoint.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(returnEndpoint.hostname),
    queryUrl: queryUrl || (
      sandbox
        ? "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction"
        : null
    ),
  };
};

const encode = (value) => encodeURIComponent(value).replace(/%20/g, "+");

// VNPay PAY 2.1.0 ký query đã mã hóa theo thứ tự tên tham số.
const serializeVnpayParams = (params) => Object.keys(params)
  .sort()
  .map((key) => `${encode(key)}=${encode(params[key])}`)
  .join("&");

const signVnpayData = (data, secret) =>
  createHmac("sha512", secret).update(data).digest("hex");

const signVnpayParams = (params, secret) =>
  signVnpayData(serializeVnpayParams(params), secret);

function verifyVnpayHash(hash, expected) {
  return typeof hash === "string" && /^[0-9a-f]{128}$/i.test(hash)
    && timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(expected, "hex"));
}

function verifyVnpayQuery(query, secret) {
  const { vnp_SecureHash: hash, vnp_SecureHashType: _hashType, ...fields } = query;
  if (typeof hash !== "string" || !/^[0-9a-f]{128}$/i.test(hash)) return null;

  const params = Object.fromEntries(
    Object.entries(fields).filter(([key]) => key.startsWith("vnp_")),
  );
  // Từ chối tham số lặp hoặc lồng nhau để dữ liệu xác minh và xử lý luôn đồng nhất.
  if (Object.values(params).some((value) => typeof value !== "string")) return null;
  return verifyVnpayHash(hash, signVnpayParams(params, secret)) ? params : null;
}

function formatVnpayDate(date) {
  const gmtPlus7 = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return gmtPlus7.toISOString().slice(0, 19).replace(/\D/g, "");
}

module.exports = {
  formatVnpayDate,
  readVnpayConfig,
  serializeVnpayParams,
  signVnpayData,
  signVnpayParams,
  verifyVnpayHash,
  verifyVnpayQuery,
};
