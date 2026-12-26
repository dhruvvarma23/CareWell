const mongoose = require("mongoose");

const ContributionSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["nurse", "doctor"],
      required: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    phone: {
      type: String,
      trim: true,
      default: "",
    },
    // Nurse specific
    place: {
      type: String,
      trim: true,
      default: "",
    },
    age: {
      type: Number,
      default: null,
    },
    // Doctor specific
    workplaceType: {
      type: String,
      enum: ["Clinic", "Hospital", ""],
      default: "",
    },
    clinicName: {
      type: String,
      trim: true,
      default: "",
    },
    clinicAddress: {
      type: String,
      trim: true,
      default: "",
    },
    workingHours: {
      type: String,
      trim: true,
      default: "",
    },
    // Shared
    experience: {
      type: String,
      trim: true,
      default: "0",
    },
    specialty: {
      type: String,
      trim: true,
      default: "",
    },
    photo: {
      type: String,
      default: "",
    },
    clinicPhoto: {
      type: String,
      default: "",
    },
    shortDescription: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["Pending", "Verified", "Unverified", "Blocked", "Rejected"],
      default: "Pending",
      index: true,
    },
    workflowStage: {
      type: String,
      enum: [
        "INITIAL_APPLICATION_PENDING",
        "INITIAL_APPLICATION_APPROVED",
        "DETAILS_COMPLETION_PENDING",
        "FINAL_APPROVAL_PENDING",
        "PROCESSING_FINAL_APPROVAL",
        "FINAL_APPROVED",
        "REJECTED",
        "LINK_EXPIRED",
      ],
      default: "INITIAL_APPLICATION_PENDING",
      index: true,
    },
    registrationTokenHash: {
      type: String,
      default: "",
      index: true,
    },
    registrationTokenExpiresAt: {
      type: Date,
      default: null,
    },
    registrationTokenUsedAt: {
      type: Date,
      default: null,
    },
    initialApprovedAt: {
      type: Date,
      default: null,
    },
    professionalDetailsSubmittedAt: {
      type: Date,
      default: null,
    },
    finalApprovedAt: {
      type: Date,
      default: null,
    },
    rejectedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      trim: true,
      default: "",
    },
    dob: {
      type: String,
      trim: true,
      default: "",
    },
    gender: {
      type: String,
      trim: true,
      default: "",
    },
    bloodGroup: {
      type: String,
      trim: true,
      default: "",
    },
    altPhone: {
      type: String,
      trim: true,
      default: "",
    },
    nearestStation: {
      type: String,
      trim: true,
      default: "",
    },
    homeVisit: {
      type: Boolean,
      default: null,
    },
    clinicPhotos: {
      type: [String],
      default: [],
    },
    certificates: {
      type: [
        {
          name: { type: String, trim: true, default: "" },
          file: { type: String, default: "" },
          url: { type: String, default: "" },
          description: { type: String, trim: true, default: "" },
        },
      ],
      default: [],
    },
    workingMode: {
      type: String,
      trim: true,
      default: "",
    },
    workStart: {
      type: String,
      trim: true,
      default: "",
    },
    workEnd: {
      type: String,
      trim: true,
      default: "",
    },
    education: {
      type: String,
      trim: true,
      default: "",
    },
    specialties: {
      type: [String],
      default: [],
    },
    fullAddress: {
      type: String,
      trim: true,
      default: "",
    },
    workTime: {
      type: String,
      trim: true,
      default: "",
    },
    reference: {
      type: String,
      trim: true,
      default: "",
    },
    refNote: {
      type: String,
      trim: true,
      default: "",
    },
    aadhaarPhoto: {
      type: String,
      default: "",
    },
    panPhoto: {
      type: String,
      default: "",
    },
    professionalDetails: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    generatedUserId: {
      type: String,
      trim: true,
      default: "",
    },
    generatedPassword: {
      type: String,
      default: "",
    },
    accountCollection: {
      type: String,
      enum: ["", "doctors", "nurses"],
      default: "",
    },
    accountDbId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    accountStaffId: {
      type: String,
      trim: true,
      default: "",
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "contributions",
  }
);

const Contribution =
  mongoose.models.Contribution || mongoose.model("Contribution", ContributionSchema);

module.exports = Contribution;

