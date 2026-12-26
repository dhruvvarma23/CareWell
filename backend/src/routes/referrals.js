const express = require("express");
const crypto = require("crypto");
const Doctor = require("../models/Doctor");
const { User } = require("../models/User");
const { ServiceBooking } = require("../models/ServiceBooking");
const { DoctorReferral } = require("../models/DoctorReferral");
const { ensureUserPatientCode } = require("../utils/patientCodeGenerator");
const { broadcastBookingEvent, requireNurseAuth, requireDoctorAuth } = require("./bookings");
const {
  getCommissionConfig,
  recordReferralCommissionHistory,
} = require("../utils/commission");

const referralsRouter = express.Router();

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
]);

function generateReferralCode() {
  return `CW-REF-${crypto.randomInt(10000, 99999)}`;
}

function buildAddressFromUser(user) {
  if (!user) return "";
  const a = user.addressInformation || {};
  return (
    [a.houseNo, a.buildingName, a.streetArea, a.landmark, a.city, a.state, a.pinCode]
      .filter(Boolean)
      .join(", ") ||
    a.formattedAddress ||
    ""
  );
}

function formatServiceSummary(booking, patientDoc) {
  const fullName =
    patientDoc?.personalInformation?.fullName ||
    patientDoc?.fullName ||
    patientDoc?.authentication?.fullName ||
    booking?.patientName ||
    "CareWell Patient";
  const phone =
    patientDoc?.contactInformation?.phoneNumber ||
    patientDoc?.phoneNumber ||
    patientDoc?.authentication?.phoneNumber ||
    booking?.patientPhone ||
    "";
  const email =
    patientDoc?.contactInformation?.email ||
    patientDoc?.email ||
    patientDoc?.authentication?.email ||
    booking?.patientEmail ||
    "";
  const gender = patientDoc?.personalInformation?.gender || "";
  const dob = patientDoc?.personalInformation?.dateOfBirth || "";
  const medical = patientDoc?.healthcarePreferences || {};

  return {
    bookingId: booking ? String(booking._id) : "",
    bookingCode: booking?.bookingCode || "",
    serviceVerificationCode: booking?.verificationCode || "",
    serviceName: booking?.serviceName || "",
    category: booking?.category || "Home Healthcare",
    price: Number(booking?.price || 0),
    priceUnit: booking?.priceUnit || "Visit",
    preferredTime: booking?.preferredTime || "",
    paymentStatus: booking?.paymentStatus || "Pending",
    paymentMethod: booking?.paymentMethod || "",
    paidAt: booking?.paidAt || null,
    createdAt: booking?.createdAt || null,
    status: booking?.status || "",
    address: booking?.address || buildAddressFromUser(patientDoc),
    notes: booking?.notes || "",
    assignedNurseName: booking?.nurseName || "",
    assignedNurseId: booking?.nurseId || "",
    patientCode: patientDoc?.patientCode || "",
    patientName: fullName,
    patientPhone: phone,
    patientEmail: email,
    patientGender: gender,
    patientDob: dob,
    medicalConditions: Array.isArray(medical.conditions) ? medical.conditions : [],
    medicalAllergies: Array.isArray(medical.allergies) ? medical.allergies : [],
    mobilityStatus: medical.mobilityStatus || "",
  };
}

function cleanAttachments(items) {
  if (!Array.isArray(items)) return [];
  if (items.length > 6) {
    const err = new Error("Maximum 6 files or camera photos can be attached.");
    err.status = 400;
    throw err;
  }
  return items.map((item) => {
    const mimeType = String(item?.mimeType || item?.type || "").trim().toLowerCase();
    const sizeBytes = Number(item?.sizeBytes || item?.size || 0);
    const dataUrl = String(item?.dataUrl || "").trim();
    const source = item?.source === "camera" ? "camera" : "upload";
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      const err = new Error("Attachments must be PDF, JPG, PNG, or WEBP.");
      err.status = 400;
      throw err;
    }
    if (!dataUrl.startsWith("data:") || dataUrl.length > 9000000 || sizeBytes > 6 * 1024 * 1024) {
      const err = new Error("Each attached file or photo must be under 6 MB.");
      err.status = 400;
      throw err;
    }
    return {
      name: String(item?.name || (source === "camera" ? "camera-capture.jpg" : "document")).slice(0, 140),
      mimeType,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : Math.round((dataUrl.length * 3) / 4),
      dataUrl,
      source,
      capturedAt: new Date(),
    };
  });
}

