const mongoose = require("mongoose");

const deploymentSchema = new mongoose.Schema(
  {
    doctorId: {
      type: String,
      required: true,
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
      default: "Doctor",
      trim: true,
    },
    doctorPhoto: {
      type: String,
      default: "",
    },
    clinicName: {
      type: String,
      required: true,
      trim: true,
    },
    clinicAddress: {
      type: String,
      required: true,
      trim: true,
    },
    experience: {
      type: String,
      default: "Experienced",
      trim: true,
    },
    patientCode: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    patientName: {
      type: String,
      default: "",
      trim: true,
    },
    assignedService: {
      type: String,
      default: "Consultancy",
      trim: true,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["Deployed", "Completed", "Cancelled"],
      default: "Deployed",
    },
  },
  {
    timestamps: true,
  }
);

// Allow 1 doctor to deploy to multiple unique patient codes, prevent duplicate same-doctor + same-patientCode
deploymentSchema.index({ doctorId: 1, patientCode: 1 }, { unique: true });

const Deployment =
  mongoose.models.Deployment || mongoose.model("Deployment", deploymentSchema, "deployments");

module.exports = { Deployment };

