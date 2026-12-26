const crypto = require("crypto");
const { OtpVerification } = require("../models/OtpVerification");
const { User } = require("../models/User");
const { sendMail } = require("../services/mailService");
const { isValidEmail } = require("../utils/validators");

const PURPOSE = "patient_email_verify";
const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 45 * 1000;
const MAX_OTP_ATTEMPTS = 5;

function getOtpPepper() {
  return String(process.env.OTP_PEPPER || process.env.SESSION_SECRET || "carewell-patient-email-otp-pepper").trim();
}

function hashOtp(userId, email, otp) {
  return crypto
    .createHash("sha256")
    .update(`${String(userId)}:${String(email).toLowerCase()}:${String(otp)}:${getOtpPepper()}`)
    .digest("hex");
}

function safeEqualHex(hexA, hexB) {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(hexA, "hex"), Buffer.from(hexB, "hex"));
  } catch {
    return false;
  }
}

function formatUserProfile(user) {
  return {
    id: user._id,
    username: user.username || "",
    hasPassword: Boolean(user.passwordHash),
    authentication: user.authentication || {},
    registrationStep: user.registrationStep || 1,
    registrationCompleted: Boolean(user.registrationCompleted),
    personalInformation: user.personalInformation || {},
    biologicalInformation: user.biologicalInformation || {},
    contactInformation: user.contactInformation || {},
    addressInformation: user.addressInformation || {},
    emergencyContact: user.emergencyContact || {},
    healthcarePreferences: user.healthcarePreferences || {},
    consentInformation: user.consentInformation || {},
    sessionToken: user.sessionToken || "",
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

async function sendPatientEmailOtp(req, res) {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!isValidEmail(email)) {
      return res.status(400).json({ code: "VALIDATION_ERROR", message: "Please enter a valid email address." });
    }

    const userId = String(req.user._id);
    const currentAuthEmail = String(req.user.authentication?.email || req.user.email || "").trim().toLowerCase();
    const currentEmailVerified = Boolean(req.user.authentication?.emailVerified || req.user.emailVerified);

    if (currentEmailVerified && currentAuthEmail === email) {
      return res.json({
        ok: true,
        alreadyVerified: true,
        emailVerified: true,
        email,
        message: "This email address is already verified.",
        profile: formatUserProfile(req.user.toObject ? req.user.toObject() : req.user),
      });
    }

    const conflictUser = await User.findOne({
      _id: { $ne: req.user._id },
      registrationCompleted: true,
      $or: [
        { email, emailVerified: true },
        { "authentication.email": email, "authentication.emailVerified": true },
      ],
    }).lean();

    if (conflictUser) {
      return res.status(409).json({
        code: "EMAIL_IN_USE",
        message: "This email address is already registered with another CareWell account.",
      });
    }

    const now = new Date();
    const existingRecord = await OtpVerification.findOne({
      userId,
      email,
      purpose: PURPOSE,
      expiresAt: { $gt: now },
    }).lean();

    if (existingRecord && existingRecord.lastSentAt) {
      const elapsedMs = now.getTime() - new Date(existingRecord.lastSentAt).getTime();
      if (elapsedMs < RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.ceil((RESEND_COOLDOWN_MS - elapsedMs) / 1000);
        return res.status(429).json({
          code: "OTP_COOLDOWN",
          retryAfterSeconds,
          message: `Please wait ${retryAfterSeconds} seconds before requesting a new code.`,
        });
      }
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = hashOtp(userId, email, otp);
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

    await OtpVerification.deleteMany({ userId, purpose: PURPOSE });
    await OtpVerification.create({
      userId,
      email,
      purpose: PURPOSE,
      otp: "",
      otpHash,
      attempts: 0,
      lastSentAt: now,
      expiresAt,
    });

    const htmlMessage = `
      <div style="font-family: Inter, Arial, sans-serif; color: #0f172a; max-width: 520px; margin: 0 auto;">
        <h2 style="color: #0b4f8c; margin-bottom: 12px;">Verify Your CareWell Email</h2>
        <p style="font-size: 15px; line-height: 1.6; color: #334155;">
          Use the 6-digit verification code below to confirm your email address during CareWell patient registration:
        </p>
        <div style="margin: 22px 0; padding: 18px 24px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 14px; text-align: center;">
          <span style="font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #0b4f8c;">${otp}</span>
        </div>
        <p style="font-size: 13px; color: #64748b; line-height: 1.5;">
          This code expires in <strong>10 minutes</strong> and can only be used once. Do not share it with anyone.
        </p>
      </div>
    `;

    await sendMail({
      to: email,
      subject: "CareWell Email Verification Code",
      title: "Verify your email",
      heading: "Email Verification Code",
      message: htmlMessage,
      text: `Your CareWell email verification code is ${otp}. It expires in 10 minutes.`,
      redactLogs: true,
    });

    return res.json({
      ok: true,
      email,
      cooldownSeconds: Math.round(RESEND_COOLDOWN_MS / 1000),
      expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
      message: "A 6-digit verification code has been sent to your email.",
    });
  } catch (error) {
    console.error("sendPatientEmailOtp failed:", error.message);
    return res.status(500).json({ code: "SERVER_ERROR", message: "Unable to send verification code right now." });
  }
}

async function verifyPatientEmailOtp(req, res) {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const otp = String(req.body?.otp || "").trim();

    if (!isValidEmail(email) || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({
        code: "VALIDATION_ERROR",
        message: "Please enter a valid email address and 6-digit verification code.",
      });
    }

    const userId = String(req.user._id);
    const now = new Date();
    const record = await OtpVerification.findOne({
      userId,
      email,
      purpose: PURPOSE,
      expiresAt: { $gt: now },
    });

    if (!record) {
      return res.status(400).json({
        code: "OTP_EXPIRED",
        message: "Verification code expired or not found. Please request a new code.",
      });
    }

    if ((record.attempts || 0) >= MAX_OTP_ATTEMPTS || (record.lockedUntil && record.lockedUntil > now)) {
      await OtpVerification.deleteOne({ _id: record._id });

    // Remove abandoned uncompleted patient stub holding the same email before claiming it after OTP proof
    const completedOwner = await User.findOne({
      _id: { $ne: req.user._id },
      registrationCompleted: true,
      $or: [{ email }, { "authentication.email": email }],
    }).lean();
    if (completedOwner) {
      return res.status(409).json({
        code: "EMAIL_IN_USE",
        message: "This email address is already registered with another CareWell account.",
      });
    }
    await User.deleteMany({
      _id: { $ne: req.user._id },
      registrationCompleted: { $ne: true },
      $or: [{ email }, { "authentication.email": email }],
    });
      return res.status(429).json({
        code: "OTP_LOCKED",
        message: "Too many incorrect verification attempts. Please request a new code.",
      });
    }

    const candidateHash = hashOtp(userId, email, otp);
    if (!safeEqualHex(candidateHash, record.otpHash)) {
      const nextAttempts = (record.attempts || 0) + 1;
      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        await OtpVerification.deleteOne({ _id: record._id });

    // Remove abandoned uncompleted patient stub holding the same email before claiming it after OTP proof
    const completedOwner = await User.findOne({
      _id: { $ne: req.user._id },
      registrationCompleted: true,
      $or: [{ email }, { "authentication.email": email }],
    }).lean();
    if (completedOwner) {
      return res.status(409).json({
        code: "EMAIL_IN_USE",
        message: "This email address is already registered with another CareWell account.",
      });
    }
    await User.deleteMany({
      _id: { $ne: req.user._id },
      registrationCompleted: { $ne: true },
      $or: [{ email }, { "authentication.email": email }],
    });
        return res.status(400).json({
          code: "OTP_LOCKED",
          remainingAttempts: 0,
          message: "Too many incorrect attempts. This code has been invalidated; please request a new one.",
        });
      }

      await OtpVerification.updateOne({ _id: record._id }, { $set: { attempts: nextAttempts } });
      const remainingAttempts = MAX_OTP_ATTEMPTS - nextAttempts;
      return res.status(400).json({
        code: "INVALID_OTP",
        remainingAttempts,
        message: `Incorrect code. ${remainingAttempts} attempt${remainingAttempts === 1 ? "" : "s"} remaining.`,
      });
    }

    await OtpVerification.deleteOne({ _id: record._id });

    // Remove abandoned uncompleted patient stub holding the same email before claiming it after OTP proof
    const completedOwner = await User.findOne({
      _id: { $ne: req.user._id },
      registrationCompleted: true,
      $or: [{ email }, { "authentication.email": email }],
    }).lean();
    if (completedOwner) {
      return res.status(409).json({
        code: "EMAIL_IN_USE",
        message: "This email address is already registered with another CareWell account.",
      });
    }
    await User.deleteMany({
      _id: { $ne: req.user._id },
      registrationCompleted: { $ne: true },
      $or: [{ email }, { "authentication.email": email }],
    });

    const existingContact = req.user.contactInformation && typeof req.user.contactInformation === "object"
      ? { ...req.user.contactInformation }
      : {};

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      {
        $set: {
          email,
          emailVerified: true,
          "authentication.email": email,
          "authentication.emailVerified": true,
          contactInformation: {
            ...existingContact,
            email,
            emailVerified: true,
          },
          updatedAt: now,
        },
      },
      { new: true }
    ).lean();

    if (!updatedUser) {
      return res.status(404).json({ code: "NOT_FOUND", message: "User not found." });
    }

    return res.json({
      ok: true,
      emailVerified: true,
      email,
      message: "Email verified successfully.",
      profile: formatUserProfile(updatedUser),
    });
  } catch (error) {
    console.error("verifyPatientEmailOtp failed:", error.message);
    return res.status(500).json({ code: "SERVER_ERROR", message: "Unable to verify code right now." });
  }
}

module.exports = {
  sendPatientEmailOtp,
  verifyPatientEmailOtp,
};
