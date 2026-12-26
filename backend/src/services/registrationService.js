const crypto = require("crypto");
const { User } = require("../models/User");
const { REGISTRATION_SECTION_BY_STEP, ALL_REGISTRATION_SECTIONS } = require("../constants/registrationSteps");
const { sanitizeObject } = require("../utils/sanitize");
const {
  isValidEmail,
  isValidPhone,
  isValidPinCode,
  isValidPastOrTodayDate,
  isValidStep,
  isValidUsername,
  validatePasswordComplexity,
} = require("../utils/validators");

const KNOWN_SECTIONS = new Set(ALL_REGISTRATION_SECTIONS);
const TOTAL_STEPS = 6;
const ALLOWED_GENDERS = new Set(["Male", "Female", "Other", "Prefer not to say"]);
const ALLOWED_LANGUAGES = new Set(["English", "Hindi", "Marathi"]);
const ALLOWED_ADDRESS_TYPES = new Set(["Home", "Work", "Other"]);
const ALLOWED_RELATIONSHIPS = new Set([
  "Father",
  "Mother",
  "Spouse",
  "Son",
  "Daughter",
  "Brother",
  "Sister",
  "Relative",
  "Friend",
  "Other",
]);
const ALLOWED_MOBILITIES = new Set([
  "Independent",
  "Needs Assistance",
  "Wheelchair Dependent",
  "Bedridden",
]);
const ALLOWED_DOC_MIMES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);

function validationError(message, code = "VALIDATION_ERROR") {
  const err = new Error(message);
  err.code = code;
  return err;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function mergeSection(current, incoming) {
  const base = sanitizeObject(current);
  const next = sanitizeObject(incoming);
  return {
    ...base,
    ...next,
  };
}

function nextRegistrationStep(step, saveOnly) {
  const value = Number(step);
  if (!Number.isFinite(value)) return 1;
  const clamped = Math.min(TOTAL_STEPS, Math.max(1, Math.trunc(value)));
  if (saveOnly) return clamped;
  return Math.min(TOTAL_STEPS, clamped + 1);
}

function cleanDocuments(documents) {
  if (!Array.isArray(documents)) return [];
  if (documents.length > 5) {
    throw validationError("You can upload up to 5 medical documents.");
  }

  return documents.map((doc) => {
    const safeDoc = sanitizeObject(doc);
    const mimeType = String(safeDoc.mimeType || safeDoc.type || "").trim().toLowerCase();
    const sizeBytes = Number(safeDoc.sizeBytes || safeDoc.size || 0);
    const dataUrl = typeof safeDoc.dataUrl === "string" ? safeDoc.dataUrl : "";

    if (!ALLOWED_DOC_MIMES.has(mimeType)) {
      throw validationError("Medical documents must be PDF, JPG, or PNG files.");
    }
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > 5 * 1024 * 1024) {
      throw validationError("Each medical document must be 5 MB or smaller.");
    }
    if (dataUrl && dataUrl.length > 7500000) {
      throw validationError("Medical document exceeds allowed size limit.");
    }

    return {
      name: String(safeDoc.name || "Document").slice(0, 140),
      mimeType,
      sizeBytes,
      dataUrl,
      uploadedAt: safeDoc.uploadedAt || new Date().toISOString(),
    };
  });
}

function validateFormatIfPresent(sections) {
  const personal = sections.personalInformation || {};
  const contact = sections.contactInformation || {};
  const address = sections.addressInformation || {};
  const emergency = sections.emergencyContact || {};
  const medical = sections.healthcarePreferences || {};

  if (personal.dateOfBirth && !isValidPastOrTodayDate(String(personal.dateOfBirth))) {
    throw validationError("Please enter a valid date of birth that is not in the future.");
  }
  if (personal.gender && !ALLOWED_GENDERS.has(String(personal.gender))) {
    throw validationError("Please select a valid gender option.");
  }
  if (personal.preferredLanguage && !ALLOWED_LANGUAGES.has(String(personal.preferredLanguage))) {
    throw validationError("Please select a valid preferred language.");
  }

  if (contact.phoneNumber && !isValidPhone(String(contact.phoneNumber))) {
    throw validationError("Please enter a valid 10-digit mobile number.");
  }
  if (contact.alternateContactNumber && !isValidPhone(String(contact.alternateContactNumber))) {
    throw validationError("Please enter a valid 10-digit alternate contact number.");
  }
  if (contact.email && !isValidEmail(String(contact.email))) {
    throw validationError("Please enter a valid email address.");
  }

  if (address.pinCode && !isValidPinCode(String(address.pinCode))) {
    throw validationError("Please enter a valid 6-digit PIN code.");
  }
  if (address.addressType && !ALLOWED_ADDRESS_TYPES.has(String(address.addressType))) {
    throw validationError("Please choose Home, Work, or Other for Save Address As.");
  }

  if (emergency.phoneNumber && !isValidPhone(String(emergency.phoneNumber))) {
    throw validationError("Please enter a valid 10-digit emergency contact mobile number.");
  }
  if (emergency.alternatePhoneNumber && !isValidPhone(String(emergency.alternatePhoneNumber))) {
    throw validationError("Please enter a valid 10-digit alternate emergency mobile number.");
  }
  if (emergency.relationship && !ALLOWED_RELATIONSHIPS.has(String(emergency.relationship))) {
    throw validationError("Please select a valid emergency contact relationship.");
  }

  if (medical.mobilityStatus && !ALLOWED_MOBILITIES.has(String(medical.mobilityStatus))) {
    throw validationError("Please select a valid mobility status.");
  }
  if (Array.isArray(medical.documents)) {
    medical.documents = cleanDocuments(medical.documents);
  }
}

