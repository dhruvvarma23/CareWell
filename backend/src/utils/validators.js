function isValidEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function isValidPhone(value) {
  return typeof value === "string" && /^\d{10}$/.test(value.trim());
}

function isValidPinCode(value) {
  return typeof value === "string" && /^\d{6}$/.test(value.trim());
}

function isValidPastOrTodayDate(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return false;
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  return parsed <= today && parsed.getFullYear() >= 1900;
}

function isValidStep(step) {
  const num = Number(step);
  return Number.isInteger(num) && num >= 1 && num <= 7;
}

function isValidUsername(value) {
  if (typeof value !== "string") return false;
  const clean = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._]{2,22}[a-z0-9]$/.test(clean)) return false;
  if (clean.includes("..") || clean.includes("__") || clean.includes("._") || clean.includes("_.")) return false;
  return true;
}

function validatePasswordComplexity(value) {
  if (typeof value !== "string") return "Password is required.";
  if (value.length < 8 || value.length > 64) return "Password must be 8 to 64 characters long.";
  if (/\s/.test(value)) return "Password cannot contain spaces.";
  if (!/[A-Z]/.test(value)) return "Password must include at least one uppercase letter.";
  if (!/[a-z]/.test(value)) return "Password must include at least one lowercase letter.";
  if (!/[0-9]/.test(value)) return "Password must include at least one number.";
  if (!/[^A-Za-z0-9\s]/.test(value)) return "Password must include at least one special character.";
  return "";
}

module.exports = {
  isValidEmail,
  isValidPhone,
  isValidPinCode,
  isValidPastOrTodayDate,
  isValidStep,
  isValidUsername,
  validatePasswordComplexity,
};
