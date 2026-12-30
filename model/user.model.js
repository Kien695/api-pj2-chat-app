const { verify } = require("jsonwebtoken");
const mongoose = require("mongoose");
const userSchema = new mongoose.Schema(
  {
    name: { type: String },
    email: {
      type: String,
      unique: true,
    },
    password: { type: String },
    googleId: {
      type: String,
    },
    avatar: {
      type: String,
      default: "",
    },
    avatar_public_id: {
      type: String,
      default: "",
    },
    background: {
      type: String,
      default: "",
    },
    background_public_id: {
      type: String,
      default: "",
    },
    date_of_birth: {
      type: Date,
      default: "",
    },
    mobile: {
      type: String,
      unique: true,
      sparse: true,
    },
    gender: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["online", "offline"],
      default: "offline",
    },
    lastActive: { type: Date, default: null },
    // Người dùng cũ nhận mặc định FREE khi Mongoose đọc tài liệu.
    aiPlan: { type: String, enum: ["FREE", "PLUS"], default: "FREE" },
    isAiBot: { type: Boolean, default: false },
    aiPlusStartedAt: { type: Date, default: null },
    aiPlusExpiredAt: { type: Date, default: null },
    aiFreeUsageToday: {
      count: { type: Number, default: 0 },
      lastReset: { type: Date, default: null },
    },
    verify_email: {
      type: Boolean,
      default: false,
    },
    access_token: {
      type: String,
      default: "",
    },
    refresh_token: {
      type: String,
      default: "",
    },
    otp: {
      type: String,
    },
    otp_expiry: { type: Date },
    requestFriends: [
      {
        id: String,
        message: String,
      },
    ],
    acceptFriends: [
      {
        id: String,
        message: String,
      },
    ],
    FriendList: [
      {
        user_id: String,
        room_chat_id: String,
      },
    ],
  },
  {
    timestamps: true,
  },
);
userSchema.index({ aiPlan: 1, aiPlusExpiredAt: 1 });

const User = mongoose.model("User", userSchema, "users");
module.exports = User;