function validateCompleteProfile(sections, authState, accountCreds) {
  const personal = sections.personalInformation || {};
  const contact = sections.contactInformation || {};
  const address = sections.addressInformation || {};
  const emergency = sections.emergencyContact || {};
  const medical = sections.healthcarePreferences || {};

  // Step 1: Account Credentials
  if (!accountCreds.username || !isValidUsername(accountCreds.username)) {
    throw validationError("A valid unique Username is required in Account Setup.");
  }
  if (!accountCreds.hasPassword) {
    throw validationError("Please set an account password in Account Setup.");
  }

  // Step 2: Personal
  if (!String(personal.fullName || "").trim()) {
    throw validationError("Full Name is required in Personal Details.");
  }
  if (!isValidPastOrTodayDate(String(personal.dateOfBirth || ""))) {
    throw validationError("A valid Date of Birth (not in the future) is required.");
  }
  if (!ALLOWED_GENDERS.has(String(personal.gender || ""))) {
    throw validationError("Please select your Gender in Personal Details.");
  }
  if (!ALLOWED_LANGUAGES.has(String(personal.preferredLanguage || ""))) {
    throw validationError("Please select your Preferred Language in Personal Details.");
  }

  // Step 3: Contact
  const phone = String(contact.phoneNumber || "").trim();
  const email = String(contact.email || "").trim().toLowerCase();
  if (!isValidPhone(phone)) {
    throw validationError("A valid 10-digit Mobile Number is required in Contact Details.");
  }
  if (!isValidEmail(email)) {
    throw validationError("A valid Email Address is required in Contact Details.");
  }
  if (!authState.emailVerified || !authState.email || authState.email !== email) {
    throw validationError(
      "Please complete email OTP verification before completing registration.",
      "EMAIL_NOT_VERIFIED"
    );
  }

  // Step 4: Address
  const hasAddressText = Boolean(
    String(address.formattedAddress || "").trim() ||
    (String(address.houseNo || "").trim() && String(address.streetArea || "").trim())
  );
  if (!hasAddressText || !String(address.city || "").trim() || !String(address.state || "").trim()) {
    throw validationError("Please complete your address details (street/area, city, and state).");
  }
  if (!isValidPinCode(String(address.pinCode || ""))) {
    throw validationError("A valid 6-digit PIN Code is required in Address Details.");
  }
  if (!ALLOWED_ADDRESS_TYPES.has(String(address.addressType || ""))) {
    throw validationError("Please select Save Address As (Home, Work, or Other).");
  }

  // Step 5: Emergency Contact
  if (!String(emergency.name || "").trim()) {
    throw validationError("Emergency Contact Person Name is required.");
  }
  if (!ALLOWED_RELATIONSHIPS.has(String(emergency.relationship || ""))) {
    throw validationError("Please select your relationship with the emergency contact.");
  }
  if (!isValidPhone(String(emergency.phoneNumber || ""))) {
    throw validationError("A valid 10-digit Emergency Contact Mobile Number is required.");
  }

  // Step 6: Medical
  if (!ALLOWED_MOBILITIES.has(String(medical.mobilityStatus || ""))) {
    throw validationError("Please select your Mobility Status in Medical Information.");
  }
}

function collectIncomingSections(payload, step) {
  const updates = {};
  for (const section of KNOWN_SECTIONS) {
    if (Object.prototype.hasOwnProperty.call(payload, section) && payload[section] && typeof payload[section] === "object") {
      updates[section] = sanitizeObject(payload[section]);
    }
  }

  if (Object.keys(updates).length === 0) {
    const namedSection =
      typeof payload.sectionName === "string" && KNOWN_SECTIONS.has(payload.sectionName)
        ? payload.sectionName
        : REGISTRATION_SECTION_BY_STEP[Math.min(TOTAL_STEPS, Math.max(1, step))];

    if (!namedSection) {
      throw validationError("INVALID_STEP");
    }
    updates[namedSection] = sanitizeObject(payload.sectionData || payload.data || {});
  }

  return updates;
}

