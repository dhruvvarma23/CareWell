const mongoose = require("mongoose");

const rateHistoryEntrySchema = new mongoose.Schema(
  {
    doctorCutPercent: { type: Number, required: true, min: 0, max: 100 },
    nurseCutPercent: { type: Number, required: true, min: 0, max: 100 },
    doctorFixedBaseFee: { type: Number, default: 300, min: 0 },
    note: { type: String, default: "", trim: true },
    changedBy: { type: String, default: "Founder", trim: true },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const commissionConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "global",
      trim: true,
    },
    doctorCutPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    nurseCutPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    doctorFixedBaseFee: {
      type: Number,
      default: 300,
      min: 0,
    },
    updatedBy: {
      type: String,
      default: "Founder",
      trim: true,
    },
    rateHistory: {
      type: [rateHistoryEntrySchema],
      default: [],
    },
  },
  {
    timestamps: true,
    collection: "commission_config",
  }
);

const CommissionConfig =
  mongoose.models.CommissionConfig ||
  mongoose.model("CommissionConfig", commissionConfigSchema, "commission_config");

module.exports = { CommissionConfig };
