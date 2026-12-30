const { createHash, randomUUID } = require("node:crypto");
const RoomChat = require("../model/room-chat.model");
const User = require("../model/user.model");
const { persistMessage } = require("./messagePersistence.service");

const botId = "0000000000000000000000a1";
const botName = "Trợ lý AI";
const botAvatar = "/ai-assistant.svg";

const aiRoomId = (userId) =>
  createHash("sha256").update(`ai-conversation:${userId}`).digest("hex").slice(0, 24);

async function ensureAiConversation(userId) {
  // Dùng khóa cố định để nhiều tab đồng thời vẫn tạo đúng một bot và một phòng.
  const bot = await User.findOneAndUpdate(
    { _id: botId },
    {
      $setOnInsert: {
        name: botName,
        avatar: botAvatar,
        isAiBot: true,
        email: `ai-${randomUUID()}@system.invalid`,
        // Một số database cũ có index mobile unique không sparse.
        mobile: "system:ai-assistant",
      },
    },
    { upsert: true, new: true },
  );
  if (!bot.isAiBot) throw new Error("AI bot identity is already in use");

  const room = await RoomChat.findOneAndUpdate(
    { _id: aiRoomId(userId) },
    {
      $setOnInsert: {
        title: botName,
        avatar: botAvatar,
        typeRoom: "ai",
        users: [{ user_id: userId, role: "member" }, { user_id: botId, role: "bot" }],
      },
    },
    { upsert: true, new: true },
  );
  if (room.typeRoom !== "ai" || !room.users.some((member) => String(member.user_id) === String(userId))) {
    throw new Error("AI conversation identity is already in use");
  }
  return room;
}

function composeMockReply(prompt) {
  if (/^(dịch sang tiếng anh|tóm tắt công việc hôm nay)$/i.test(prompt)) {
    return "Bạn gửi thêm văn bản hoặc danh sách công việc cần xử lý nhé. Trợ lý hiện đang chạy ở chế độ thử nghiệm.";
  }
  if (/^viết email xin nghỉ phép$/i.test(prompt)) {
    return "Mẫu email: Chào anh/chị, em xin phép nghỉ vào ngày [ngày nghỉ] vì [lý do]. Em sẽ bàn giao các việc cần xử lý trước khi nghỉ. Mong anh/chị xem xét. Em cảm ơn.";
  }
  return "Mình đã nhận được tin nhắn. Trợ lý đang chạy ở chế độ thử nghiệm và chưa kết nối mô hình AI.";
}

async function replyInAiConversation({ roomId, userId, clientMessageId, prompt, onMessage }) {
  const sent = await persistMessage({ roomId, userId, clientMessageId, content: prompt, type: "text" });
  if (!sent.duplicate) onMessage(sent);

  // Mã trả lời ổn định để retry không tạo thêm câu trả lời cho cùng một tin.
  const replyId = `ai:${sent.message._id}`;
  const reply = await persistMessage({
    roomId,
    userId: botId,
    clientMessageId: replyId,
    content: composeMockReply(sent.message.content),
    type: "text",
  });
  if (!reply.duplicate) onMessage(reply, { _id: botId, name: botName, avatar: botAvatar });
  return { sent: sent.message, reply: reply.message };
}

module.exports = { ensureAiConversation, replyInAiConversation, botId };