async function updateRegistration(userId, payload = {}) {
  const currentUser = await User.findById(userId).lean();
  if (!currentUser) {
    throw new Error("USER_NOT_FOUND");
  }

  const now = new Date();

  const rawStep = isValidStep(payload.registrationStep) ? Number(payload.registrationStep) : currentUser.registrationStep || 1;
  const step = Math.min(TOTAL_STEPS, Math.max(1, Math.trunc(rawStep)));
  const saveOnly = Boolean(payload.saveOnly);
  const incomingSections = collectIncomingSections(payload, step);

  // Process Account Credentials (username + hashed password) if sent
  let nextUsername = currentUser.username || "";
  let nextPasswordHash = currentUser.passwordHash || "";
  let nextPasswordSalt = currentUser.passwordSalt || "";

  if (incomingSections.accountCredentials) {
    const creds = incomingSections.accountCredentials;
    const rawUser = String(creds.username || currentUser.username || "").trim().toLowerCase();
    if (!isValidUsername(rawUser)) {
      throw validationError("Username must be 4-24 lowercase characters (letters, numbers, dots, underscores without consecutive separators).");
    }
    const existingOwner = await User.findOne({ _id: { $ne: userId }, username: rawUser }).select("_id").lean();
    if (existingOwner) {
      throw validationError(`Username "@${rawUser}" is already taken. Please choose a different username.`, "USERNAME_TAKEN");
    }
    nextUsername = rawUser;

    const incomingPass = typeof creds.password === "string" ? creds.password : "";
    if (incomingPass) {
      const passErr = validatePasswordComplexity(incomingPass);
      if (passErr) throw validationError(passErr);
      if (typeof creds.confirmPassword === "string" && creds.confirmPassword !== incomingPass) {
        throw validationError("Passwords do not match.");
      }
      const { salt, hash } = hashPassword(incomingPass);
      nextPasswordHash = hash;
      nextPasswordSalt = salt;
    } else if (!nextPasswordHash) {
      throw validationError("Password is required.");
    }
  }

  const authEmail = String(currentUser.authentication?.email || currentUser.email || "").trim().toLowerCase();
  const authEmailVerified = Boolean(currentUser.authentication?.emailVerified || currentUser.emailVerified);
  const authPhone = String(currentUser.authentication?.phoneNumber || "").trim();
  const authPhoneVerified = Boolean(currentUser.authentication?.phoneVerified || currentUser.phoneVerified);
  const provider = String(currentUser.authentication?.provider || "").trim();

  const mergedSections = {
    personalInformation: mergeSection(currentUser.personalInformation, incomingSections.personalInformation),
    contactInformation: mergeSection(currentUser.contactInformation, incomingSections.contactInformation),
    addressInformation: mergeSection(currentUser.addressInformation, incomingSections.addressInformation),
    emergencyContact: mergeSection(currentUser.emergencyContact, incomingSections.emergencyContact),
    healthcarePreferences: mergeSection(currentUser.healthcarePreferences, incomingSections.healthcarePreferences),
  };

  if ((provider === "Google" || authEmailVerified) && authEmail) {
    mergedSections.contactInformation.email = authEmail;
    mergedSections.contactInformation.emailVerified = true;
  } else {
    const enteredEmail = String(mergedSections.contactInformation.email || "").trim().toLowerCase();
    mergedSections.contactInformation.email = enteredEmail;
    mergedSections.contactInformation.emailVerified = Boolean(authEmailVerified && enteredEmail && enteredEmail === authEmail);
  }

  if ((provider === "Phone" || authPhoneVerified) && authPhone) {
    mergedSections.contactInformation.phoneNumber = authPhone;
    mergedSections.contactInformation.phoneVerified = true;
  } else {
    mergedSections.contactInformation.phoneVerified = false;
  }

  validateFormatIfPresent(mergedSections);

  const requestedNextStep = isValidStep(payload.targetStep)
    ? Math.min(TOTAL_STEPS, Math.max(1, Number(payload.targetStep)))
    : nextRegistrationStep(step, saveOnly);

  const update = {
    $set: {
      updatedAt: now,
      registrationStep: payload.registrationCompleted === true ? TOTAL_STEPS : requestedNextStep,
      personalInformation: mergedSections.personalInformation,
      contactInformation: mergedSections.contactInformation,
      addressInformation: mergedSections.addressInformation,
      emergencyContact: mergedSections.emergencyContact,
      healthcarePreferences: mergedSections.healthcarePreferences,
    },
  };

  if (nextUsername) update.$set.username = nextUsername;
  if (nextPasswordHash && nextPasswordSalt) {
    update.$set.passwordHash = nextPasswordHash;
    update.$set.passwordSalt = nextPasswordSalt;
  }

  if (mergedSections.personalInformation.fullName) {
    update.$set["authentication.fullName"] = String(mergedSections.personalInformation.fullName).trim();
  }
  if (mergedSections.personalInformation.profilePhoto) {
    update.$set["authentication.profilePicture"] = String(mergedSections.personalInformation.profilePhoto);
  }

  if (payload.registrationCompleted === true) {
    validateCompleteProfile(
      mergedSections,
      { email: authEmail, emailVerified: authEmailVerified },
      { username: nextUsername, hasPassword: Boolean(nextPasswordHash) }
    );
    update.$set.registrationCompleted = true;
    update.$set.registrationStep = TOTAL_STEPS;
  }

  const user = await User.findByIdAndUpdate(userId, update, { new: true }).lean();
  if (!user) {
    throw new Error("USER_NOT_FOUND");
  }

  return user;
}

module.exports = {
  updateRegistration,
};
