const crypto = require("crypto");
const os = require("os");
const express = require("express");
const Contribution = require("../models/Contribution");
const { createDoctorAccount, calculateAgeFromDob } = require("./doctors");
const { createNurseAccount } = require("./nurses");
const { sendMail } = require("../services/mailService");

const contributionsRouter = express.Router();

const TOKEN_EXPIRY_HOURS = Math.max(1, Number(process.env.REGISTRATION_TOKEN_EXPIRY_HOURS || 48));
const HEAD_ADMIN_EMAIL = process.env.HEAD_ADMIN_EMAIL || "seemaprajapati1998@gmail.com";

function hashToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
}

function generateRegistrationToken() {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

function resolveBaseOrigin(req) {
  if (process.env.APP_BASE_URL) {
    return String(process.env.APP_BASE_URL).replace(/\/+$/, "");
  }
  const forwardedProto = req.get("x-forwarded-proto");
  const host = req.get("x-forwarded-host") || req.get("host");
  if (host) {
    const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(String(host).trim());
    const proto = isLocalHost
      ? "http"
      : (forwardedProto ? String(forwardedProto).split(",")[0].trim() : (req.protocol || "http"));
    return `${proto}://${host}`;
  }
  const originHeader = req.get("origin");
  if (originHeader && /^https?:\/\//i.test(originHeader)) {
    return originHeader.replace(/\/+$/, "");
  }
  return "http://localhost:3000";
}

function resolveLanOrigin(baseOrigin) {
  if (process.env.APP_BASE_URL) return "";
  try {
    const parsed = new URL(baseOrigin);
    if (!/^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname)) return "";
    const portPart = parsed.port ? `:${parsed.port}` : "";
    const nets = os.networkInterfaces();
    for (const entries of Object.values(nets)) {
      for (const net of entries || []) {
        if (net && net.family === "IPv4" && !net.internal && net.address) {
          return `http://${net.address}${portPart}`;
        }
      }
    }
  } catch (e) {
    return "";
  }
  return "";
}

function normalizePhone10(val) {
  return String(val || "").replace(/\D/g, "");
}

