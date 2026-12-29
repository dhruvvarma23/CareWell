/**
 * Shared IST (Asia/Kolkata) Duty Schedule Evaluation Helper
 * Used by Nurses, Doctors, and Booking dispatch/SSE filters so
 * off-duty or out-of-shift-on-Auto clinicians NEVER receive requests.
 */

function getIstMinutes(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const hour = parseInt(parts.find((p) => p.type === "hour")?.value || "0", 10);
    const min = parseInt(parts.find((p) => p.type === "minute")?.value || "0", 10);
    const safeH = Number.isNaN(hour) ? now.getHours() : hour % 24;
    const safeM = Number.isNaN(min) ? now.getMinutes() : min;
    return safeH * 60 + safeM;
  } catch {
    return now.getHours() * 60 + now.getMinutes();
  }
}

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

function isWithinShiftHours(workTime, now = new Date()) {
  const raw = String(workTime || "").trim();
  const lower = raw.toLowerCase();
  if (
    !raw ||
    lower.includes("24x7") ||
    lower.includes("24/7") ||
    lower.includes("24 hour") ||
    lower.includes("full time") ||
    lower.includes("available")
  ) {
    return { inShift: true, scheduleType: "24x7", label: raw || "Full Time (24x7)" };
  }
  if (lower.includes("flexible") || lower.includes("part time")) {
    return { inShift: true, scheduleType: "flexible", label: raw };
  }

  const rangeMatch = raw.match(
    /(\d{1,2}(?::\d{2})?\s*(?:AM|PM)?)\s*(?:-|–|—|\bto\b)\s*(\d{1,2}(?::\d{2})?\s*(?:AM|PM)?)/i
  );
  if (rangeMatch) {
    const startMins = parseClockTokenToMinutes(rangeMatch[1]);
    const endMins = parseClockTokenToMinutes(rangeMatch[2]);
    if (startMins !== null && endMins !== null && startMins !== endMins) {
      const nowMins = getIstMinutes(now);
      const inShift =
        endMins > startMins
          ? nowMins >= startMins && nowMins < endMins
          : nowMins >= startMins || nowMins < endMins;
      return { inShift, scheduleType: "window", label: raw, startMins, endMins, nowMins };
    }
  }

  if (lower.includes("morning")) {
    const nowMins = getIstMinutes(now);
    return { inShift: nowMins >= 6 * 60 && nowMins < 14 * 60, scheduleType: "window", label: raw };
  }
  if (lower.includes("evening")) {
    const nowMins = getIstMinutes(now);
    return { inShift: nowMins >= 14 * 60 && nowMins < 22 * 60, scheduleType: "window", label: raw };
  }
  if (lower.includes("day")) {
    const nowMins = getIstMinutes(now);
    return { inShift: nowMins >= 8 * 60 && nowMins < 20 * 60, scheduleType: "window", label: raw };
  }
  if (lower.includes("night")) {
    const nowMins = getIstMinutes(now);
    return { inShift: nowMins >= 20 * 60 || nowMins < 8 * 60, scheduleType: "window", label: raw };
  }
  return { inShift: true, scheduleType: "default", label: raw };
}

function getClinicianWorkTimeText(record) {
  if (!record) return "";
  return String(
    record.workTime || record.workingTime || record.workingHours || record.availability || ""
  ).trim();
}

/**
 * Determines whether a nurse or doctor is eligible to receive live booking requests right now.
 * Rules:
 * - Suspended / Terminated / Pending -> NOT on duty
 * - Manual override ON  -> ON duty
 * - Manual override OFF -> OFF duty
 * - Auto (dutyManualOverride === false) -> evaluate shift window in IST
 */
function evaluateClinicianDuty(record, now = new Date()) {
  if (!record) {
    return { onDuty: false, effectiveDuty: "OFF", manualOverride: false, reason: "missing_record", shiftCheck: null };
  }
  const accountStatus = String(record.status || "").trim();
  if (["Suspended", "Terminated", "Pending"].includes(accountStatus)) {
    return {
      onDuty: false,
      effectiveDuty: "OFF",
      manualOverride: Boolean(record.dutyManualOverride),
      reason: `account_${accountStatus.toLowerCase()}`,
      shiftCheck: null,
    };
  }

  const workTime = getClinicianWorkTimeText(record);
  const shiftCheck = isWithinShiftHours(workTime, now);
  const isManual = Boolean(record.dutyManualOverride);
  const storedDuty = String(record.dutyStatus || "").trim().toUpperCase();

  if (isManual) {
    const isOn = storedDuty === "ON" || (storedDuty !== "OFF" && accountStatus !== "Off Duty");
    return {
      onDuty: isOn,
      effectiveDuty: isOn ? "ON" : "OFF",
      manualOverride: true,
      reason: isOn ? "manual_on" : "manual_off",
      shiftCheck,
    };
  }

  // Auto mode: strictly follow shift schedule in IST
  const isOn = shiftCheck.inShift;
  return {
    onDuty: isOn,
    effectiveDuty: isOn ? "ON" : "OFF",
    manualOverride: false,
    reason: isOn ? "auto_in_shift" : "auto_out_of_shift",
    shiftCheck,
  };
}

function isClinicianOnDuty(record, now = new Date()) {
  return evaluateClinicianDuty(record, now).onDuty;
}

module.exports = {
  getIstMinutes,
  parseClockTokenToMinutes,
  isWithinShiftHours,
  getClinicianWorkTimeText,
  evaluateClinicianDuty,
  isClinicianOnDuty,
};
