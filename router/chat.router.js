const express = require("express");
const router = express.Router();
const {
  chatImageUpload,
  chatFileUpload,
} = require("../middleware/uploadLimits.middleware");
const {
  validateChatFileUploads,
  validateChatImageUploads,
} = require("../middleware/validateUpload.middleware");
const controller = require("../controller/chat.controller");
const aiConversation = require("../controller/aiConversation.controller");
const { checkAiPlusAccess } = require("../middleware/checkAiPlusAccess.middleware");
const middlewareChat = require("../middleware/chat.middleware");
const { restRateLimit } = require("../middleware/rateLimit.middleware");
const {
  validateMessageSearch,
} = require("../middleware/restInputValidation.middleware");
const cloudinary = require("../middleware/uploadCloud.middleware");
router.post("/ai/room", restRateLimit("aiChat"), checkAiPlusAccess, aiConversation.ensure);
router.post(
  "/:roomChatId/ai-messages",
  middlewareChat.isAccess,
  restRateLimit("aiChat"),
  checkAiPlusAccess,
  aiConversation.send,
);
router.get(
  "/:roomChatId/search",
  middlewareChat.isAccess,
  restRateLimit("messageSearch"),
  validateMessageSearch,
  controller.search,
);
router.get(
  "/:roomChatId/messages/:messageId/context",
  middlewareChat.isAccess,
  restRateLimit("messageSearch"),
  controller.context,
);
router.get(
  "/:roomChatId/sync",
  middlewareChat.isAccess,
  restRateLimit("chatSync"),
  controller.sync,
);
router.get("/:roomChatId", middlewareChat.isAccess, controller.index);
router.post(
  "/:roomChatId/images",
  middlewareChat.isAccess,
  middlewareChat.requireRegularChat,
  restRateLimit("chatUpload"),
  chatImageUpload,
  validateChatImageUploads,
  cloudinary.uploadImages,
  controller.createImages,
);
router.post(
  "/:roomChatId",
  middlewareChat.isAccess,
  middlewareChat.requireRegularChat,
  restRateLimit("chatUpload"),
  chatFileUpload,
  validateChatFileUploads,
  cloudinary.uploadFile,
  controller.create,
);

module.exports = router;
