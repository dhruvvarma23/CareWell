const express = require("express");
const mongoose = require("mongoose");
const Nurse = require("../models/Nurse");
const { sendMail } = require("../services/mailService");

const nursesRouter = express.Router();

function generatePassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let pass = "Nurse@";
  for (let i = 0; i < 4; i++) {
    pass += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  for (let i = 0; i < 2; i++) {
    pass += Math.floor(Math.random() * 10).toString();
  }
  return pass;
}

function normalizePhoneDigits(val) {
  const digits = String(val || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

async function findDuplicateNurseByPhone(rawPhone) {
  const norm = normalizePhoneDigits(rawPhone);
  if (!norm) return null;
  const nurses = await Nurse.find({ phone: { $exists: true, $ne: "" } }, "nurseId name phone");
  return nurses.find(n => normalizePhoneDigits(n.phone) === norm) || null;
}

async function generateNextNurseId() {
  const nurses = await Nurse.find({}, "nurseId");
  let maxNum = 100;
  for (const n of nurses) {
    const match = String(n.nurseId || "").match(/^CW-N-(\d+)$/i);
    if (match) {
      const num = parseInt(match[1], 10);
      if (num > maxNum) maxNum = num;
    }
  }
  let candidateNum = maxNum + 1;
  while (await Nurse.exists({ nurseId: `CW-N-${candidateNum}` })) {
    candidateNum += 1;
  }
  return `CW-N-${candidateNum}`;
}

// In-memory OTP storage for nurse registration (10-minute expiry)
const nurseEmailOtps = new Map();

// Route: Send Nurse Registration Email OTP
nursesRouter.post("/send-email-otp", async (req, res) => {
  try {
    const { email, nurseName } = req.body || {};
    if (!email || !String(email).trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: "A valid email address is required." });
    }

    const cleanEmail = String(email).trim().toLowerCase();

    // Check if email is already registered to another nurse
    const existingNurse = await Nurse.findOne({ email: cleanEmail });
    if (existingNurse) {
      return res.status(409).json({
        success: false,
        code: "DUPLICATE_EMAIL",
        message: `Email ${cleanEmail} is already registered to nurse ${existingNurse.name} (ID: ${existingNurse.nurseId || existingNurse._id}).`
      });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000;

    nurseEmailOtps.set(cleanEmail, { otp, expiresAt, verified: false });

    try {
      await sendMail({
        to: cleanEmail,
        subject: `CareWell Nurse Verification Code: ${otp}`,
        title: "CareWell Email Verification",
        heading: "Nurse Email Verification",
        message: `
          <p>Hello ${nurseName ? String(nurseName).trim() : "Staff Nurse"},</p>
          <p>Your 6-digit email verification code for CareWell Nurse Registration is:</p>
          <div style="background:#fdf2f8; border:2px dashed #db2777; border-radius:12px; padding:18px 24px; text-align:center; margin:24px 0;">
            <span style="font-family:monospace; font-size:32px; font-weight:800; letter-spacing:8px; color:#be185d;">${otp}</span>
          </div>
          <p style="font-size:14px; color:#64748b;">This code expires in 10 minutes. If you did not request this, please ignore this email.</p>
        `,
      });
    } catch (mailErr) {
      console.warn("[NURSE EMAIL OTP NOTICE]", mailErr.message);
    }

    return res.json({
      success: true,
      message: `Verification code sent to ${cleanEmail}. Please check your inbox.`,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Route: Verify Nurse Registration Email OTP
nursesRouter.post("/verify-email-otp", async (req, res) => {
  try {
    const { email, otp } = req.body || {};
    if (!email || !otp) {
      return res.status(400).json({ success: false, message: "Email and OTP code are required." });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanOtp = String(otp).trim();
    const record = nurseEmailOtps.get(cleanEmail);

    if (!record) {
      return res.status(400).json({
        success: false,
        message: "No verification code was requested for this email or it has expired.",
      });
    }

    if (Date.now() > record.expiresAt) {
      nurseEmailOtps.delete(cleanEmail);
      return res.status(400).json({
        success: false,
        message: "Verification code has expired. Please request a new OTP.",
      });
    }

    if (record.otp !== cleanOtp) {
      return res.status(400).json({
        success: false,
        message: "Invalid verification code. Please check and retry.",
      });
    }

    record.verified = true;
    nurseEmailOtps.set(cleanEmail, record);

    return res.json({
      success: true,
      message: "Email address verified successfully!",
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// GET all nurses (auto-computes live dutyStatus/status from working time unless manually overridden)
nursesRouter.get("/", async (req, res) => {
  try {
    const now = new Date();
    const nurses = await Nurse.find().sort({ createdAt: -1 });
    for (const n of nurses) {
      if (["Suspended", "Terminated", "Pending"].includes(n.status)) continue;
      if (!n.dutyManualOverride) {
        const shiftCheck = isNurseWithinShiftHours(n.workTime, now);
        const expectedDuty = shiftCheck.inShift ? "ON" : "OFF";
        const expectedStatus = shiftCheck.inShift ? "Active" : "Off Duty";
        if (n.dutyStatus !== expectedDuty || n.status !== expectedStatus) {
          n.dutyStatus = expectedDuty;
          n.status = expectedStatus;
          await Nurse.updateOne({ _id: n._id }, { $set: { dutyStatus: expectedDuty, status: expectedStatus } }).catch(() => {});
        }
      }
    }
    return res.json({ success: true, nurses });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
    }
    return res.status(500).json({ success: false, message: err.message });
  }
});

async function generateUniqueNurseUsername(name, preferred) {
  if (preferred && String(preferred).trim()) {
    const cleanPref = String(preferred).trim();
    const existing = await Nurse.findOne({ username: cleanPref });
    if (!existing) return cleanPref;
  }
  const cleanName = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "staff";
  for (let i = 0; i < 100; i++) {
    const candidate = `nurse_${cleanName}_${Math.floor(100 + Math.random() * 900)}`;
    const existing = await Nurse.findOne({ username: candidate });
    if (!existing) return candidate;
  }
  return `nurse_${cleanName}_${Date.now().toString().slice(-6)}`;
}

async function createNurseAccount(data = {}) {
  const {
    name, dob, age, gender, bloodGroup, email, phone, altPhone,
    place, state, city, area, nearestStation, homeVisit, workTime,
    experience, specialty, specialties, fullAddress, reference, refNote,
    aadhaarPhoto, panPhoto, role, education, degrees, certificates,
    kycDocuments, workplaces, photo, shortDescription, username,
    password, status, aadhaarNumber, panNumber,
  } = data;

  if (!name || !String(name).trim()) {
    const err = new Error("Nurse name is required.");
    err.statusCode = 400;
    throw err;
  }

  const cleanEmail = email ? String(email).trim().toLowerCase() : "";
  if (cleanEmail) {
    const dupEmail = await Nurse.findOne({ email: cleanEmail });
    if (dupEmail) {
      const err = new Error(`A nurse with email ${cleanEmail} is already registered (${dupEmail.name}, ID: ${dupEmail.nurseId}).`);
      err.statusCode = 409;
      err.code = "DUPLICATE_EMAIL";
      throw err;
    }
  }

  const normPhone = normalizePhoneDigits(phone);
  if (normPhone) {
    const dupPhone = await findDuplicateNurseByPhone(phone);
    if (dupPhone) {
      const err = new Error(`A nurse with mobile number ${phone} is already registered (${dupPhone.name}, ID: ${dupPhone.nurseId}).`);
      err.statusCode = 409;
      err.code = "DUPLICATE_PHONE";
      throw err;
    }
  }

  const normAltPhone = normalizePhoneDigits(altPhone);
  if (normAltPhone) {
    if (normPhone && normAltPhone === normPhone) {
      const err = new Error("Alternate contact number cannot be the same as primary contact number.");
      err.statusCode = 400;
      err.code = "SAME_PHONE_NUMBERS";
      throw err;
    }
    const dupAltPhone = await findDuplicateNurseByPhone(altPhone);
    if (dupAltPhone) {
      const err = new Error(`The alternate number ${altPhone} is already in use as primary mobile by nurse ${dupAltPhone.name} (ID: ${dupAltPhone.nurseId}).`);
      err.statusCode = 409;
      err.code = "DUPLICATE_ALT_PHONE";
      throw err;
    }
  }

  const cleanAadhaar = aadhaarNumber ? String(aadhaarNumber).replace(/\D/g, "") : "";
  if (cleanAadhaar && cleanAadhaar.length === 12) {
    const dupAadhaar = await Nurse.findOne({ aadhaarNumber: cleanAadhaar });
    if (dupAadhaar) {
      const err = new Error(`A nurse with Aadhaar number ending in ${cleanAadhaar.slice(-4)} is already registered (${dupAadhaar.name}, ID: ${dupAadhaar.nurseId}).`);
      err.statusCode = 409;
      err.code = "DUPLICATE_AADHAAR";
      throw err;
    }
  }

  const cleanPan = panNumber ? String(panNumber).trim().toUpperCase() : "";
  if (cleanPan) {
    const dupPan = await Nurse.findOne({ panNumber: cleanPan });
    if (dupPan) {
      const err = new Error(`A nurse with PAN number ${cleanPan} is already registered (${dupPan.name}, ID: ${dupPan.nurseId}).`);
      err.statusCode = 409;
      err.code = "DUPLICATE_PAN";
      throw err;
    }
  }

  const nurseId = await generateNextNurseId();
  const finalUsername = await generateUniqueNurseUsername(name, username);
  const finalPassword = (password && String(password).trim()) ? String(password).trim() : generatePassword();

  const newNurse = new Nurse({
    nurseId,
    name: String(name).trim(),
    dob: dob ? String(dob).trim() : "",
    age: age ? Number(age) : null,
    gender: gender ? String(gender).trim() : "Female",
    bloodGroup: bloodGroup ? String(bloodGroup).trim() : "",
    email: cleanEmail,
    emailVerified: true,
    phone: phone ? String(phone).trim() : "",
    altPhone: altPhone ? String(altPhone).trim() : "",
    place: (area || city || place) ? String(area || city || place).trim() : "",
    state: state ? String(state).trim() : "",
    city: city ? String(city).trim() : "",
    area: (area || city || place) ? String(area || city || place).trim() : "",
    nearestStation: nearestStation ? String(nearestStation).trim() : "",
    homeVisit: homeVisit === true || homeVisit === "true",
    workTime: workTime ? String(workTime).trim() : "Full Time (24x7)",
    experience: experience ? String(experience).trim() : "1",
    specialty: specialty || role || "General Clinical Care",
    specialties: Array.isArray(specialties) ? specialties : (specialty ? [specialty] : []),
    fullAddress: fullAddress ? String(fullAddress).trim() : "",
    reference: reference ? String(reference).trim() : "",
    refNote: refNote ? String(refNote).trim() : "",
    aadhaarPhoto: aadhaarPhoto || "",
    aadhaarNumber: cleanAadhaar,
    panPhoto: panPhoto || "",
    panNumber: cleanPan,
    role: role || specialty || "Home Care Nurse",
    education: education || "B.Sc Nursing",
    degrees: Array.isArray(degrees) ? degrees : [],
    certificates: Array.isArray(certificates) ? certificates : [],
    kycDocuments: kycDocuments || {},
    workplaces: Array.isArray(workplaces) ? workplaces : [],
    photo: photo || "",
    shortDescription: shortDescription ? String(shortDescription).trim() : "",
    username: finalUsername,
    password: finalPassword,
    status: status || "Active",
  });

  await newNurse.save();
  return { nurse: newNurse, nurseId, username: finalUsername, password: finalPassword };
}

// POST add new nurse
nursesRouter.post("/", async (req, res) => {
  try {
    const created = await createNurseAccount(req.body || {});
    const { nurse: newNurse, nurseId } = created;

    // Send credentials email if valid email is provided
    let emailSent = false;
    if (newNurse.email && newNurse.email.includes("@")) {
      try {
        await sendMail({
          to: newNurse.email,
          subject: "Welcome to CareWell — Your Staff Account Credentials",
          title: "CareWell Nurse Staff Access",
          heading: `Welcome to CareWell, ${newNurse.name}!`,
          message: `
            <p>You have been officially registered as a <strong>Clinical Nurse</strong> on the CareWell Healthcare System.</p>
            <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:18px 24px; margin:24px 0;">
              <p style="margin:0 0 10px; font-size:15px; color:#475569;"><strong>Your Staff ID:</strong> <span style="font-family:monospace; color:#0b4f8c; font-size:16px;">${nurseId}</span></p>
              <p style="margin:0 0 10px; font-size:15px; color:#475569;"><strong>Your User ID:</strong> <span style="font-family:monospace; color:#0b4f8c; font-size:16px;">${newNurse.username}</span></p>
              <p style="margin:0; font-size:15px; color:#475569;"><strong>Temporary Password:</strong> <span style="font-family:monospace; color:#0b4f8c; font-size:16px; font-weight:700;">${newNurse.password}</span></p>
            </div>
            <p style="color:#64748b; font-size:14px;">Use these credentials to log in to the CareWell portal. For security reasons, please update your password after your initial login.</p>
          `,
          ctaLabel: "Login to CareWell",
          ctaUrl: "http://localhost:3000",
        });
        emailSent = true;
      } catch (mailErr) {
        console.warn("[NURSE ADD EMAIL NOTICE]", mailErr.message);
      }
    }

    return res.status(201).json({
      success: true,
      message: `Nurse ${newNurse.name} added successfully!`,
      nurse: newNurse,
      credentials: {
        nurseId,
        username: newNurse.username,
        password: newNurse.password,
        email: newNurse.email,
        emailSent,
      },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
    }
    return res.status(500).json({ success: false, message: err.message });
  }
});

function parseClockTokenToMinutes(token) {
  const m = String(token || "")
    .trim()
    .match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const mer = m[3] ? m[3].toUpperCase() : "";
  if (Number.isNaN(hour) || Number.isNaN(min) || min < 0 || min > 59) return null;
  if (mer === "AM") {
    if (hour === 12) hour = 0;
  } else if (mer === "PM") {
    if (hour < 12) hour += 12;
  }
  if (hour < 0 || hour > 23) return null;
  return hour * 60 + min;
}

function isNurseWithinShiftHours(workTime, now = new Date()) {
  const raw = String(workTime || "").trim();
  const lower = raw.toLowerCase();
  if (!raw || lower.includes("24x7") || lower.includes("24 hour") || lower.includes("full time")) {
    return { inShift: true, scheduleType: "24x7", label: raw || "Full Time (24x7)" };
  }
  if (lower.includes("flexible") || lower.includes("part time")) {
    return { inShift: true, scheduleType: "flexible", label: raw };
  }

  const rangeMatch = raw.match(/(\d{1,2}(?::\d{2})?\s*(?:AM|PM)?)\s*[-–to]+\s*(\d{1,2}(?::\d{2})?\s*(?:AM|PM)?)/i);
  if (rangeMatch) {
    const startMins = parseClockTokenToMinutes(rangeMatch[1]);
    const endMins = parseClockTokenToMinutes(rangeMatch[2]);
    if (startMins !== null && endMins !== null && startMins !== endMins) {
      const nowMins = now.getHours() * 60 + now.getMinutes();
      const inShift = endMins > startMins
        ? nowMins >= startMins && nowMins < endMins
        : nowMins >= startMins || nowMins < endMins;
      return { inShift, scheduleType: "window", label: raw, startMins, endMins };
    }
  }

  if (lower.includes("day")) {
    const nowMins = now.getHours() * 60 + now.getMinutes();
    return { inShift: nowMins >= 8 * 60 && nowMins < 20 * 60, scheduleType: "window", label: raw };
  }
  if (lower.includes("night")) {
    const nowMins = now.getHours() * 60 + now.getMinutes();
    return { inShift: nowMins >= 20 * 60 || nowMins < 8 * 60, scheduleType: "window", label: raw };
  }
  return { inShift: true, scheduleType: "default", label: raw };
}

// PATCH & POST /:id/duty — Toggle Duty ON/OFF or reset to automatic workTime schedule
async function handleUpdateNurseDuty(req, res) {
  try {
    const cleanId = String(req.params.id || "").trim();
    if (!cleanId) {
      return res.status(400).json({ success: false, message: "Nurse identifier is required." });
    }
    const isObjectId = mongoose.Types.ObjectId.isValid(cleanId);
    const query = isObjectId
      ? { $or: [{ _id: cleanId }, { nurseId: cleanId.toUpperCase() }, { username: cleanId }] }
      : { $or: [{ nurseId: cleanId.toUpperCase() }, { nurseId: new RegExp(`^${cleanId}$`, "i") }, { username: cleanId }] };

    const nurse = await Nurse.findOne(query);
    if (!nurse) {
      return res.status(404).json({ success: false, message: "Nurse not found." });
    }

    const reqDuty = String(req.body?.dutyStatus || "").trim().toUpperCase();
    const shiftCheck = isNurseWithinShiftHours(nurse.workTime, new Date());

    if (reqDuty === "AUTO") {
      nurse.dutyManualOverride = false;
      nurse.dutyStatus = shiftCheck.inShift ? "ON" : "OFF";
      nurse.status = shiftCheck.inShift ? "Active" : "Off Duty";
    } else if (reqDuty === "ON" || reqDuty === "OFF") {
      nurse.dutyStatus = reqDuty;
      nurse.status = reqDuty === "ON" ? "Active" : "Off Duty";
      nurse.dutyManualOverride = req.body?.manualOverride !== undefined ? Boolean(req.body.manualOverride) : true;
    } else {
      return res.status(400).json({ success: false, message: "dutyStatus must be ON, OFF, or AUTO." });
    }
    nurse.dutyUpdatedAt = new Date();
    await nurse.save();

    return res.json({
      success: true,
      dutyStatus: nurse.dutyStatus,
      status: nurse.status,
      dutyManualOverride: Boolean(nurse.dutyManualOverride),
      shiftCheck,
      message: `Duty status updated to ${nurse.dutyStatus}.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
}

nursesRouter.patch("/:id/duty", handleUpdateNurseDuty);
nursesRouter.post("/:id/duty", handleUpdateNurseDuty);

// DELETE nurse by ID (supports MongoDB _id or nurseId like CW-N-101, case-insensitive)
nursesRouter.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ success: false, message: "Nurse ID is required." });
    }
    const cleanId = String(id).trim();
    const isObjectId = mongoose.Types.ObjectId.isValid(cleanId);
    const query = isObjectId
      ? { $or: [{ _id: cleanId }, { nurseId: cleanId }, { nurseId: cleanId.toUpperCase() }] }
      : { $or: [{ nurseId: cleanId }, { nurseId: cleanId.toUpperCase() }, { nurseId: new RegExp(`^${cleanId}$`, "i") }] };

    const deleted = await Nurse.findOneAndDelete(query);
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Nurse not found." });
    }
    return res.json({ success: true, message: `Nurse ${deleted.name} [${deleted.nurseId}] deleted successfully.` });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
    }
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = { nursesRouter, createNurseAccount, isNurseWithinShiftHours };
