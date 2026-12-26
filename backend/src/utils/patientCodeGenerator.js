const crypto = require("crypto");
const { User } = require("../models/User");

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function randomPatientCode() {
  const bytes = crypto.randomBytes(6);
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return `CWP-${suffix}`;
}

async function ensureUserPatientCode(user) {
  if (!user) return "";
  const existing = String(
    user.patientCode ||
      user.personalInformation?.patientCode ||
      user.healthcarePreferences?.patientCode ||
      ""
  )
    .trim()
    .toUpperCase();

  if (existing && !existing.startsWith("UNDEFINED") && existing.length >= 5) {
    if (!user.patientCode && user._id) {
      await User.updateOne({ _id: user._id, $or: [{ patientCode: { $exists: false } }, { patientCode: "" }, { patientCode: null }] }, { $set: { patientCode: existing } }).catch(() => {});
      user.patientCode = existing;
    }
    return existing;
  }

  for (let attempt = 0; attempt < 15; attempt += 1) {
    const candidate = randomPatientCode();
    try {
      if (user._id) {
        const updated = await User.findOneAndUpdate(
          { _id: user._id, $or: [{ patientCode: { $exists: false } }, { patientCode: "" }, { patientCode: null }] },
          { $set: { patientCode: candidate } },
          { new: true }
        );
        if (updated?.patientCode) {
          user.patientCode = updated.patientCode;
          return updated.patientCode;
        }
        const refetch = await User.findById(user._id).select("patientCode").lean();
        if (refetch?.patientCode) {
          user.patientCode = refetch.patientCode;
          return refetch.patientCode;
        }
      } else {
        const clash = await User.findOne({ patientCode: candidate }).select("_id").lean();
        if (!clash) return candidate;
      }
    } catch (err) {
      if (err?.code === 11000) continue;
    }
  }
  return randomPatientCode();
}

module.exports = { ensureUserPatientCode, randomPatientCode };
