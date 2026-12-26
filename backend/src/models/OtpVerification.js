const mongoose = require("mongoose");

const otpVerificationSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    userId: {
      type: String,
      default: "",
      index: true,
    },
    purpose: {
      type: String,
      default: "auth",
      trim: true,
    },
    otp: {
      type: String,
      default: "",
    },
    otpHash: {
      type: String,
      default: "",
    },
    attempts: {
      type: Number,
      default: 0,
    },
    lastSentAt: {
      type: Date,
      default: Date.now,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    resetToken: {
      type: String,
      default: "",
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 },
    },
  },
  {
    timestamps: true,
  }
);

const OtpVerification = mongoose.models.OtpVerification || mongoose.model("OtpVerification", otpVerificationSchema, "otp_verifications");

module.exports = { OtpVerification };
