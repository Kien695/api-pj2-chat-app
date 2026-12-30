const User = require("../model/user.model");
const { writeLog } = require("../utils/structuredLogger");

const expirationEvent = "SERVER_AI_PLUS_EXPIRED";
const expirationMessage =
  "Gói AI Plus của bạn đã hết hạn, tài khoản đã chuyển về gói Miễn phí.";

async function downgradeExpiredAiPlus({ userId, now, io }) {
  // Điều kiện và cập nhật nằm trong cùng một thao tác để tránh hạ gói đã gia hạn.
  const expiredUser = await User.findOneAndUpdate(
    {
      ...(userId ? { _id: userId } : {}),
      aiPlan: "PLUS",
      aiPlusExpiredAt: { $lte: now },
    },
    { $set: { aiPlan: "FREE", aiPlusStartedAt: null, aiPlusExpiredAt: null } },
    { projection: { _id: 1 } },
  ).lean();

  if (!expiredUser) return false;

  // Chỉ tiến trình cập nhật thành công gửi thông báo đến phòng riêng của user.
  const id = String(expiredUser._id);
  const payload = { aiPlan: "FREE", message: expirationMessage };
  writeLog("info", "ai_plus_expired", { userId: id, ...payload });
  io.to(id).emit(expirationEvent, payload);
  return true;
}

module.exports = { downgradeExpiredAiPlus };