// ── NURSE: LIST ALL DOCTORS FOR ASSIGNMENT ───────────────────────────────────
referralsRouter.get("/doctors", requireNurseAuth, async (req, res) => {
  try {
    const docs = await Doctor.find({})
      .select(
        "doctorId name email phone specialty experience clinicName clinicAddress nearestStation workingTime homeVisit photo doctorPhoto status"
      )
      .sort({ createdAt: -1 })
      .lean();

    const doctors = docs.map((d) => ({
      _id: String(d._id),
      doctorId: d.doctorId || "",
      name: d.name || "CareWell Doctor",
      specialty: d.specialty || "General Physician",
      experience: d.experience || "",
      clinicName: d.clinicName || "CareWell Partner Clinic",
      clinicAddress: d.clinicAddress || "",
      nearestStation: d.nearestStation || "",
      workingTime: d.workingTime || "",
      homeVisit: Boolean(d.homeVisit),
      photo: d.photo || d.doctorPhoto || "",
      status: d.status || "Active",
    }));

    return res.json({ ok: true, doctors });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Unable to load doctors list." });
  }
});

// ── NURSE: FETCH PATIENT & CURRENT SERVICE DETAILS BY CODE ───────────────────
referralsRouter.get("/lookup", requireNurseAuth, async (req, res) => {
  try {
    const patientCodeRaw = String(req.query?.patientCode || "").trim().toUpperCase();
    const serviceCodeRaw = String(req.query?.serviceCode || "").trim().toUpperCase();

    if (!patientCodeRaw && !serviceCodeRaw) {
      return res.status(400).json({
        ok: false,
        message: "Provide a Patient Unique Code or Current Service Code to fetch details.",
      });
    }

    let booking = null;
    if (serviceCodeRaw) {
      booking = await ServiceBooking.findOne({
        $or: [{ verificationCode: serviceCodeRaw }, { bookingCode: serviceCodeRaw }],
      })
        .sort({ createdAt: -1 })
        .lean();

      if (!booking) {
        return res.status(404).json({
          ok: false,
          message: `No booked service found for code "${serviceCodeRaw}". Check the Patient's Prepaid Treatment Pass code.`,
        });
      }
    }

    let patientDoc = null;
    if (patientCodeRaw) {
      patientDoc = await User.findOne({
        $or: [
          { patientCode: patientCodeRaw },
          { "personalInformation.patientCode": patientCodeRaw },
          { "healthcarePreferences.patientCode": patientCodeRaw },
        ],
      }).lean();

      if (!patientDoc) {
        return res.status(404).json({
          ok: false,
          message: `No registered patient found for Unique Code "${patientCodeRaw}". Ask patient to open Profile → Show My Unique Code.`,
        });
      }
      await ensureUserPatientCode(patientDoc);
    } else if (booking?.patientUserId) {
      patientDoc = await User.findById(booking.patientUserId).lean().catch(() => null);
      if (patientDoc) await ensureUserPatientCode(patientDoc);
    }

    if (booking && patientDoc && booking.patientUserId && String(booking.patientUserId) !== String(patientDoc._id)) {
      return res.status(400).json({
        ok: false,
        message: `Service code "${serviceCodeRaw}" belongs to a different patient than Unique Code "${patientCodeRaw}".`,
      });
    }

    return res.json({
      ok: true,
      summary: formatServiceSummary(booking, patientDoc),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to lookup referral details." });
  }
});

// ── NURSE: SUBMIT DOCTOR ASSIGNMENT WITH PDF SUMMARY, NOTES, CAMERA & FILES ──
referralsRouter.post("/", requireNurseAuth, async (req, res) => {
  try {
    const doctorIdInput = String(req.body?.doctorId || "").trim();
    const patientCodeInput = String(req.body?.patientCode || "").trim().toUpperCase();
    const serviceCodeInput = String(req.body?.serviceCode || "").trim().toUpperCase();
    const additionalInstructions = String(req.body?.additionalInstructions || "").trim().slice(0, 2500);
    const attachments = cleanAttachments(req.body?.attachments || []);

    if (!doctorIdInput) {
      return res.status(400).json({ ok: false, message: "Target Doctor ID is required." });
    }
    if (!patientCodeInput) {
      return res.status(400).json({ ok: false, message: "Patient Unique Code is required." });
    }
    if (!serviceCodeInput) {
      return res.status(400).json({ ok: false, message: "Current Service Code is required." });
    }

    const doctor = await Doctor.findOne({
      $or: [
        { doctorId: doctorIdInput },
        ...(doctorIdInput.match(/^[a-f\d]{24}$/i) ? [{ _id: doctorIdInput }] : []),
      ],
    }).lean();
    if (!doctor) {
      return res.status(404).json({ ok: false, message: "Selected Doctor was not found." });
    }

    const patientDoc = await User.findOne({
      $or: [
        { patientCode: patientCodeInput },
        { "personalInformation.patientCode": patientCodeInput },
        { "healthcarePreferences.patientCode": patientCodeInput },
      ],
    }).lean();
    if (!patientDoc) {
      return res.status(404).json({
        ok: false,
        message: `Patient Unique Code "${patientCodeInput}" not found. Ask the patient to check Profile → Show My Unique Code.`,
      });
    }
    await ensureUserPatientCode(patientDoc);

    const booking = await ServiceBooking.findOne({
      $or: [{ verificationCode: serviceCodeInput }, { bookingCode: serviceCodeInput }],
    })
      .sort({ createdAt: -1 })
      .lean();
    if (!booking) {
      return res.status(404).json({
        ok: false,
        message: `Current Service Code "${serviceCodeInput}" not found. Verify the code and click Fetch first.`,
      });
    }

    if (booking.patientUserId && String(booking.patientUserId) !== String(patientDoc._id)) {
      return res.status(400).json({
        ok: false,
        message: `Service Code "${serviceCodeInput}" does not match Patient Code "${patientCodeInput}".`,
      });
    }

    const summary = formatServiceSummary(booking, patientDoc);
    const referralCode = generateReferralCode();
    const cutConfig = await getCommissionConfig();

    const referral = await DoctorReferral.create({
      referralCode,
      doctorId: doctor.doctorId || String(doctor._id),
      doctorDbId: String(doctor._id),
      doctorName: doctor.name || "Doctor",
      doctorSpecialty: doctor.specialty || "General Physician",
      doctorClinicName: doctor.clinicName || "CareWell Partner Clinic",
      doctorClinicAddress: doctor.clinicAddress || "",

      nurseId: req.nurse.nurseId || String(req.nurse._id),
      nurseDbId: String(req.nurse._id),
      nurseName: req.nurse.name || "CareWell Nurse",
      nursePhone: req.nurse.phone || "",

      patientUserId: String(patientDoc._id),
      patientCode: patientDoc.patientCode || patientCodeInput,
      patientName: summary.patientName,
      patientPhone: summary.patientPhone,
      patientEmail: summary.patientEmail,
      patientGender: summary.patientGender,
      patientAddress: summary.address,

      bookingId: String(booking._id),
      bookingCode: booking.bookingCode || "",
      serviceVerificationCode: booking.verificationCode || serviceCodeInput,
      serviceName: booking.serviceName || "Home Healthcare Service",
      serviceCategory: booking.category || "",
      servicePrice: Number(booking.price || 0),
      servicePriceUnit: booking.priceUnit || "Visit",
      servicePreferredTime: booking.preferredTime || "",
      servicePaymentStatus: booking.paymentStatus || "Prepaid",
      servicePaymentMethod: booking.paymentMethod || "",
      servicePaidAt: booking.paidAt || null,
      serviceStatus: booking.status || "",
      serviceNotes: booking.notes || "",

      additionalInstructions,
      attachments,
      status: "Incoming",
    });

    // Double commission calculation: Leg 1 (Nurse service cut) + Leg 2 (Doctor assignment platform fee)
    try {
      const cutEntry = await recordReferralCommissionHistory({
        referral,
        booking,
        config: cutConfig,
      });
      if (cutEntry) {
        referral.nurseBaseAmount = cutEntry.nurseBaseAmount;
        referral.nurseCutPercent = cutEntry.nurseCutPercent;
        referral.nurseCutAmount = cutEntry.nurseCutAmount;
        referral.nursePatientTotal = cutEntry.nursePatientTotal;
        referral.doctorBaseAmount = cutEntry.doctorBaseAmount;
        referral.doctorCutPercent = cutEntry.doctorCutPercent;
        referral.doctorCutAmount = cutEntry.doctorCutAmount;
        referral.doctorPatientTotal = cutEntry.doctorPatientTotal;
        referral.totalBaseAmount = cutEntry.totalBaseAmount;
        referral.totalCutAmount = cutEntry.totalCutAmount;
        referral.totalPatientAmount = cutEntry.totalPatientAmount;
        referral.commissionHistoryId = String(cutEntry._id);
        await referral.save();
      }
    } catch (cutRefErr) {
      console.warn("[REFERRAL CUT HISTORY WARN]", cutRefErr.message);
    }

    broadcastBookingEvent(
      "nurse_doctor_referral",
      { referral },
      (c) =>
        (c.role === "doctor" && c.doctorId === referral.doctorId) ||
        (c.role === "nurse" && c.nurseId === referral.nurseId)
    );

    return res.status(201).json({
      ok: true,
      message: `Patient ${summary.patientName} (${referral.patientCode}) assigned to Dr. ${referral.doctorName}! Live alert sent.`,
      referral,
    });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      message: err.message || "Unable to assign patient to doctor.",
    });
  }
});