function escapeHtml(val) {
  return String(val || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveEffectiveStage(doc) {
  const stage = doc.workflowStage;
  const now = new Date();
  if (
    stage === "DETAILS_COMPLETION_PENDING" &&
    doc.registrationTokenExpiresAt &&
    new Date(doc.registrationTokenExpiresAt) <= now
  ) {
    return "LINK_EXPIRED";
  }
  if (stage) return stage;
  if (doc.status === "Verified") return "FINAL_APPROVED";
  if (doc.status === "Rejected") return "REJECTED";
  return "INITIAL_APPLICATION_PENDING";
}

function sanitizeContribution(doc) {
  if (!doc) return null;
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  const effectiveStage = resolveEffectiveStage(obj);
  const expiresAt = obj.registrationTokenExpiresAt ? new Date(obj.registrationTokenExpiresAt) : null;
  const hasActiveToken = Boolean(
    effectiveStage === "DETAILS_COMPLETION_PENDING" &&
      obj.registrationTokenHash &&
      expiresAt &&
      expiresAt > new Date() &&
      !obj.registrationTokenUsedAt
  );

  delete obj.generatedPassword;
  delete obj.registrationTokenHash;

  return {
    ...obj,
    workflowStage: effectiveStage,
    hasActiveToken,
    isLinkExpired: effectiveStage === "LINK_EXPIRED",
  };
}

function getHeadAdminRecipients() {
  const recipients = [];
  const pushEmail = (val) => {
    const clean = String(val || "").trim().toLowerCase();
    if (clean && clean.includes("@") && !recipients.includes(clean)) {
      recipients.push(clean);
    }
  };
  pushEmail(HEAD_ADMIN_EMAIL);
  pushEmail(process.env.MAIL_TO);
  return recipients;
}

function validateStage2DoctorPayload(body = {}) {
  const errors = [];
  const fieldErrors = {};

  const setErr = (field, msg) => {
    if (!fieldErrors[field]) fieldErrors[field] = msg;
    errors.push(msg);
  };

  const name = String(body.name || "").trim();
  const dob = String(body.dob || "").trim();
  const gender = String(body.gender || "").trim();
  const bloodGroup = String(body.bloodGroup || "").trim();
  const phone = String(body.phone || "").trim();
  const altPhone = String(body.altPhone || "").trim();
  const clinicName = String(body.clinicName || "").trim();
  const clinicAddress = String(body.clinicAddress || "").trim();
  const nearestStation = String(body.nearestStation || "").trim();
  const specialty = String(body.specialty || "").trim();
  const shortDescription = String(body.shortDescription || "").trim();
  const workingMode = String(body.workingMode || "24h").trim();
  const workStart = String(body.workStart || "").trim();
  const workEnd = String(body.workEnd || "").trim();
  const workingTimeInput = String(body.workingTime || body.workingHours || "").trim();

  if (!name) setErr("name", "Doctor full name is required.");

  let computedAge = null;
  if (!dob) {
    setErr("dob", "Date of Birth is required.");
  } else {
    computedAge = calculateAgeFromDob(dob);
    if (computedAge === null || Number.isNaN(computedAge)) {
      setErr("dob", "Please enter a valid Date of Birth.");
    } else if (computedAge < 22) {
      setErr("dob", `Doctor must be at least 22 years old (Calculated age: ${computedAge} yrs).`);
    }
  }

  if (!gender || !["Female", "Male", "Other"].includes(gender)) {
    setErr("gender", "Please select gender (Female, Male, or Other).");
  }

  const phoneDigits = normalizePhone10(phone);
  if (!phoneDigits || phoneDigits.length !== 10) {
    setErr("phone", "Enter a valid 10-digit primary mobile number.");
  }

  const altDigits = normalizePhone10(altPhone);
  if (altPhone && altDigits.length !== 10) {
    setErr("altPhone", "Alternate mobile number must be exactly 10 digits.");
  } else if (altDigits && phoneDigits && altDigits === phoneDigits) {
    setErr("altPhone", "Alternate contact number cannot be the same as primary contact number.");
  }

  if (!clinicName) setErr("clinicName", "Clinic / Hospital Name is required.");
  if (!clinicAddress) setErr("clinicAddress", "Full Clinic / Hospital Address is required.");

  const hasHomeVisit = body.homeVisit === true || body.homeVisit === false || body.homeVisit === "true" || body.homeVisit === "false";
  const homeVisitBool = body.homeVisit === true || body.homeVisit === "true";
  if (!hasHomeVisit) {
    setErr("homeVisit", "Please indicate whether home visit is provided (Yes or No).");
  }

  const doctorPhoto = String(body.doctorPhoto || body.photo || "").trim();
  if (!doctorPhoto) {
    setErr("doctorPhoto", "Doctor profile photo is required.");
  }

  const clinicPhotos = Array.isArray(body.clinicPhotos)
    ? body.clinicPhotos.map((p) => String(p || "").trim()).filter(Boolean)
    : [];
  if (clinicPhotos.length < 4) {
    setErr("clinicPhotos", "All 4 clinic photos are required (Exterior, Reception, Waiting Area, Consultation Room).");
  }

  const rawCerts = Array.isArray(body.certificates) ? body.certificates : [];
  const certificates = rawCerts
    .map((c, idx) => ({
      name: String((c && c.name) || `Certificate ${idx + 1}`).trim(),
      file: String((c && (c.file || c.url)) || "").trim(),
      url: String((c && (c.url || c.file)) || "").trim(),
      description: String((c && c.description) || "").trim(),
    }))
    .filter((c) => Boolean(c.file));
  if (certificates.length === 0) {
    setErr("certificates", "Please upload at least one medical qualification / registration certificate.");
  }

  if (body.experience === "" || body.experience === undefined || body.experience === null || Number.isNaN(Number(body.experience))) {
    setErr("experience", "Years of clinical experience is required.");
  }
  const expNum = Math.max(0, Number(body.experience) || 0);
  if (computedAge !== null && computedAge >= 22) {
    const maxAllowedExp = Math.max(0, computedAge - 22);
    if (expNum > maxAllowedExp) {
      setErr(
        "experience",
        `Invalid experience (${expNum} yrs). A doctor aged ${computedAge} yrs can have at most ${maxAllowedExp} years of experience.`
      );
    }
  }

  let finalWorkingTime = workingTimeInput || "24 Hours";
  if (workingMode === "custom") {
    if (!workStart || !workEnd) {
      setErr("workingTime", "Please specify both Start Time and End Time for custom working hours.");
    } else if (workStart === workEnd) {
      setErr("workingTime", "Start Time and End Time cannot be the same.");
    } else {
      finalWorkingTime = workingTimeInput || `${workStart} – ${workEnd}`;
    }
  } else if (workingMode === "24h") {
    finalWorkingTime = "24 Hours";
  }

  return {
    valid: errors.length === 0,
    errors,
    fieldErrors,
    normalized: {
      name,
      dob,
      age: computedAge,
      gender,
      bloodGroup,
      phone: phoneDigits || phone,
      altPhone: altDigits || "",
      clinicName,
      clinicAddress,
      nearestStation,
      homeVisit: homeVisitBool,
      photo: doctorPhoto,
      clinicPhoto: clinicPhotos[0] || "",
      clinicPhotos: clinicPhotos.slice(0, 4),
      certificates,
      experience: String(expNum),
      workingHours: finalWorkingTime,
      workingMode: workingMode === "custom" ? "custom" : "24h",
      workStart: workingMode === "custom" ? workStart : "",
      workEnd: workingMode === "custom" ? workEnd : "",
      specialty: specialty || "General Physician",
      shortDescription,
    },
  };
}

function validateStage2NursePayload(body = {}) {
  const errors = [];
  const fieldErrors = {};

  const setErr = (field, msg) => {
    if (!fieldErrors[field]) fieldErrors[field] = msg;
    errors.push(msg);
  };

  const name = String(body.name || "").trim();
  const dob = String(body.dob || "").trim();
  const gender = String(body.gender || "Female").trim();
  const bloodGroup = String(body.bloodGroup || "").trim();
  const phone = String(body.phone || "").trim();
  const altPhone = String(body.altPhone || "").trim();
  const workplaceType = String(body.workplaceType || body.role || "").trim();
  const specialties = Array.isArray(body.specialties)
    ? body.specialties.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  const education = String(body.education || "").trim();
  const workTime = String(body.workTime || body.workingHours || "").trim();
  const fullAddress = String(body.fullAddress || "").trim();
  const place = String(body.place || body.area || body.city || "").trim();
  const nearestStation = String(body.nearestStation || "").trim();
  const reference = String(body.reference || "").trim();
  const refNote = String(body.refNote || "").trim();
  const shortDescription = String(body.shortDescription || "").trim();

  if (!name) setErr("name", "Nurse full name is required.");

  let computedAge = null;
  if (!dob) {
    setErr("dob", "Date of Birth is required.");
  } else {
    computedAge = calculateAgeFromDob(dob);
    if (computedAge === null || Number.isNaN(computedAge)) {
      setErr("dob", "Please enter a valid Date of Birth.");
    } else if (computedAge < 18) {
      setErr("dob", `Nurse must be at least 18 years old (Calculated age: ${computedAge} yrs).`);
    }
  }

  if (!["Female", "Male", "Other"].includes(gender)) {
    setErr("gender", "Please select a valid gender.");
  }

  const phoneDigits = normalizePhone10(phone);
  if (!phoneDigits || phoneDigits.length !== 10) {
    setErr("phone", "Enter a valid 10-digit primary mobile number.");
  }

  const altDigits = normalizePhone10(altPhone);
  if (altPhone && altDigits.length !== 10) {
    setErr("altPhone", "Alternate mobile number must be exactly 10 digits.");
  } else if (altDigits && phoneDigits && altDigits === phoneDigits) {
    setErr("altPhone", "Alternate contact number cannot be the same as primary contact number.");
  }

  if (!workplaceType) setErr("role", "Please select a Nursing Role / Specialization.");
  if (specialties.length === 0) setErr("specialties", "Please select at least one clinical specialty / skill.");
  if (!education) setErr("education", "Highest Qualification / Education is required.");

  if (body.experience === "" || body.experience === undefined || body.experience === null || Number.isNaN(Number(body.experience))) {
    setErr("experience", "Years of nursing experience is required.");
  }
  const expNum = Math.max(0, Number(body.experience) || 0);

  if (!workTime) setErr("workTime", "Please select Working Shift / Availability.");
  if (!fullAddress) setErr("fullAddress", "Full Residential Address is required.");
  if (!place) setErr("place", "Area / City / Working Location is required.");

  const hasHomeVisit = body.homeVisit === true || body.homeVisit === false || body.homeVisit === "true" || body.homeVisit === "false";
  const homeVisitBool = body.homeVisit === true || body.homeVisit === "true";
  if (!hasHomeVisit) {
    setErr("homeVisit", "Please indicate whether home visit is available (Yes or No).");
  }

  const photo = String(body.photo || "").trim();
  if (!photo) setErr("photo", "Profile photograph is required.");

  const aadhaarPhoto = String(body.aadhaarPhoto || "").trim();
  if (!aadhaarPhoto) setErr("aadhaarPhoto", "Aadhaar Card document upload is required.");

  const panPhoto = String(body.panPhoto || "").trim();
  if (!panPhoto) setErr("panPhoto", "PAN Card document upload is required.");

  const rawCerts = Array.isArray(body.certificates) ? body.certificates : [];
  const certificates = rawCerts
    .map((c, idx) => ({
      name: String((c && c.name) || `Certificate ${idx + 1}`).trim(),
      file: String((c && (c.file || c.url)) || "").trim(),
      url: String((c && (c.url || c.file)) || "").trim(),
      description: String((c && c.description) || "").trim(),
    }))
    .filter((c) => Boolean(c.file));
  if (certificates.length === 0) {
    setErr("certificates", "Please upload at least one nursing degree or license certificate.");
  }

  return {
    valid: errors.length === 0,
    errors,
    fieldErrors,
    normalized: {
      name,
      dob,
      age: computedAge,
      gender,
      bloodGroup,
      phone: phoneDigits || phone,
      altPhone: altDigits || "",
      workplaceType,
      specialty: specialties[0] || workplaceType,
      specialties,
      education,
      experience: String(expNum),
      workTime,
      workingHours: workTime,
      fullAddress,
      place,
      nearestStation,
      homeVisit: homeVisitBool,
      reference,
      refNote,
      photo,
      aadhaarPhoto,
      panPhoto,
      certificates,
      shortDescription,
    },
  };
}

async function sendStage1ApprovalEmail({ contribution, completionUrl, lanCompletionUrl }) {
  const roleLabel = contribution.role === "doctor" ? "Medical Doctor" : "Clinical Nurse";
  const safeName = escapeHtml(contribution.name);
  const greetingPrefix = contribution.role === "doctor" ? "Dr. " : "";
  const isPublicHttps = /^https:\/\//i.test(completionUrl);

  return sendMail({
    to: contribution.email,
    subject: `CareWell – Initial ${roleLabel} Application Approved | Complete Your Profile`,
    title: "CareWell Stage 1 Application Approved",
    heading: `Congratulations, ${greetingPrefix}${safeName}!`,
    message: `
      <p>Dear ${greetingPrefix}${safeName},</p>
      <p>We are pleased to inform you that your initial application to join <strong>CareWell Healthcare</strong> as a <strong>${roleLabel}</strong> has been <strong>approved</strong> by the Head Administrator.</p>
      <p>To proceed to the final verification stage, please complete your remaining professional details and upload the required documents using the secure temporary link below.</p>
      <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:12px; padding:16px 20px; margin:20px 0;">
        <p style="margin:0 0 8px; font-size:14px; color:#166534;"><strong>Registered Role:</strong> ${roleLabel}</p>
        <p style="margin:0 0 8px; font-size:14px; color:#166534;"><strong>Registered Email:</strong> ${escapeHtml(contribution.email)}</p>
        <p style="margin:0; font-size:13px; color:#15803d;">This link is unique to your application, valid for <strong>${TOKEN_EXPIRY_HOURS} hours</strong>, and can be submitted <strong>only once</strong>.</p>
      </div>
      <div style="background:#f8fafc; border:1px solid #0b4f8c; border-radius:12px; padding:16px 18px; margin:18px 0;">
        <p style="margin:0 0 6px; font-size:13px; font-weight:700; color:#0f172a;">Click or Copy Registration Link (On Same Computer):</p>
        <p style="margin:0; font-size:13px; word-break:break-all; color:#0b4f8c; font-family:monospace;">${escapeHtml(completionUrl)}</p>
        ${lanCompletionUrl ? `
        <p style="margin:14px 0 6px; font-size:13px; font-weight:700; color:#0f172a;">Opening on Mobile / Another Device (Same Wi-Fi)?</p>
        <p style="margin:0; font-size:13px; word-break:break-all; color:#0b4f8c; font-family:monospace;">${escapeHtml(lanCompletionUrl)}</p>
        ` : ""}
      </div>
      <p style="font-size:12px; color:#64748b;">Note: Direct links above bypass email click-tracking redirects so local portals open reliably. Ensure CareWell backend server is running before opening.</p>
    `,
    ctaLabel: isPublicHttps ? "Complete Professional Details" : undefined,
    ctaUrl: isPublicHttps ? completionUrl : undefined,
  });
}

async function sendFinalSubmissionHeadAdminEmail({ contribution }) {
  const recipients = getHeadAdminRecipients();
  if (recipients.length === 0) return { sent: false, error: "No Head Admin email configured." };

  const roleLabel = contribution.role === "doctor" ? "Medical Doctor" : "Clinical Nurse";
  const safeName = escapeHtml(contribution.name);
  const safeEmail = escapeHtml(contribution.email);
  const safePhone = escapeHtml(contribution.phone || "N/A");

  await sendMail({
    to: recipients.join(", "),
    subject: "CareWell – Final Registration Details Submitted",
    title: "CareWell Final Registration Review Required",
    heading: `${roleLabel} Final Registration Submitted`,
    message: `
      <p>A <strong>${roleLabel}</strong> applicant has completed their professional registration details. Their application is now waiting for your final approval. Please review the submitted details in your Head Admin panel.</p>
      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:18px 22px; margin:20px 0;">
        <p style="margin:0 0 8px; font-size:14px; color:#0f172a;"><strong>Applicant Role:</strong> ${roleLabel}</p>
        <p style="margin:0 0 8px; font-size:14px; color:#0f172a;"><strong>Applicant Name:</strong> ${safeName}</p>
        <p style="margin:0 0 8px; font-size:14px; color:#475569;"><strong>Registered Email:</strong> ${safeEmail}</p>
        <p style="margin:0; font-size:14px; color:#475569;"><strong>Contact Number:</strong> ${safePhone}</p>
      </div>
      <p style="font-size:13px; color:#64748b;">Open the <strong>Notification</strong> section in your CareWell Head Admin Panel and inspect all uploaded documents and professional details before granting final approval.</p>
    `,
  });

  return { sent: true, error: "" };
}

async function sendFinalApprovalCredentialsEmail({ contribution, staffId, username, password, loginUrl, lanLoginUrl }) {
  const isDoctor = contribution.role === "doctor";
  const roleLabel = isDoctor ? "Medical Doctor" : "Clinical Nurse";
  const idLabel = isDoctor ? "Doctor ID" : "Nurse Staff ID";
  const safeName = escapeHtml(contribution.name);
  const isPublicHttps = /^https:\/\//i.test(loginUrl);

  return sendMail({
    to: contribution.email,
    subject: `Congratulations! Welcome to CareWell — Your ${roleLabel} Account Credentials`,
    title: `CareWell ${roleLabel} Account Activated`,
    heading: `Congratulations, ${isDoctor ? "Dr. " : ""}${safeName}!`,
    message: `
      <p>We are delighted to inform you that your final registration as a <strong>${roleLabel}</strong> at <strong>CareWell Healthcare</strong> has been <strong>approved</strong>.</p>
      <p>Your official staff account is now active. Below are your verified login credentials:</p>
      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:20px 24px; margin:22px 0;">
        <p style="margin:0 0 10px; font-size:15px; color:#475569;"><strong>Role:</strong> ${roleLabel}</p>
        <p style="margin:0 0 10px; font-size:15px; color:#475569;"><strong>${idLabel}:</strong> <span style="font-family:monospace; color:#0b4f8c; font-size:17px; font-weight:700;">${escapeHtml(staffId)}</span></p>
        <p style="margin:0 0 10px; font-size:15px; color:#475569;"><strong>User ID:</strong> <span style="font-family:monospace; color:#0b4f8c; font-size:17px; font-weight:700;">${escapeHtml(username)}</span></p>
        <p style="margin:0; font-size:15px; color:#475569;"><strong>Password:</strong> <span style="font-family:monospace; color:#0b4f8c; font-size:17px; font-weight:700;">${escapeHtml(password)}</span></p>
      </div>
      <div style="background:#f8fafc; border:1px solid #0b4f8c; border-radius:12px; padding:14px 18px; margin:16px 0;">
        <p style="margin:0 0 6px; font-size:13px; font-weight:700; color:#0f172a;">Direct Portal Login Link:</p>
        <p style="margin:0; font-size:13px; word-break:break-all; color:#0b4f8c; font-family:monospace;">${escapeHtml(loginUrl)}</p>
        ${lanLoginUrl ? `
        <p style="margin:12px 0 6px; font-size:13px; font-weight:700; color:#0f172a;">Mobile / Wi-Fi Login Link:</p>
        <p style="margin:0; font-size:13px; word-break:break-all; color:#0b4f8c; font-family:monospace;">${escapeHtml(lanLoginUrl)}</p>
        ` : ""}
      </div>
      <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:10px; padding:14px 18px; margin:16px 0; font-size:13px; color:#92400e;">
        <strong>Login &amp; Security Instructions:</strong>
        <ul style="margin:8px 0 0; padding-left:18px; line-height:1.6;">
          <li>Sign in using your <strong>User ID</strong> (or Staff ID / registered email) and password on the CareWell Login page.</li>
          <li>For your account security, please navigate to <strong>My Account</strong> after your first login and update your password using email OTP verification.</li>
        </ul>
      </div>
    `,
    ctaLabel: isPublicHttps ? "Login to CareWell Portal" : undefined,
    ctaUrl: isPublicHttps ? loginUrl : undefined,
  });
}

// 1. Stage One – Initial Application Submission (Landing Page Contribute Form)
contributionsRouter.post("/", async (req, res) => {
  try {
    const {
      role,
      name,
      email,
      phone,
      place,
      age,
      workplaceType,
      clinicName,
      clinicAddress,
      workingHours,
      experience,
      specialty,
      photo,
      clinicPhoto,
      shortDescription,
    } = req.body || {};

    if (!role || !["nurse", "doctor"].includes(role)) {
      return res.status(400).json({ success: false, message: "Valid role (nurse or doctor) is required." });
    }
    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: "Full Name is required." });
    }
    if (!email || !String(email).trim() || !email.includes("@")) {
      return res.status(400).json({ success: false, message: "A valid Email address is required." });
    }

    const contribution = new Contribution({
      role,
      name: String(name).trim(),
      email: String(email).trim().toLowerCase(),
      phone: phone ? String(phone).trim() : "",
      place: place ? String(place).trim() : "",
      age: age ? Number(age) : null,
      workplaceType: workplaceType || "",
      clinicName: clinicName ? String(clinicName).trim() : "",
      clinicAddress: clinicAddress ? String(clinicAddress).trim() : "",
      workingHours: workingHours ? String(workingHours).trim() : "24 Hours",
      experience: experience ? String(experience).trim() : "0",
      specialty: specialty ? String(specialty).trim() : (role === "doctor" ? "General Physician" : "Clinical Nurse"),
      photo: photo || "",
      clinicPhoto: clinicPhoto || "",
      shortDescription: shortDescription ? String(shortDescription).trim() : "",
      status: "Pending",
      workflowStage: "INITIAL_APPLICATION_PENDING",
    });

    await contribution.save();

    return res.status(201).json({
      success: true,
      message: "Your initial application has been submitted! After Head Admin review, you will receive an email link to complete your full professional details.",
      contributionId: contribution._id,
      workflowStage: contribution.workflowStage,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 2. GET all contributions with optional filtering (Sanitized — never leaks passwords or token hashes)
contributionsRouter.get("/", async (req, res) => {
  try {
    // Sync any newly expired Stage 1 completion tokens cleanly
    await Contribution.updateMany(
      {
        workflowStage: "DETAILS_COMPLETION_PENDING",
        registrationTokenExpiresAt: { $lte: new Date() },
      },
      { $set: { workflowStage: "LINK_EXPIRED" } }
    );

    const { role, status, workflowStage, search } = req.query;
    const filter = {};

    if (role && ["nurse", "doctor"].includes(role)) {
      filter.role = role;
    }
    if (status && ["Pending", "Verified", "Unverified", "Blocked", "Rejected"].includes(status)) {
      filter.status = status;
    }
    if (workflowStage && String(workflowStage).trim()) {
      filter.workflowStage = String(workflowStage).trim();
    }
    if (search && String(search).trim()) {
      const q = String(search).trim();
      filter.$or = [
        { name: { $regex: q, $options: "i" } },
        { email: { $regex: q, $options: "i" } },
        { phone: { $regex: q, $options: "i" } },
        { clinicName: { $regex: q, $options: "i" } },
        { specialty: { $regex: q, $options: "i" } },
        { accountStaffId: { $regex: q, $options: "i" } },
      ];
    }

    const contributions = await Contribution.find(filter)
      .select("-generatedPassword -registrationTokenHash")
      .sort({ createdAt: -1 });

    return res.json({
      success: true,
      contributions: contributions.map(sanitizeContribution),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 3. Validate temporary completion link & return safe prefill (NO DB ID, NO password, NO token hash)
contributionsRouter.get("/registration-session/:token", async (req, res) => {
  try {
    const rawToken = String(req.params.token || "").trim();
    if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
      return res.status(404).json({
        success: false,
        code: "TOKEN_INVALID",
        message: "This registration completion link is invalid.",
      });
    }

    const tokenHash = hashToken(rawToken);
    const contribution = await Contribution.findOne({ registrationTokenHash: tokenHash }).select(
      "-generatedPassword -registrationTokenHash"
    );

    if (!contribution) {
      return res.status(404).json({
        success: false,
        code: "TOKEN_INVALID_OR_USED",
        message: "This registration link is invalid or has already been submitted.",
      });
    }

    const stage = resolveEffectiveStage(contribution);
    if (stage === "REJECTED" || contribution.status === "Rejected") {
      return res.status(410).json({
        success: false,
        code: "APPLICATION_REJECTED",
        message: "This application is no longer active.",
      });
    }

    if (
      contribution.registrationTokenUsedAt ||
      ["FINAL_APPROVAL_PENDING", "PROCESSING_FINAL_APPROVAL", "FINAL_APPROVED"].includes(stage)
    ) {
      return res.status(410).json({
        success: false,
        code: "TOKEN_ALREADY_USED",
        message: "You have already submitted your professional details. Your application is under Head Admin review.",
      });
    }

    if (
      stage === "LINK_EXPIRED" ||
      !contribution.registrationTokenExpiresAt ||
      new Date(contribution.registrationTokenExpiresAt) <= new Date()
    ) {
      if (contribution.workflowStage !== "LINK_EXPIRED") {
        await Contribution.updateOne({ _id: contribution._id }, { $set: { workflowStage: "LINK_EXPIRED" } });
      }
      return res.status(410).json({
        success: false,
        code: "LINK_EXPIRED",
        message: "This temporary registration link has expired. Please request a fresh link from CareWell Head Admin.",
      });
    }

    if (stage !== "DETAILS_COMPLETION_PENDING") {
      return res.status(410).json({
        success: false,
        code: "TOKEN_INVALID",
        message: "This registration link is no longer valid.",
      });
    }

    return res.json({
      success: true,
      session: {
        role: contribution.role,
        name: contribution.name || "",
        email: contribution.email || "",
        phone: contribution.phone || "",
        place: contribution.place || "",
        workplaceType: contribution.workplaceType || "",
        clinicName: contribution.clinicName || "",
        clinicAddress: contribution.clinicAddress || "",
        workingHours: contribution.workingHours || "",
        experience: contribution.experience || "",
        specialty: contribution.specialty || "",
        photo: contribution.photo || "",
        clinicPhoto: contribution.clinicPhoto || "",
        shortDescription: contribution.shortDescription || "",
        expiresAt: contribution.registrationTokenExpiresAt,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// 4. Stage 2 Submission – Applicant submits role-specific professional details using one-time link
contributionsRouter.post("/registration-session/:token/submit", async (req, res) => {
  try {
    const rawToken = String(req.params.token || "").trim();
    if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
      return res.status(404).json({
        success: false,
        code: "TOKEN_INVALID",
        message: "Invalid registration completion link.",
      });
    }

    const tokenHash = hashToken(rawToken);
    const existing = await Contribution.findOne({ registrationTokenHash: tokenHash });
    if (!existing) {
      return res.status(404).json({
        success: false,
        code: "TOKEN_INVALID_OR_USED",
        message: "This registration link is invalid or has already been used.",
      });
    }

    const stage = resolveEffectiveStage(existing);
    if (stage === "REJECTED" || existing.status === "Rejected") {
      return res.status(410).json({
        success: false,
        code: "APPLICATION_REJECTED",
        message: "This application is no longer eligible for completion.",
      });
    }

    if (
      existing.registrationTokenUsedAt ||
      ["FINAL_APPROVAL_PENDING", "PROCESSING_FINAL_APPROVAL", "FINAL_APPROVED"].includes(stage)
    ) {
      return res.status(410).json({
        success: false,
        code: "TOKEN_ALREADY_USED",
        message: "This completion link has already been used.",
      });
    }

    const now = new Date();
    if (
      stage === "LINK_EXPIRED" ||
      !existing.registrationTokenExpiresAt ||
      new Date(existing.registrationTokenExpiresAt) <= now
    ) {
      await Contribution.updateOne({ _id: existing._id }, { $set: { workflowStage: "LINK_EXPIRED" } });
      return res.status(410).json({
        success: false,
        code: "LINK_EXPIRED",
        message: "This temporary registration link has expired.",
      });
    }

    if (stage !== "DETAILS_COMPLETION_PENDING") {
      return res.status(410).json({
        success: false,
        code: "TOKEN_INVALID",
        message: "This registration link is not active.",
      });
    }

    const validation =
      existing.role === "doctor"
        ? validateStage2DoctorPayload(req.body || {})
        : validateStage2NursePayload(req.body || {});

    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        message: validation.errors[0],
        errors: validation.errors,
        fieldErrors: validation.fieldErrors,
      });
    }

    const n = validation.normalized;
    const submittedAt = new Date();

    // Atomically mark token as consumed (single-use) and save all professional details
    const updated = await Contribution.findOneAndUpdate(
      {
        _id: existing._id,
        registrationTokenHash: tokenHash,
        registrationTokenUsedAt: null,
        workflowStage: "DETAILS_COMPLETION_PENDING",
        registrationTokenExpiresAt: { $gt: submittedAt },
      },
      {
        $set: {
          ...n,
          status: "Pending",
          workflowStage: "FINAL_APPROVAL_PENDING",
          registrationTokenUsedAt: submittedAt,
          registrationTokenHash: "",
          professionalDetailsSubmittedAt: submittedAt,
          professionalDetails: {
            role: existing.role,
            submittedAt,
            dob: n.dob,
            age: n.age,
            gender: n.gender,
            bloodGroup: n.bloodGroup,
            altPhone: n.altPhone,
            nearestStation: n.nearestStation,
            homeVisit: n.homeVisit,
            workingMode: n.workingMode || "",
            workStart: n.workStart || "",
            workEnd: n.workEnd || "",
            workTime: n.workTime || "",
            education: n.education || "",
            specialties: n.specialties || [],
            fullAddress: n.fullAddress || "",
            reference: n.reference || "",
            refNote: n.refNote || "",
            clinicPhotoCount: Array.isArray(n.clinicPhotos) ? n.clinicPhotos.length : 0,
            certificateCount: Array.isArray(n.certificates) ? n.certificates.length : 0,
            hasAadhaarPhoto: Boolean(n.aadhaarPhoto),
            hasPanPhoto: Boolean(n.panPhoto),
          },
        },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(410).json({
        success: false,
        code: "TOKEN_ALREADY_USED",
        message: "This registration link has already been submitted or expired.",
      });
    }

    let adminEmailSent = false;
    let adminEmailError = "";
    try {
      const mailResult = await sendFinalSubmissionHeadAdminEmail({ contribution: updated });
      adminEmailSent = mailResult.sent;
      adminEmailError = mailResult.error;
    } catch (mailErr) {
      adminEmailError = mailErr.message;
      console.warn("[STAGE 2 HEAD ADMIN EMAIL NOTICE]", mailErr.message);
    }

    return res.json({
      success: true,
      workflowStage: "FINAL_APPROVAL_PENDING",
      message: "Your professional details have been submitted successfully and are awaiting final approval from the Head Administrator.",
      adminEmailSent,
      adminEmailError,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

async function handleInitialApproval(req, res, { allowExpiredResend = false } = {}) {
  const { id } = req.params;
  const now = new Date();
  const { rawToken, tokenHash } = generateRegistrationToken();
  const expiresAt = new Date(now.getTime() + TOKEN_EXPIRY_HOURS * 3600 * 1000);

  const allowedStages = allowExpiredResend
    ? ["INITIAL_APPLICATION_PENDING", "DETAILS_COMPLETION_PENDING", "LINK_EXPIRED"]
    : ["INITIAL_APPLICATION_PENDING"];

  const stageFilter = allowExpiredResend
    ? {
        _id: id,
        status: { $nin: ["Verified", "Rejected", "Blocked"] },
        $or: [{ workflowStage: { $in: allowedStages } }, { workflowStage: { $exists: false } }],
      }
    : {
        _id: id,
        status: "Pending",
        $or: [{ workflowStage: "INITIAL_APPLICATION_PENDING" }, { workflowStage: { $exists: false } }],
      };

  const updated = await Contribution.findOneAndUpdate(
    stageFilter,
    {
      $set: {
        status: "Pending",
        workflowStage: "DETAILS_COMPLETION_PENDING",
        registrationTokenHash: tokenHash,
        registrationTokenExpiresAt: expiresAt,
        registrationTokenUsedAt: null,
        initialApprovedAt: now,
      },
    },
    { new: true }
  );

  if (!updated) {
    const existing = await Contribution.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    const stage = resolveEffectiveStage(existing);
    if (stage === "DETAILS_COMPLETION_PENDING") {
      return res.status(409).json({
        success: false,
        code: "AWAITING_DETAILS",
        message: "Initial approval was already sent. Waiting for applicant to submit remaining professional details.",
      });
    }
    if (stage === "FINAL_APPROVAL_PENDING") {
      return res.status(409).json({
        success: false,
        code: "READY_FOR_FINAL_APPROVAL",
        message: "Applicant has already submitted full professional details. Use Final Approval instead.",
      });
    }
    return res.status(409).json({
      success: false,
      code: "INVALID_STAGE_TRANSITION",
      message: `Cannot perform initial approval from stage ${stage}.`,
    });
  }

  const baseOrigin = resolveBaseOrigin(req);
  const lanOrigin = resolveLanOrigin(baseOrigin);
  const completionUrl = `${baseOrigin}/complete-registration.html?token=${rawToken}`;
  const lanCompletionUrl = lanOrigin ? `${lanOrigin}/complete-registration.html?token=${rawToken}` : "";

  let emailSent = false;
  let emailError = "";
  if (updated.email && updated.email.includes("@")) {
    try {
      await sendStage1ApprovalEmail({ contribution: updated, completionUrl, lanCompletionUrl });
      emailSent = true;
    } catch (mailErr) {
      emailError = mailErr.message;
      console.warn("[STAGE 1 APPROVAL EMAIL NOTICE]", mailErr.message);
    }
  }

  const roleLabel = updated.role === "doctor" ? "Doctor" : "Nurse";
  return res.json({
    success: true,
    stage: "DETAILS_COMPLETION_PENDING",
    message: emailSent
      ? `Initial approval granted for ${updated.name} (${roleLabel}). A secure one-time completion link has been emailed to ${updated.email}.`
      : `Initial approval granted for ${updated.name} (${roleLabel}), awaiting full details submission.${emailError ? " Email notice: " + emailError : ""}`,
    contribution: sanitizeContribution(updated),
    emailSent,
    emailError,
  });
}

async function handleFinalApproval(req, res) {
  const { id } = req.params;

  const existing = await Contribution.findById(id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Application not found." });
  }

  const currentStage = resolveEffectiveStage(existing);
  if (currentStage === "FINAL_APPROVED" || existing.status === "Verified") {
    return res.status(409).json({
      success: false,
      code: "ALREADY_FINAL_APPROVED",
      message: `${existing.name}'s account has already been finalized and created (${existing.accountStaffId || existing.generatedUserId || "Verified"}).`,
    });
  }
  if (currentStage === "PROCESSING_FINAL_APPROVAL") {
    return res.status(409).json({
      success: false,
      code: "APPROVAL_IN_PROGRESS",
      message: "Final approval is already being processed for this applicant.",
    });
  }
  if (currentStage === "REJECTED" || existing.status === "Rejected") {
    return res.status(409).json({
      success: false,
      code: "ALREADY_REJECTED",
      message: "Cannot approve a rejected application.",
    });
  }
  if (currentStage !== "FINAL_APPROVAL_PENDING") {
    return res.status(409).json({
      success: false,
      code: "DETAILS_NOT_SUBMITTED",
      message: "Applicant has not completed their Stage 2 professional details yet. Final approval is disabled until Stage 2 details are submitted.",
    });
  }

  // Atomic lock prevents concurrent/duplicate account creation on double-clicks
  const locked = await Contribution.findOneAndUpdate(
    { _id: id, workflowStage: "FINAL_APPROVAL_PENDING" },
    { $set: { workflowStage: "PROCESSING_FINAL_APPROVAL" } },
    { new: true }
  );

  if (!locked) {
    return res.status(409).json({
      success: false,
      code: "APPROVAL_LOCK_CONFLICT",
      message: "Final approval could not be locked because this application state already changed.",
    });
  }

  let accountCollection = "";
  let accountDbId = null;
  let staffId = "";
  let username = "";
  let password = "";

  try {
    if (locked.role === "doctor") {
      const created = await createDoctorAccount(
        {
          name: locked.name,
          dob: locked.dob,
          age: locked.age,
          gender: locked.gender,
          bloodGroup: locked.bloodGroup,
          email: locked.email,
          phone: locked.phone,
          altPhone: locked.altPhone,
          clinicName: locked.clinicName,
          clinicAddress: locked.clinicAddress,
          nearestStation: locked.nearestStation,
          homeVisit: locked.homeVisit,
          doctorPhoto: locked.photo,
          photo: locked.photo,
          clinicPhotos: Array.isArray(locked.clinicPhotos) && locked.clinicPhotos.length > 0
            ? locked.clinicPhotos
            : (locked.clinicPhoto ? [locked.clinicPhoto] : []),
          certificates: Array.isArray(locked.certificates) ? locked.certificates : [],
          experience: locked.experience || "0",
          workingTime: locked.workingHours || "24 Hours",
          workingHours: locked.workingHours || "24 Hours",
          workingMode: locked.workingMode || "24h",
          workStart: locked.workStart || "",
          workEnd: locked.workEnd || "",
          role: "Medical Doctor",
          specialty: locked.specialty || "General Physician",
          status: "Active",
        },
        { skipWelcomeEmail: true }
      );
      accountCollection = "doctors";
      accountDbId = created.doctor._id;
      staffId = created.doctorId;
      username = created.username;
      password = created.password;
    } else {
      const created = await createNurseAccount({
        name: locked.name,
        dob: locked.dob,
        age: locked.age,
        gender: locked.gender || "Female",
        bloodGroup: locked.bloodGroup,
        email: locked.email,
        phone: locked.phone,
        altPhone: locked.altPhone,
        area: locked.place,
        place: locked.place,
        nearestStation: locked.nearestStation,
        homeVisit: locked.homeVisit,
        workTime: locked.workTime || locked.workingHours || "Full Time (24x7)",
        experience: locked.experience || "0",
        specialty: locked.specialty || (Array.isArray(locked.specialties) && locked.specialties[0]) || locked.workplaceType || "General Clinical Care",
        specialties: Array.isArray(locked.specialties) && locked.specialties.length > 0
          ? locked.specialties
          : (locked.specialty ? [locked.specialty] : []),
        fullAddress: locked.fullAddress,
        reference: locked.reference,
        refNote: locked.refNote,
        aadhaarPhoto: locked.aadhaarPhoto,
        panPhoto: locked.panPhoto,
        role: locked.workplaceType || "Home Care Nurse",
        education: locked.education || "B.Sc Nursing",
        certificates: Array.isArray(locked.certificates) ? locked.certificates : [],
        photo: locked.photo,
        shortDescription: locked.shortDescription,
        status: "Active",
      });
      accountCollection = "nurses";
      accountDbId = created.nurse._id;
      staffId = created.nurseId;
      username = created.username;
      password = created.password;
    }
  } catch (createErr) {
    // Roll back lock cleanly so Head Admin can inspect / resolve duplicate conflict
    await Contribution.updateOne(
      { _id: id, workflowStage: "PROCESSING_FINAL_APPROVAL" },
      { $set: { workflowStage: "FINAL_APPROVAL_PENDING" } }
    );
    return res.status(createErr.statusCode || 500).json({
      success: false,
      code: createErr.code || "ACCOUNT_CREATION_FAILED",
      message: createErr.message || "Unable to create staff account during final approval.",
    });
  }

  const approvedAt = new Date();
  const finalized = await Contribution.findByIdAndUpdate(
    id,
    {
      $set: {
        status: "Verified",
        workflowStage: "FINAL_APPROVED",
        generatedUserId: username,
        generatedPassword: "",
        accountCollection,
        accountDbId,
        accountStaffId: staffId,
        finalApprovedAt: approvedAt,
        verifiedAt: approvedAt,
        registrationTokenHash: "",
      },
    },
    { new: true }
  );

  const baseOrigin = resolveBaseOrigin(req);
  const lanOrigin = resolveLanOrigin(baseOrigin);
  const loginUrl = `${baseOrigin}/login.html`;
  const lanLoginUrl = lanOrigin ? `${lanOrigin}/login.html` : "";

  let emailSent = false;
  let emailError = "";
  if (finalized.email && finalized.email.includes("@")) {
    try {
      await sendFinalApprovalCredentialsEmail({
        contribution: finalized,
        staffId,
        username,
        password,
        loginUrl,
        lanLoginUrl,
      });
      emailSent = true;
    } catch (mailErr) {
      emailError = mailErr.message;
      console.warn("[STAGE 2 FINAL APPROVAL EMAIL NOTICE]", mailErr.message);
    }
  }

  return res.json({
    success: true,
    stage: "FINAL_APPROVED",
    message: `${finalized.name}'s final approval is complete! Official ${finalized.role === "doctor" ? "Doctor" : "Nurse"} account (${staffId}) has been created and credentials were emailed to ${finalized.email}.`,
    staffId,
    accountCollection,
    contribution: sanitizeContribution(finalized),
    emailSent,
    emailError,
  });
}

// Explicit Stage 1 approval endpoint
contributionsRouter.post("/:id/approve-initial", async (req, res) => {
  try {
    return await handleInitialApproval(req, res, { allowExpiredResend: false });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Resend a fresh Stage 1 temporary completion link (e.g. if expired or lost)
contributionsRouter.post("/:id/resend-link", async (req, res) => {
  try {
    return await handleInitialApproval(req, res, { allowExpiredResend: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Explicit Stage 2 Final Approval endpoint
contributionsRouter.post("/:id/approve-final", async (req, res) => {
  try {
    return await handleFinalApproval(req, res);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Unified /:id/verify endpoint preserved for Head Admin compatibility: routes cleanly to Stage 1 or Stage 2
contributionsRouter.post("/:id/verify", async (req, res) => {
  try {
    const existing = await Contribution.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }
    const stage = resolveEffectiveStage(existing);
    if (stage === "INITIAL_APPLICATION_PENDING") {
      return await handleInitialApproval(req, res, { allowExpiredResend: false });
    }
    if (stage === "FINAL_APPROVAL_PENDING") {
      return await handleFinalApproval(req, res);
    }
    if (stage === "DETAILS_COMPLETION_PENDING") {
      return res.status(409).json({
        success: false,
        code: "AWAITING_DETAILS",
        message: "Initial approval already granted. Applicant has not submitted full professional details yet.",
      });
    }
    if (stage === "LINK_EXPIRED") {
      return res.status(409).json({
        success: false,
        code: "LINK_EXPIRED",
        message: "Completion link expired before applicant submitted details. Use Resend Link instead.",
      });
    }
    if (stage === "FINAL_APPROVED" || existing.status === "Verified") {
      return res.status(409).json({
        success: false,
        code: "ALREADY_FINAL_APPROVED",
        message: `${existing.name} is already verified and finalized (${existing.accountStaffId || existing.generatedUserId || "Active"}).`,
      });
    }
    return res.status(409).json({
      success: false,
      code: "INVALID_STAGE",
      message: `Cannot approve application in stage: ${stage}.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Unverify candidate
contributionsRouter.post("/:id/unverify", async (req, res) => {
  try {
    const contribution = await Contribution.findById(req.params.id);
    if (!contribution) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }

    contribution.status = "Unverified";
    await contribution.save();

    return res.json({
      success: true,
      message: `${contribution.name}'s status updated to Unverified.`,
      contribution: sanitizeContribution(contribution),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Block candidate
contributionsRouter.post("/:id/block", async (req, res) => {
  try {
    const contribution = await Contribution.findById(req.params.id);
    if (!contribution) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }

    contribution.status = "Blocked";
    contribution.registrationTokenHash = "";
    contribution.registrationTokenExpiresAt = null;
    await contribution.save();

    return res.json({
      success: true,
      message: `${contribution.name} has been blocked from the system.`,
      contribution: sanitizeContribution(contribution),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Reject candidate at Stage 1 or Stage 2 with mandatory reason, invalidate token, never create account, and email notification
contributionsRouter.post("/:id/reject", async (req, res) => {
  try {
    const { id } = req.params;
    const cleanReason = String((req.body && req.body.reason) || "").trim();
    if (!cleanReason) {
      return res.status(400).json({
        success: false,
        code: "REJECTION_REASON_REQUIRED",
        message: "Please provide a reason before rejecting this application.",
      });
    }

    const contribution = await Contribution.findById(id);
    if (!contribution) {
      return res.status(404).json({ success: false, message: "Application not found." });
    }

    const stage = resolveEffectiveStage(contribution);
    if (stage === "FINAL_APPROVED" || contribution.status === "Verified") {
      return res.status(409).json({
        success: false,
        code: "ALREADY_FINAL_APPROVED",
        message: "Cannot reject an application that has already received final approval and created a staff account.",
      });
    }

    const rejectedStageLabel =
      stage === "FINAL_APPROVAL_PENDING"
        ? "Stage 2 (Final Registration & Document Verification)"
        : stage === "DETAILS_COMPLETION_PENDING" || stage === "LINK_EXPIRED"
        ? "Stage 2 (Professional Details Completion Pending)"
        : "Stage 1 (Initial Application Review)";

    contribution.status = "Rejected";
    contribution.workflowStage = "REJECTED";
    contribution.rejectedAt = new Date();
    contribution.rejectionReason = cleanReason;
    contribution.registrationTokenHash = "";
    contribution.registrationTokenExpiresAt = null;
    await contribution.save();

    let emailSent = false;
    let emailError = "";
    if (contribution.email && contribution.email.includes("@")) {
      try {
        const roleLabel = contribution.role === "doctor" ? "Medical Doctor" : "Clinical Nurse";
        await sendMail({
          to: contribution.email,
          subject: `Update Regarding Your CareWell ${roleLabel} Application – Action Required / Rejected`,
          title: "CareWell Application Status Notification",
          heading: `CareWell Application Update for ${escapeHtml(contribution.name)}`,
          message: `
            <p>Dear ${escapeHtml(contribution.name)},</p>
            <p>Thank you for applying to join <strong>CareWell Healthcare</strong> as a <strong>${roleLabel}</strong>.</p>
            <p>After reviewing your application during <strong>${escapeHtml(rejectedStageLabel)}</strong>, we regret to inform you that your application has been <strong>rejected</strong> at this time.</p>
            <div style="background:#fef2f2; border:1px solid #fecaca; border-left:4px solid #dc2626; border-radius:10px; padding:16px 18px; margin:20px 0;">
              <div style="font-size:12px; font-weight:800; color:#991b1b; text-transform:uppercase; letter-spacing:0.05em; margin-bottom:6px;">Reason for Rejection (${escapeHtml(rejectedStageLabel)})</div>
              <div style="font-size:15px; font-weight:600; color:#7f1d1d; line-height:1.5;">${escapeHtml(cleanReason)}</div>
            </div>
            <p style="font-size:14px; color:#475569; line-height:1.6;">If you resolve the concern mentioned above or have updated credentials/documents, you are welcome to submit a fresh application through CareWell.</p>
            <p style="margin-top:20px; font-weight:700; color:#0f172a;">Regards,<br/><span style="color:#0b4f8c;">CareWell Clinical Recruitment &amp; Head Administration</span></p>
          `,
        });
        emailSent = true;
      } catch (mErr) {
        emailError = mErr.message;
        console.warn("[REJECTION EMAIL NOTICE]", mErr.message);
      }
    }

    return res.json({
      success: true,
      stage: "REJECTED",
      rejectedStage: rejectedStageLabel,
      message: `${contribution.name}'s application has been rejected with reason and email notification sent to ${contribution.email}.`,
      contribution: sanitizeContribution(contribution),
      emailSent,
      emailError,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = {
  contributionsRouter,
  hashToken,
  sanitizeContribution,
  resolveEffectiveStage,
};
