const { getIO } = require("../socket");
const { encodeMessageCursor } = require("../service/messagePagination.service");
const { ensureAiConversation, replyInAiConversation, botId } = require("../service/aiConversation.service");

async function ensure(req, res) {
  const room = await ensureAiConversation(res.locals.userId);
  return res.json({ success: true, roomId: room._id });
}

async function send(req, res) {
  const { roomChat, userId } = res.locals;
  const prompt = typeof req.body?.message === "string" ? req.body.message.trim() : "";
  const { clientMessageId } = req.body ?? {};
  if (roomChat.typeRoom !== "ai" || !roomChat.users.some((member) => String(member.user_id) === botId)) {
    return res.status(404).json({ success: false, message: "Không tìm thấy phòng Trợ lý AI." });
  }
  if (!prompt || prompt.length > 4000 || typeof clientMessageId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(clientMessageId)) {
    return res.status(400).json({ success: false, message: "Tin nhắn cần có từ 1 đến 4.000 ký tự và mã hợp lệ." });
  }

  const roomId = String(roomChat._id);
  const onMessage = ({ message, room }, sender) => {
    const payload = {
      ...message.toObject(),
      user_id: sender ?? { _id: userId },
      roomChatId: roomId,
      syncCursor: encodeMessageCursor(message),
      unreadCountForUsers: room.unreadCount,
    };
    getIO().to(String(userId)).emit("SERVER_RETURN_MASSAGE", payload);
    getIO().to(String(userId)).emit("SERVER_RETURN_SIDEBAR", payload);
  };
  const { sent, reply } = await replyInAiConversation({ roomId, userId, clientMessageId, prompt, onMessage });
  return res.json({ success: true, messages: [sent, reply] });
}

module.exports = { ensure, send };
