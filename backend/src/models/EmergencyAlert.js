const mongoose = require("mongoose");

const emergencyAlertSchema = new mongoose.Schema(
  {
    doctorId: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    doctorName: {
      type: String,
      required: true,
      trim: true,
    },
    clinicName: {
      type: String,
      default: "",
      trim: true,
    },
    clinicAddress: {
      type: String,
      default: "",
      trim: true,
    },
    phone: {
      type: String,
      default: "",
      trim: true,
    },
    message: {
      type: String,
      default: "",
      trim: true,
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    acknowledgedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

const EmergencyAlert =
  mongoose.models.EmergencyAlert ||
  mongoose.model("EmergencyAlert", emergencyAlertSchema, "emergency_alerts");

module.exports = { EmergencyAlert };
