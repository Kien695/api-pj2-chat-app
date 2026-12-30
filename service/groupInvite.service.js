const { randomUUID } = require("node:crypto");
const RoomChat = require("../model/room-chat.model");

async function ensureGroupInvite(roomId, userId) {
  const memberGroup = { _id: roomId, typeRoom: "group", "users.user_id": userId };
  const updated = await RoomChat.findOneAndUpdate(
    { ...memberGroup, inviteToken: { $in: [null, ""] } },
    { $set: { inviteToken: randomUUID() } },
    { new: true, timestamps: false, projection: { inviteToken: 1 } },
  ).lean();
  if (updated) return updated.inviteToken;

  const room = await RoomChat.findOne(memberGroup).select("inviteToken").lean();
  return room?.inviteToken ?? "";
}

async function joinGroupByInvite(inviteToken, userId) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(inviteToken)) return null;
  const group = { typeRoom: "group", inviteToken };
  const room = await RoomChat.findOneAndUpdate(
    { ...group, "users.user_id": { $ne: userId } },
    { $push: { users: { user_id: userId, role: "member" } } },
    { new: true, projection: { _id: 1 } },
  ).lean();
  return room ?? RoomChat.findOne({ ...group, "users.user_id": userId }).select("_id").lean();
}

module.exports = { ensureGroupInvite, joinGroupByInvite };
