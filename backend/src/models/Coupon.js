const mongoose = require("mongoose");

const couponSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    discountType: {
      type: String,
      enum: ["flat", "percent"],
      default: "flat",
    },
    discountAmount: {
      type: Number,
      required: true,
      min: 1,
    },
    durationHours: {
      type: Number,
      default: 24,
      min: 0,
    },
    durationDays: {
      type: Number,
      default: 1,
    },
    durationLabel: {
      type: String,
      default: "",
      trim: true,
    },
    isUnlimited: {
      type: Boolean,
      default: false,
    },
    userEligibility: {
      type: String,
      enum: ["any", "first", "second", "third"],
      default: "any",
    },
    eligibilityLabel: {
      type: String,
      default: "All Users",
      trim: true,
    },
    colorTheme: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// MongoDB TTL index: automatically delete expired coupons when expiresAt is reached
couponSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const Coupon = mongoose.models.Coupon || mongoose.model("Coupon", couponSchema, "coupons");

module.exports = { Coupon };
