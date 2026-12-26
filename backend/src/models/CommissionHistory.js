const mongoose = require("mongoose");

const commissionLegSchema = new mongoose.Schema(
  {
    legType: {
      type: String,
      enum: ["doctor", "nurse"],
      required: true,
    },
    label: { type: String, default: "", trim: true },
    providerId: { type: String, default: "", trim: true },
    providerName: { type: String, default: "", trim: true },
    serviceName: { type: String, default: "", trim: true },
    baseAmount: { type: Number, required: true, min: 0 },
    cutPercent: { type: Number, required: true, min: 0, max: 100 },
    cutAmount: { type: Number, required: true, min: 0 },
    patientTotal: { type: Number, required: true, min: 0 },
    displayMode: {
      type: String,
      enum: ["platform_fee", "included_final_price"],
      default: "included_final_price",
    },
    formula: { type: String, default: "", trim: true },
  },
  { _id: false }
);

const commissionHistorySchema = new mongoose.Schema(
  {
    entryType: {
      type: String,
      enum: ["doctor_booking", "nurse_booking", "nurse_doctor_referral"],
      required: true,
      index: true,
    },
    bookingId: { type: String, default: "", trim: true, index: true },
    bookingCode: { type: String, default: "", trim: true, uppercase: true, index: true },
    referralId: { type: String, default: "", trim: true, index: true },
    referralCode: { type: String, default: "", trim: true, uppercase: true, index: true },

    patientUserId: { type: String, default: "", trim: true },
    patientCode: { type: String, default: "", trim: true, uppercase: true },
    patientName: { type: String, default: "CareWell Patient", trim: true },

    nurseId: { type: String, default: "", trim: true },
    nurseName: { type: String, default: "", trim: true },
    doctorId: { type: String, default: "", trim: true },
    doctorName: { type: String, default: "", trim: true },

    serviceName: { type: String, default: "", trim: true },
    category: { type: String, default: "", trim: true },

    paymentStatus: {
      type: String,
      default: "Prepaid",
      trim: true,
    },
    paymentMethod: { type: String, default: "", trim: true },
    paymentTransactionId: { type: String, default: "", trim: true },
    paidAt: { type: Date, default: null },

    // Nurse leg
    nurseBaseAmount: { type: Number, default: 0, min: 0 },
    nurseCutPercent: { type: Number, default: 0, min: 0, max: 100 },
    nurseCutAmount: { type: Number, default: 0, min: 0 },
    nursePatientTotal: { type: Number, default: 0, min: 0 },

    // Doctor leg
    doctorBaseAmount: { type: Number, default: 0, min: 0 },
    doctorCutPercent: { type: Number, default: 0, min: 0, max: 100 },
    doctorCutAmount: { type: Number, default: 0, min: 0 },
    doctorPatientTotal: { type: Number, default: 0, min: 0 },

    // Combined totals
    totalBaseAmount: { type: Number, required: true, min: 0 },
    totalCutAmount: { type: Number, required: true, min: 0 },
    couponCode: { type: String, default: "", trim: true, uppercase: true },
    couponDiscountAmount: { type: Number, default: 0, min: 0 },
    netCutAmount: { type: Number, default: 0 },
    totalPatientAmount: { type: Number, required: true, min: 0 },

    formulaSummary: { type: String, default: "", trim: true },
    legs: { type: [commissionLegSchema], default: [] },
    notes: { type: String, default: "", trim: true },
  },
  {
    timestamps: true,
    collection: "commission_history",
  }
);

const CommissionHistory =
  mongoose.models.CommissionHistory ||
  mongoose.model("CommissionHistory", commissionHistorySchema, "commission_history");

module.exports = { CommissionHistory };
