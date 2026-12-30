const mongoose = require("mongoose");

const paymentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    txnRef: { type: String, required: true, unique: true },
    amountVnd: { type: Number, required: true },
    status: {
      type: String,
      enum: ["PENDING", "PAID", "SUCCESS", "FAILED"],
      default: "PENDING",
    },
    vnpTransactionNo: { type: String },
    vnpTmnCode: { type: String },
    vnpCreateDate: { type: String },
    lastQueryAt: { type: Date },
    vnpResponseCode: { type: String },
    vnpTransactionStatus: { type: String },
    processedAt: { type: Date },
  },
  { timestamps: true },
);

module.exports = mongoose.model("Payment", paymentSchema);
