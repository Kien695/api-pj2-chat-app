const assert = require("node:assert/strict");
const { test, mock } = require("node:test");
const User = require("../model/user.model");
const RoomChat = require("../model/room-chat.model");
const persistence = require("../service/messagePersistence.service");

const storedMessages = new Map();
mock.method(persistence, "persistMessage", async (input) => {
  const key = [input.roomId, input.userId, input.clientMessageId].join(":");
  const duplicate = storedMessages.has(key);
  if (!duplicate) {
    storedMessages.set(key, { ...input, _id: String(storedMessages.size + 1) });
  }
  return { message: storedMessages.get(key), duplicate };
});

const { botId, ensureAiConversation, replyInAiConversation } = require("../service/aiConversation.service");
const { checkAiPlusAccess } = require("../middleware/checkAiPlusAccess.middleware");
const chatRouter = require("../router/chat.router");
const chatMiddleware = require("../middleware/chat.middleware");

test("creates one private AI conversation per user across repeated requests", async (t) => {
  const rooms = new Map();
  t.mock.method(User, "findOneAndUpdate", async ({ _id }, update, options) => {
    assert.equal(_id, botId);
    assert.equal(options.upsert, true);
    assert.equal(update.$setOnInsert.isAiBot, true);
    assert.equal(update.$setOnInsert.mobile, "system:ai-assistant");
    return update.$setOnInsert;
  });
  t.mock.method(RoomChat, "findOneAndUpdate", async ({ _id }, update, options) => {
    assert.equal(options.upsert, true);
    if (!rooms.has(_id)) rooms.set(_id, { _id, ...update.$setOnInsert });
    return rooms.get(_id);
  });
  const owner = "aaaaaaaaaaaaaaaaaaaaaaaa";
  const [first, repeated, another] = await Promise.all([
    ensureAiConversation(owner),
    ensureAiConversation(owner),
    ensureAiConversation("bbbbbbbbbbbbbbbbbbbbbbbb"),
  ]);
  assert.equal(first._id, repeated._id);
  assert.notEqual(first._id, another._id);
  assert.equal(first.typeRoom, "ai");
  assert.deepEqual(first.users.map(({ user_id }) => user_id), [owner, botId]);
});

test("persists one user message and one bot reply when the request is retried", async () => {
  const events = [];
  const input = {
    roomId: "room",
    userId: "owner",
    clientMessageId: "message-1",
    prompt: "Viết email xin nghỉ phép",
    onMessage: (...args) => events.push(args),
  };
  const first = await replyInAiConversation(input);
  const retry = await replyInAiConversation({ ...input, prompt: "Different text" });
  assert.equal(first.sent.userId, input.userId);
  assert.equal(first.reply.userId, botId);
  assert.match(first.reply.content, /Mẫu email/);
  assert.deepEqual(first, retry);
  assert.equal(events.length, 2);
});

test("checks room membership and Plus before handling AI message sends", () => {
  const route = chatRouter.stack.find((layer) => layer.route?.path === "/:roomChatId/ai-messages");
  const handlers = route.route.stack.map((entry) => entry.handle);
  assert.equal(handlers[0], chatMiddleware.isAccess);
  assert.equal(handlers[2], checkAiPlusAccess);
});

test("denies sending and creating a room for Free or expired Plus", async (t) => {
  let user;
  t.mock.method(User, "findOneAndUpdate", () => ({ lean: async () => null }));
  t.mock.method(User, "findById", () => ({ select: () => ({ lean: async () => user }) }));
  const res = {
    locals: { userId: "aaaaaaaaaaaaaaaaaaaaaaaa" },
    status(code) { this.code = code; return this; },
    json(body) { return body; },
  };
  const next = t.mock.fn();
  for (const plan of [
    { aiPlan: "FREE" },
    { aiPlan: "PLUS", aiPlusExpiredAt: new Date(Date.now() - 1000) },
  ]) {
    user = plan;
    await checkAiPlusAccess({}, res, next);
    assert.equal(res.code, 403);
  }
  assert.equal(next.mock.callCount(), 0);
});
