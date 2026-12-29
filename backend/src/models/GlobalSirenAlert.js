const mongoose = require("mongoose");

const globalSirenAlertSchema = new mongoose.Schema(
  {
    alertId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    active: {
      type: Boolean,
      default: true,
      index: true,
    },
    codeLabel: {
      type: String,
      default: "CODE RED",
      trim: true,
    },
    note: {
      type: String,
      default: "",
      trim: true,
    },
    language: {
      type: String,
      enum: ["en", "hi", "mr"],
      default: "en",
    },
    triggeredBy: {
      type: String,
      default: "Proprietor — Seema Prajapati",
      trim: true,
    },
    triggeredAt: {
      type: Date,
      default: Date.now,
    },
    stoppedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true, collection: "global_siren_alerts" }
);

const GlobalSirenAlert =
  mongoose.models.GlobalSirenAlert ||
  mongoose.model("GlobalSirenAlert", globalSirenAlertSchema, "global_siren_alerts");

module.exports = { GlobalSirenAlert };
