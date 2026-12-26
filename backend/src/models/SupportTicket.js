const mongoose = require("mongoose");

const supportTicketSchema = new mongoose.Schema(
  {
    ticketCode: { type: String, required: true, unique: true, trim: true, index: true },
    issueType: {
      type: String,
      enum: ["SERVICE_NOT_ENDED", "GENERAL"],
      default: "SERVICE_NOT_ENDED",
      index: true,
    },
    status: {
      type: String,
      enum: ["Open", "In Review", "Resolved"],
      default: "Open",
      index: true,
    },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: "ServiceBooking", default: null, index: true },
    bookingCode: { type: String, default: "", trim: true },
    bookingType: { type: String, enum: ["doctor", "nurse", ""], default: "" },
    patientUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
    patientCode: { type: String, default: "", trim: true },
    patientName: { type: String, default: "", trim: true },
    patientPhone: { type: String, default: "", trim: true },
    patientEmail: { type: String, default: "", trim: true },
    serviceName: { type: String, default: "", trim: true },
    servicePrice: { type: Number, default: 0 },
    serviceAddress: { type: String, default: "", trim: true },
    bookedTime: { type: String, default: "", trim: true },
    staffRole: { type: String, enum: ["doctor", "nurse", ""], default: "" },
    staffId: { type: String, default: "", trim: true },
    staffName: { type: String, default: "", trim: true },
    staffPhone: { type: String, default: "", trim: true },
    subject: { type: String, default: "Service Not Ended Now — Patient Help Request", trim: true },
    message: { type: String, default: "", trim: true },
    emailSent: { type: Boolean, default: false },
    adminNote: { type: String, default: "", trim: true },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model("SupportTicket", supportTicketSchema);
