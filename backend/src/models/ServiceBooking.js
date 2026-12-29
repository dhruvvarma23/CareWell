const mongoose = require("mongoose");

const serviceBookingSchema = new mongoose.Schema(
  {
    bookingCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    bookingType: {
      type: String,
      enum: ["nurse", "doctor"],
      default: "nurse",
      index: true,
    },
    preferredDoctorId: {
      type: String,
      default: "",
      trim: true,
      uppercase: true,
    },
    rejectedDoctorIds: {
      type: [String],
      default: [],
    },
    patientUserId: {
      type: String,
      required: true,
      index: true,
    },
    patientCode: {
      type: String,
      default: "",
      trim: true,
      uppercase: true,
      index: true,
    },
    patientName: {
      type: String,
      required: true,
      trim: true,
    },
    patientPhone: {
      type: String,
      default: "",
      trim: true,
    },
    patientEmail: {
      type: String,
      default: "",
      trim: true,
    },
    address: {
      type: String,
      required: true,
      trim: true,
    },
    preferredTime: {
      type: String,
      default: "As soon as possible",
      trim: true,
    },
    bookedDay: {
      type: String,
      default: "",
      trim: true,
    },
    notes: {
      type: String,
      default: "",
      trim: true,
    },
    serviceId: {
      type: String,
      default: "",
      trim: true,
    },
    serviceName: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      default: "Basic Nursing",
      trim: true,
    },
    price: {
      type: Number,
      required: true,
      min: 0,
    },
    basePrice: {
      type: Number,
      default: 0,
      min: 0,
    },
    cutPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    cutAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    providerPayoutAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    platformFeeMode: {
      type: String,
      enum: ["platform_fee", "included_final_price"],
      default: "included_final_price",
    },
    originalPrice: {
      type: Number,
      default: 0,
      min: 0,
    },
    couponCode: {
      type: String,
      default: "",
      trim: true,
      uppercase: true,
    },
    couponDiscountType: {
      type: String,
      enum: ["", "flat", "percent"],
      default: "",
    },
    couponDiscountValue: {
      type: Number,
      default: 0,
      min: 0,
    },
    couponDiscountAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    finalPaidAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    priceUnit: {
      type: String,
      default: "Visit",
      trim: true,
    },
    status: {
      type: String,
      enum: [
        "searching_nurse",
        "nurse_accepted",
        "searching_doctor",
        "doctor_accepted",
        "doctor_rejected",
        "no_provider_found",
        "paid_awaiting_arrival",
        "treatment_started",
        "awaiting_completion_code",
        "completed",
        "cancelled",
      ],
      default: "searching_nurse",
      index: true,
    },
    searchExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    clientRequestId: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ["unpaid", "Prepaid"],
      default: "unpaid",
    },
    paymentMethod: {
      type: String,
      default: "",
      trim: true,
    },
    paymentTransactionId: {
      type: String,
      default: "",
      trim: true,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    nurseId: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    nurseDbId: {
      type: String,
      default: "",
      trim: true,
    },
    nurseName: {
      type: String,
      default: "",
      trim: true,
    },
    nurseEmail: {
      type: String,
      default: "",
      trim: true,
    },
    nursePhone: {
      type: String,
      default: "",
      trim: true,
    },
    nurseSpecialty: {
      type: String,
      default: "",
      trim: true,
    },
    nurseExperience: {
      type: String,
      default: "",
      trim: true,
    },
    nursePhoto: {
      type: String,
      default: "",
      trim: true,
    },
    doctorId: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    doctorDbId: {
      type: String,
      default: "",
      trim: true,
    },
    doctorName: {
      type: String,
      default: "",
      trim: true,
    },
    doctorEmail: {
      type: String,
      default: "",
      trim: true,
    },
    doctorPhone: {
      type: String,
      default: "",
      trim: true,
    },
    doctorSpecialty: {
      type: String,
      default: "",
      trim: true,
    },
    doctorExperience: {
      type: String,
      default: "",
      trim: true,
    },
    doctorPhoto: {
      type: String,
      default: "",
      trim: true,
    },
    doctorClinicName: {
      type: String,
      default: "",
      trim: true,
    },
    acceptedAt: {
      type: Date,
      default: null,
    },
    rejectedAt: {
      type: Date,
      default: null,
    },
    rejectionMessage: {
      type: String,
      default: "",
      trim: true,
    },
    doctorActionToken: {
      type: String,
      default: "",
      trim: true,
    },
    requestEmailSent: {
      type: Boolean,
      default: false,
    },
    requestEmailSentAt: {
      type: Date,
      default: null,
    },
    verificationCode: {
      type: String,
      default: "",
      trim: true,
      uppercase: true,
    },
    qrPayload: {
      type: String,
      default: "",
      trim: true,
    },
    qrDataUrl: {
      type: String,
      default: "",
    },
    verifiedMethod: {
      type: String,
      enum: ["", "qr", "code"],
      default: "",
    },
    treatmentStartedAt: {
      type: Date,
      default: null,
    },
    completionCode: {
      type: String,
      default: null,
      trim: true,
      uppercase: true,
    },
    completionRequestedAt: {
      type: Date,
      default: null,
    },
    helpTicketRaised: {
      type: Boolean,
      default: false,
    },
    helpTicketCode: {
      type: String,
      default: "",
      trim: true,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    nurseEarningAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    earningsCredited: {
      type: Boolean,
      default: false,
    },
    earningsCreditedAt: {
      type: Date,
      default: null,
    },
    receiptEmailSent: {
      type: Boolean,
      default: false,
    },
    receiptEmailSentAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "service_bookings",
  }
);

const ServiceBooking =
  mongoose.models.ServiceBooking ||
  mongoose.model("ServiceBooking", serviceBookingSchema, "service_bookings");

module.exports = { ServiceBooking };
