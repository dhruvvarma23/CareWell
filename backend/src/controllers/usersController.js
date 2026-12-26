const { User } = require("../models/User");
const { isValidUsername } = require("../utils/validators");
const { updateRegistration } = require("../services/registrationService");
const { ensureUserPatientCode } = require("../utils/patientCodeGenerator");

function projectUser(user) {
  return {
    id: user._id,
    username: user.username || "",
    patientCode: user.patientCode || "",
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

async function patchRegistration(req, res) {
  try {
    const user = await updateRegistration(req.user._id, req.body || {});
    await ensureUserPatientCode(user);
    return res.json({
      profile: projectUser(user),
      registrationStep: user.registrationStep || 1,
      registrationCompleted: Boolean(user.registrationCompleted),
      nextRoute: user.registrationCompleted ? "dashboard" : "registration",
    });
  } catch (error) {
    if (error.message === "USER_NOT_FOUND") {
      return res.status(404).json({ code: "NOT_FOUND", message: "User not found." });
    }
    if (error.message === "INVALID_STEP") {
      return res.status(400).json({ code: "VALIDATION_ERROR", message: "Invalid registration step." });
    }
    if (error.code === "USERNAME_TAKEN") {
      return res.status(409).json({ code: "USERNAME_TAKEN", message: error.message });
    }
    if (error.code === "EMAIL_NOT_VERIFIED" || error.code === "VALIDATION_ERROR") {
      return res.status(400).json({ code: error.code, message: error.message });
    }
    console.error("registration patch failed:", error);
    return res.status(500).json({ code: "SERVER_ERROR", message: "Unable to save your information. Please try again." });
  }
}

async function getMe(req, res) {
  const plain = req.user.toObject ? req.user.toObject() : req.user;
  await ensureUserPatientCode(plain);
  return res.json({ profile: projectUser(plain) });
}

async function getStatus(req, res) {
  return res.json({
    registrationStep: req.user.registrationStep || 1,
    registrationCompleted: Boolean(req.user.registrationCompleted),
  });
}

async function checkUsernameAvailability(req, res) {
  try {
    const raw = String(req.query.username || "").trim().toLowerCase();
    if (!isValidUsername(raw)) {
      return res.json({
        available: false,
        valid: false,
        username: raw,
        message: "Use 4-24 lowercase letters, numbers, dots, or underscores.",
      });
    }
    const existing = await User.findOne({ _id: { $ne: req.user._id }, username: raw }).select("_id").lean();
    if (existing) {
      return res.json({
        available: false,
        valid: true,
        username: raw,
        message: "This username is already taken. Try another one.",
      });
    }
    return res.json({
      available: true,
      valid: true,
      username: raw,
      message: `@${raw} is available!`,
    });
  } catch (error) {
    console.error("checkUsernameAvailability error:", error);
    return res.status(500).json({ available: false, message: "Unable to check username." });
  }
}

module.exports = {
  patchRegistration,
  getMe,
  getStatus,
  checkUsernameAvailability,
};
