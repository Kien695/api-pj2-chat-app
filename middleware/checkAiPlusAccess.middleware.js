const User = require("../model/user.model");
const { getIO } = require("../socket");
const { downgradeExpiredAiPlus } = require("../service/aiPlan.service");

async function checkAiPlusAccess(req, res, next) {
  try {
    // Middleware auth hiện tại lưu ID trong res.locals. Luôn đọc gói mới nhất từ DB.
    const userId = res.locals.userId ?? req.user?._id ?? req.user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, message: "Vui lòng đăng nhập" });
    }

    const now = new Date();
    if (await downgradeExpiredAiPlus({ userId, now, io: getIO() })) {
      return res.status(403).json({
        success: false,
        code: "AI_PLUS_EXPIRED",
        message: "Gói AI Plus của bạn đã hết hạn",
      });
    }

    const user = await User.findById(userId).select("aiPlan aiPlusExpiredAt").lean();
    if (!user) {
      return res.status(401).json({ success: false, message: "Vui lòng đăng nhập" });
    }

    if (user.aiPlan !== "PLUS" || (user.aiPlusExpiredAt && user.aiPlusExpiredAt <= now)) {
      return res.status(403).json({
        success: false,
        code: "AI_PLUS_REQUIRED",
        message: "Vui lòng nâng cấp lên gói AI Plus",
      });
    }

    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = { checkAiPlusAccess };