// ── NURSE: LIST REFERRALS SENT BY CURRENT NURSE ──────────────────────────────
referralsRouter.get("/nurse", requireNurseAuth, async (req, res) => {
  try {
    const referrals = await DoctorReferral.find({ nurseId: req.nurse.nurseId })
      .sort({ createdAt: -1 })
      .limit(40)
      .lean();
    return res.json({ ok: true, referrals });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Unable to load nurse assignments." });
  }
});

// ── DOCTOR: LIST INCOMING PATIENT REFERRALS FROM NURSES ──────────────────────
referralsRouter.get("/doctor", requireDoctorAuth, async (req, res) => {
  try {
    const referrals = await DoctorReferral.find({ doctorId: req.doctor.doctorId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    return res.json({ ok: true, referrals });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Unable to load doctor referrals." });
  }
});

// ── DOCTOR: ACKNOWLEDGE / COMPLETE REFERRAL CARD ─────────────────────────────
referralsRouter.patch("/:id/status", requireDoctorAuth, async (req, res) => {
  try {
    const status = String(req.body?.status || "").trim();
    if (!["Acknowledged", "Completed"].includes(status)) {
      return res.status(400).json({ ok: false, message: "Invalid status value." });
    }
    const updates = { status };
    if (status === "Acknowledged") updates.acknowledgedAt = new Date();
    if (status === "Completed") updates.completedAt = new Date();

    const updated = await DoctorReferral.findOneAndUpdate(
      { _id: req.params.id, doctorId: req.doctor.doctorId },
      { $set: updates },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ ok: false, message: "Referral record not found." });
    }
    broadcastBookingEvent(
      "nurse_doctor_referral",
      { referral: updated },
      (c) =>
        (c.role === "doctor" && c.doctorId === updated.doctorId) ||
        (c.role === "nurse" && c.nurseId === updated.nurseId)
    );
    return res.json({ ok: true, referral: updated });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Unable to update referral status." });
  }
});

module.exports = { referralsRouter };
