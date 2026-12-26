const express = require("express");
const { Deployment } = require("../models/Deployment");
const { User } = require("../models/User");

const deploymentsRouter = express.Router();

// GET deployments (optionally filtered by doctorId and/or patientCode)
deploymentsRouter.get("/", async (req, res) => {
  try {
    const rawDoctorId = String(req.query?.doctorId || "").trim();
    const rawPatientCode = String(req.query?.patientCode || "").trim().toUpperCase();
    const filter = {};
    if (rawDoctorId) {
      filter.$or = [
        { doctorId: new RegExp(`^${rawDoctorId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") },
        { doctorDbId: rawDoctorId },
      ];
    }
    if (rawPatientCode) {
      filter.patientCode = rawPatientCode;
    }
    const deployments = await Deployment.find(filter).sort({ createdAt: -1 });
    return res.json({ success: true, deployments });
  } catch (error) {
    console.error("Failed to fetch deployments:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch deployments." });
  }
});

// POST deploy a doctor to a specific alphanumeric patient code
deploymentsRouter.post("/", async (req, res) => {
  try {
    const {
      doctorId,
      doctorDbId,
      doctorName,
      doctorPhoto,
      clinicName,
      clinicAddress,
      experience,
      patientCode,
      patientName,
      assignedService,
    } = req.body;

    const cleanDoctorId = typeof doctorId === "string" ? doctorId.trim() : "";
    const cleanCode = typeof patientCode === "string" ? patientCode.trim().toUpperCase() : "";

    if (!cleanDoctorId) {
      return res.status(400).json({ success: false, message: "Doctor ID is required." });
    }
    if (!cleanCode || !/^[A-Z0-9-]{3,24}$/.test(cleanCode) || !/[A-Z0-9]/.test(cleanCode)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid alphanumeric Patient Code (3-24 characters, letters/numbers only).",
      });
    }

    const existing = await Deployment.findOne({ doctorId: cleanDoctorId, patientCode: cleanCode });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `This doctor is already deployed to Patient Code "${cleanCode}".`,
      });
    }

    // Try resolving registered patient name from User collection if not explicitly sent
    let resolvedPatientName = patientName ? String(patientName).trim() : "";
    if (!resolvedPatientName) {
      try {
        const matchedUser = await User.findOne({
          $or: [
            { "healthcarePreferences.patientCode": cleanCode },
            { "personalInformation.patientCode": cleanCode },
            { phoneNumber: cleanCode },
          ],
        }).lean();
        resolvedPatientName =
          matchedUser?.fullName ||
          matchedUser?.personalInformation?.fullName ||
          matchedUser?.authentication?.fullName ||
          "";
      } catch (e) {}
    }

    const deployment = new Deployment({
      doctorId: cleanDoctorId,
      doctorDbId: doctorDbId ? String(doctorDbId).trim() : "",
      doctorName: doctorName ? String(doctorName).trim() : "Doctor",
      doctorPhoto: doctorPhoto ? String(doctorPhoto) : "",
      clinicName: clinicName ? String(clinicName).trim() : "CareWell Partner Clinic",
      clinicAddress: clinicAddress ? String(clinicAddress).trim() : "Address unavailable",
      experience: experience ? String(experience).trim() : "Experienced",
      patientCode: cleanCode,
      patientName: resolvedPatientName,
      assignedService: assignedService ? String(assignedService).trim() : "Consultancy",
      status: "Deployed",
    });

    await deployment.save();
    return res.status(201).json({
      success: true,
      deployment,
      message: `Doctor deployed to Patient Code ${cleanCode}!`,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "This doctor is already deployed to that Patient Code.",
      });
    }
    console.error("Failed to create deployment:", error);
    return res.status(500).json({ success: false, message: "Failed to deploy doctor." });
  }
});

// PATCH update deployment status (e.g. Completed / Cancelled for Past History)
deploymentsRouter.patch("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { status, patientName, assignedService } = req.body || {};
    const updates = {};
    if (status && ["Deployed", "Completed", "Cancelled"].includes(status)) {
      updates.status = status;
      if (status === "Completed" || status === "Cancelled") {
        updates.completedAt = new Date();
      } else {
        updates.completedAt = null;
      }
    }
    if (typeof patientName === "string") updates.patientName = patientName.trim();
    if (typeof assignedService === "string" && assignedService.trim()) updates.assignedService = assignedService.trim();

    const updated = await Deployment.findByIdAndUpdate(id, updates, { new: true, runValidators: true });
    if (!updated) {
      return res.status(404).json({ success: false, message: "Deployment record not found." });
    }
    return res.json({ success: true, deployment: updated, message: `Deployment updated to ${updated.status}!` });
  } catch (error) {
    console.error("Failed to update deployment:", error);
    return res.status(500).json({ success: false, message: "Failed to update deployment." });
  }
});

// DELETE unassign / remove a deployment
deploymentsRouter.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Deployment.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Deployment record not found." });
    }
    return res.json({ success: true, message: "Deployment removed successfully!" });
  } catch (error) {
    console.error("Failed to delete deployment:", error);
    return res.status(500).json({ success: false, message: "Failed to remove deployment." });
  }
});

module.exports = { deploymentsRouter };

