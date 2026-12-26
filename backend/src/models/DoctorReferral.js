const mongoose = require("mongoose");

const referralAttachmentSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true, default: "Attachment" },
    mimeType: { type: String, trim: true, default: "image/jpeg" },
    sizeBytes: { type: Number, default: 0 },
    dataUrl: { type: String, default: "" },
    source: { type: String, enum: ["camera", "upload"], default: "upload" },
    capturedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const doctorReferralSchema = new mongoose.Schema(
  {
    referralCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    doctorId: { type: String, required: true, trim: true, index: true },
    doctorDbId: { type: String, default: "", trim: true },
    doctorName: { type: String, default: "Doctor", trim: true },
    doctorSpecialty: { type: String, default: "", trim: true },
    doctorClinicName: { type: String, default: "", trim: true },
    doctorClinicAddress: { type: String, default: "", trim: true },

    nurseId: { type: String, required: true, trim: true, index: true },
    nurseDbId: { type: String, default: "", trim: true },
    nurseName: { type: String, default: "CareWell Nurse", trim: true },
    nursePhone: { type: String, default: "", trim: true },

    patientUserId: { type: String, default: "", index: true },
    patientCode: { type: String, required: true, trim: true, uppercase: true, index: true },
    patientName: { type: String, default: "CareWell Patient", trim: true },
    patientPhone: { type: String, default: "", trim: true },
    patientEmail: { type: String, default: "", trim: true },
    patientGender: { type: String, default: "", trim: true },
    patientAddress: { type: String, default: "", trim: true },

    bookingId: { type: String, default: "" },
    bookingCode: { type: String, default: "", trim: true },
    serviceVerificationCode: { type: String, required: true, trim: true, uppercase: true, index: true },
    serviceName: { type: String, default: "Home Healthcare Service", trim: true },
    serviceCategory: { type: String, default: "", trim: true },
    servicePrice: { type: Number, default: 0 },
    servicePriceUnit: { type: String, default: "Visit", trim: true },
    servicePreferredTime: { type: String, default: "", trim: true },
    servicePaymentStatus: { type: String, default: "Prepaid", trim: true },
    servicePaymentMethod: { type: String, default: "", trim: true },
    servicePaidAt: { type: Date, default: null },
    serviceStatus: { type: String, default: "", trim: true },
    serviceNotes: { type: String, default: "", trim: true },

    // Double commission snapshot (Nurse service cut + Doctor referral platform fee)
    nurseBaseAmount: { type: Number, default: 0, min: 0 },
    nurseCutPercent: { type: Number, default: 0, min: 0, max: 100 },
    nurseCutAmount: { type: Number, default: 0, min: 0 },
    nursePatientTotal: { type: Number, default: 0, min: 0 },
    doctorBaseAmount: { type: Number, default: 300, min: 0 },
    doctorCutPercent: { type: Number, default: 0, min: 0, max: 100 },
    doctorCutAmount: { type: Number, default: 0, min: 0 },
    doctorPatientTotal: { type: Number, default: 300, min: 0 },
    totalCutAmount: { type: Number, default: 0, min: 0 },
    totalBaseAmount: { type: Number, default: 0, min: 0 },
    totalPatientAmount: { type: Number, default: 0, min: 0 },
    commissionHistoryId: { type: String, default: "", trim: true },

    additionalInstructions: { type: String, default: "", trim: true },
    attachments: { type: [referralAttachmentSchema], default: [] },

    status: {
      type: String,
      enum: ["Incoming", "Acknowledged", "Completed"],
      default: "Incoming",
      index: true,
    },
    acknowledgedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const DoctorReferral =
  mongoose.models.DoctorReferral ||
  mongoose.model("DoctorReferral", doctorReferralSchema, "doctor_referrals");

module.exports = { DoctorReferral };
