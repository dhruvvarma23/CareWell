const express = require("express");
const crypto = require("crypto");
const os = require("os");
const QRCode = require("qrcode");
const mongoose = require("mongoose");
const Nurse = require("../models/Nurse");
const Doctor = require("../models/Doctor");
const { User } = require("../models/User");
const { Service } = require("../models/Service");
const { ServiceBooking } = require("../models/ServiceBooking");
const { requireAuth, parseCookie } = require("../middleware/requireAuth");
const { sendMail } = require("../services/mailService");
const { verifyRazorpaySignature } = require("../services/razorpayService");
const { ensureUserPatientCode } = require("../utils/patientCodeGenerator");
const {
  DEFAULT_DOCTOR_BASE_FEE,
  getCommissionConfig,
  calculateDoctorFeeBreakdown,
  calculateNurseServicePricing,
  recordBookingCommissionHistory,
} = require("../utils/commission");
const { addSseClient, removeSseClient, broadcastEvent } = require("../utils/sseHub");
const { validateCouponForBooking } = require("../utils/couponHelper");
const { isClinicianOnDuty } = require("../utils/dutySchedule");

const SEARCH_TIMEOUT_MS = 70 * 1000;
const NO_PROVIDER_FOUND_MSG =
  "No CareWell clinician is currently available to accept your request within 70 seconds. Please try again in a few moments.";

const DOCTOR_REJECTED_USER_MSG =
  "It seems like Doctor is not able to take this request at this moment we will request you to check and book in some time";

const bookingsRouter = express.Router();

function broadcastBookingEvent(eventName, payload, targetFilter = null) {
  broadcastEvent(eventName, payload, targetFilter);
}

/**
 * Expires searching_nurse / searching_doctor bookings that have exceeded the 70-second limit.
 * Safe to call repeatedly (atomic updateMany/findOneAndUpdate per expired booking).
 */
async function expireTimedOutSearches() {
  try {
    const now = new Date();
    const cutoff = new Date(now.getTime() - SEARCH_TIMEOUT_MS);
    const candidates = await ServiceBooking.find({
      status: { $in: ["searching_nurse", "searching_doctor"] },
      $or: [
        { searchExpiresAt: { $ne: null, $lte: now } },
        { searchExpiresAt: null, createdAt: { $lte: cutoff } },
        { searchExpiresAt: { $exists: false }, createdAt: { $lte: cutoff } },
      ],
    })
      .limit(50)
      .lean();

    for (const c of candidates) {
      const roleLabel = c.bookingType === "doctor" ? "doctor" : "nurse";
      const msg =
        c.bookingType === "doctor"
          ? "No CareWell doctor accepted your home-visit request within 70 seconds. The doctor may be busy or off duty — please try again shortly."
          : "No CareWell nurse accepted your request within 70 seconds. All nearby nurses may be busy or off duty — please try again shortly.";

      const expired = await ServiceBooking.findOneAndUpdate(
        { _id: c._id, status: { $in: ["searching_nurse", "searching_doctor"] } },
        {
          $set: {
            status: "no_provider_found",
            rejectionMessage: msg,
            doctorActionToken: "",
            rejectedAt: now,
          },
        },
        { new: true }
      );
      if (!expired) continue;

      broadcastBookingEvent(
        "booking_search_expired",
        {
          bookingId: String(expired._id),
          bookingType: roleLabel,
          message: msg,
          booking: formatPatientBooking(expired),
        },
        (client) =>
          (client.role === "patient" && client.patientUserId === String(expired.patientUserId)) ||
          client.role === "nurse" ||
          (client.role === "doctor" && (!expired.preferredDoctorId || client.doctorId === expired.preferredDoctorId))
      );
    }
  } catch (err) {
    // Silent guard so interval never crashes server
    if (process.env.NODE_ENV !== "production") {
      console.warn("[SEARCH EXPIRY SWEEP WARN]", err.message);
    }
  }
}

const _searchExpiryTimer = setInterval(expireTimedOutSearches, 4000);
if (typeof _searchExpiryTimer.unref === "function") _searchExpiryTimer.unref();

/**
 * Broadcast a new nurse booking ONLY to nurses who are currently ON DUTY
 * (manual ON or Auto-in-shift in IST). Off-duty nurses NEVER receive it.
 */
async function broadcastToOnDutyNurses(providerPayload) {
  try {
    const now = new Date();
    const nurses = await Nurse.find(
      { status: { $nin: ["Suspended", "Terminated", "Pending"] } },
      "nurseId status dutyStatus dutyManualOverride workTime"
    ).lean();
    const onDutyIds = new Set(
      nurses.filter((n) => isClinicianOnDuty(n, now)).map((n) => String(n.nurseId || ""))
    );
    if (!onDutyIds.size) return 0;
    broadcastBookingEvent(
      "new_booking_request",
      { booking: providerPayload },
      (c) => c.role === "nurse" && onDutyIds.has(String(c.nurseId || ""))
    );
    return onDutyIds.size;
  } catch {
    return 0;
  }
}

/**
 * Broadcast a new doctor home-visit booking simultaneously to ALL on-duty
 * home-visit doctors. First doctor to accept wins atomically.
 */
async function broadcastToOnDutyDoctors(providerPayload) {
  try {
    const now = new Date();
    const docs = await Doctor.find(
      { homeVisit: true, status: { $nin: ["Suspended", "Terminated", "Pending"] } },
      "doctorId name email status dutyStatus dutyManualOverride workingTime workingHours availability"
    ).lean();
    const onDutyDocs = docs.filter((d) => isClinicianOnDuty(d, now));
    const onDutyIds = new Set(onDutyDocs.map((d) => String(d.doctorId || "")));
    if (onDutyIds.size > 0) {
      broadcastBookingEvent(
        "new_doctor_booking_request",
        { booking: providerPayload },
        (c) => c.role === "doctor" && onDutyIds.has(String(c.doctorId || ""))
      );
    }
    return onDutyDocs;
  } catch {
    return [];
  }
}

async function resolveActiveTunnelUrl() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    const res = await fetch("http://127.0.0.1:4040/api/tunnels", { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return "";
    const data = await res.json();
    const httpsTunnel = (data?.tunnels || []).find((t) => t.public_url && t.public_url.startsWith("https://"));
    const anyTunnel = httpsTunnel || (data?.tunnels || []).find((t) => t.public_url);
    return anyTunnel?.public_url ? String(anyTunnel.public_url).replace(/\/$/, "") : "";
  } catch {
    return "";
  }
}

async function getEmailActionBaseUrls(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || "").trim().replace(/\/$/, "");
  const proto = req.protocol || "http";
  const reqHost = String(req.get("host") || `localhost:${process.env.PORT || 3000}`).trim();
  const portMatch = reqHost.match(/:(\d+)$/);
  const port = portMatch ? portMatch[1] : String(process.env.PORT || 3000);
  const localUrl = `${proto}://${reqHost}`.replace(/\/$/, "");
  if (configured) {
    return { primaryBase: configured, localFallbackBase: localUrl };
  }

  const tunnelUrl = await resolveActiveTunnelUrl();
  if (tunnelUrl) {
    return { primaryBase: tunnelUrl, localFallbackBase: localUrl };
  }

  const isLoopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqHost);
  if (isLoopback) {
    const ifaces = Object.values(os.networkInterfaces() || {}).flat().filter(Boolean);
    const lan =
      ifaces.find((i) => i.family === "IPv4" && !i.internal && !i.address.startsWith("169.254.") && !i.address.startsWith("172.")) ||
      ifaces.find((i) => i.family === "IPv4" && !i.internal);
    if (lan?.address) {
      return {
        primaryBase: `${proto}://${lan.address}:${port}`,
        localFallbackBase: localUrl,
      };
    }
  }
  return { primaryBase: localUrl, localFallbackBase: "" };
}
function generateBookingCode() {
  return `CW-BK-${crypto.randomInt(10000, 99999)}`;
}

function generateVerificationCode() {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = crypto.randomBytes(6);
  let code = "CW";
  for (let i = 0; i < 6; i += 1) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return code;
}

function generateThreeCharCode() {
  const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let out = "";
  for (let i = 0; i < 3; i += 1) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

function verifyCodeMatch(entered, expected) {
  const cleanEntered = String(entered || "").trim().toUpperCase();
  const cleanExpected = String(expected || "").trim().toUpperCase();
  if (!cleanEntered || !cleanExpected) return false;
  if (!/^[A-Z0-9]+$/.test(cleanEntered) || !/^[A-Z0-9]+$/.test(cleanExpected)) return false;
  const a = Buffer.from(cleanEntered, "utf8");
  const b = Buffer.from(cleanExpected, "utf8");
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseStartVerificationInput(req, expectedBookingId) {
  const rawCodeInput = String(req.body?.verificationCode || "").trim().toUpperCase();
  const rawQrInput = String(req.body?.qrPayload || "").trim();
  const method = rawQrInput ? "qr" : "code";
  let parsedCode = rawCodeInput;

  if (rawQrInput) {
    if (rawQrInput.startsWith("CWSTART:")) {
      const parts = rawQrInput.split(":");
      if (parts.length !== 3 || !parts[1] || !parts[2]) {
        return { error: "Invalid CareWell QR format. Please re-scan the patient pass." };
      }
      if (String(parts[1]).trim() !== String(expectedBookingId).trim()) {
        return { error: "Scanned QR belongs to a different booking." };
      }
      parsedCode = String(parts[2]).trim().toUpperCase();
    } else {
      parsedCode = rawQrInput.trim().toUpperCase();
    }
  }

  if (!parsedCode || !/^[A-Z0-9]{6,12}$/.test(parsedCode)) {
    return { error: "Please scan the Patient QR Code or enter the exact Alpha-Numeric Verification Code." };
  }
  return { parsedCode, method };
}

function formatPatientBooking(doc) {
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  const isPaid = obj.paymentStatus === "Prepaid";
  if (!isPaid) {
    delete obj.verificationCode;
    delete obj.qrPayload;
    delete obj.qrDataUrl;
  }
  if (obj.status !== "awaiting_completion_code") {
    delete obj.completionCode;
  }
  // For nurse services, NEVER expose internal cut breakdown to patient — show only final price!
  if (obj.bookingType !== "doctor") {
    delete obj.basePrice;
    delete obj.cutPercent;
    delete obj.cutAmount;
    delete obj.providerPayoutAmount;
  }
  return obj;
}

const FIXED_DOCTOR_HOME_VISIT_FEE = 300;

function formatNurseBooking(doc) {
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  // Never expose patient's verification secrets or doctor email action token to nurse/doctor feeds
  delete obj.verificationCode;
  delete obj.qrPayload;
  delete obj.qrDataUrl;
  delete obj.doctorActionToken;
  delete obj.completionCode;
  // Expose the clinician's actual payout amount cleanly
  obj.clinicianPayout = Number(
    obj.providerPayoutAmount > 0
      ? obj.providerPayoutAmount
      : obj.basePrice > 0
        ? obj.basePrice
        : obj.price || 0
  );
  return obj;
}

async function resolveDoctorFromRequest(req) {
  const cookies = parseCookie(req.headers.cookie || "");
  const token = String(
    req.headers["x-carewell-session"] ||
      req.query?.token ||
      cookies.carewell_doctor_session ||
      cookies.carewell_session ||
      ""
  ).trim();
  if (!token) return null;
  const doc = await Doctor.findOne({
    sessionToken: token,
    sessionExpiresAt: { $gt: new Date() },
  });
  return doc || null;
}

async function requireDoctorAuth(req, res, next) {
  try {
    const doctor = await resolveDoctorFromRequest(req);
    if (!doctor) {
      return res.status(401).json({ ok: false, code: "DOCTOR_UNAUTHENTICATED", message: "Doctor session expired or invalid. Please log in again." });
    }
    req.doctor = doctor;
    return next();
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Unable to verify doctor session." });
  }
}

async function resolveNurseFromRequest(req) {
  const cookies = parseCookie(req.headers.cookie || "");
  const token = String(
    req.headers["x-carewell-session"] ||
      req.query?.token ||
      cookies.carewell_nurse_session ||
      cookies.carewell_session ||
      ""
  ).trim();
  if (!token) return null;
  const nurse = await Nurse.findOne({
    sessionToken: token,
    sessionExpiresAt: { $gt: new Date() },
  });
  return nurse || null;
}

async function requireNurseAuth(req, res, next) {
  try {
    const nurse = await resolveNurseFromRequest(req);
    if (!nurse) {
      return res.status(401).json({ ok: false, code: "NURSE_UNAUTHENTICATED", message: "Nurse session expired or invalid. Please log in again." });
    }
    req.nurse = nurse;
    return next();
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Unable to verify nurse session." });
  }
}

// ── REAL-TIME SSE STREAM (Patient, Nurse & Doctor) ───────────────────────────
bookingsRouter.get("/stream", async (req, res) => {
  const role = String(req.query?.role || "patient").toLowerCase();
  const cookies = parseCookie(req.headers.cookie || "");
  const roleCookie =
    role === "doctor"
      ? cookies.carewell_doctor_session
      : role === "nurse"
        ? cookies.carewell_nurse_session
        : cookies.carewell_session;
  const token = String(
    req.headers["x-carewell-session"] || req.query?.token || roleCookie || cookies.carewell_session || ""
  ).trim();

  if (!token) {
    return res.status(401).json({ ok: false, message: "Session required for live stream." });
  }

  let clientMeta = null;
  if (role === "nurse") {
    const nurse = await Nurse.findOne({ sessionToken: token, sessionExpiresAt: { $gt: new Date() } }).catch(() => null);
    if (!nurse) return res.status(401).json({ ok: false, message: "Invalid nurse session." });
    clientMeta = { res, role: "nurse", nurseId: nurse.nurseId };
  } else if (role === "doctor") {
    const doc = await Doctor.findOne({ sessionToken: token, sessionExpiresAt: { $gt: new Date() } }).catch(() => null);
    if (!doc) return res.status(401).json({ ok: false, message: "Invalid doctor session." });
    clientMeta = { res, role: "doctor", doctorId: doc.doctorId, homeVisit: doc.homeVisit === true };
  } else {
    const user = await User.findOne({ sessionToken: token, sessionExpiresAt: { $gt: new Date() } }).catch(() => null);
    if (!user) return res.status(401).json({ ok: false, message: "Invalid patient session." });
    clientMeta = { res, role: "patient", patientUserId: String(user._id) };
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, role: clientMeta.role })}\n\n`);
  addSseClient(clientMeta);

  const keepAlive = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(keepAlive);
      removeSseClient(clientMeta);
    }
  }, 20000);

  req.on("close", () => {
    clearInterval(keepAlive);
    removeSseClient(clientMeta);
  });
});

// ── PATIENT: LIST ONLY ON-DUTY HOME-VISIT DOCTORS (FIXED ₹300 BASE + PLATFORM FEE %) ───
bookingsRouter.get("/doctors/home-visit", requireAuth, async (req, res) => {
  try {
    const now = new Date();
    const [docs, cutConfig] = await Promise.all([
      Doctor.find(
        { homeVisit: true, status: { $nin: ["Suspended", "Terminated", "Pending"] } },
        "doctorId name specialty experience clinicName clinicAddress nearestStation workingTime workingHours availability doctorPhoto photo gender role homeVisit status dutyStatus dutyManualOverride"
      )
        .sort({ createdAt: -1 })
        .lean(),
      getCommissionConfig(),
    ]);
    const docFee = calculateDoctorFeeBreakdown(cutConfig);
    const onDutyDocs = docs.filter((d) => isClinicianOnDuty(d, now));

    const safeDoctors = onDutyDocs.map((d) => ({
      _id: String(d._id),
      doctorId: d.doctorId,
      name: d.name ? (String(d.name).toLowerCase().startsWith("dr") ? d.name : `Dr. ${d.name}`) : "CareWell Doctor",
      specialty: d.specialty || "General Physician",
      experience: d.experience || "1",
      clinicName: d.clinicName || "CareWell Partner Clinic",
      clinicAddress: d.clinicAddress || "",
      nearestStation: d.nearestStation || "",
      workingTime: d.workingTime || d.workingHours || d.availability || "Available",
      photo: d.doctorPhoto || d.photo || "head_doctor_avatar_2x.png",
      role: d.role || "Medical Doctor",
      homeVisit: true,
      onDuty: true,
      baseFee: docFee.baseFee,
      platformFeePercent: docFee.platformFeePercent,
      platformFee: docFee.platformFee,
      consultationFee: docFee.totalFee,
    }));

    return res.json({
      ok: true,
      fixedFee: docFee.baseFee,
      baseFee: docFee.baseFee,
      platformFeePercent: docFee.platformFeePercent,
      platformFee: docFee.platformFee,
      totalFee: docFee.totalFee,
      doctors: safeDoctors,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to load home-visit doctors." });
  }
});

// ── PATIENT: CREATE BOOKING & BROADCAST TO ALL NURSES OR HOME-VISIT DOCTORS ──
bookingsRouter.post("/", requireAuth, async (req, res) => {
  try {
    const {
      bookingType: rawType,
      preferredDoctorId: rawPreferredDoctorId,
      serviceId,
      serviceName,
      preferredTime,
      notes,
      address,
    } = req.body || {};
    const bookingType = String(rawType || "nurse").toLowerCase() === "doctor" ? "doctor" : "nurse";
    const cleanAddr = String(address || "").trim();
    if (!cleanAddr || cleanAddr === "Address not set") {
      return res.status(400).json({ ok: false, message: "Please set a valid service address before confirming booking." });
    }

    const cutConfig = await getCommissionConfig();
    let svc = null;
    let finalServiceName = "";
    let finalCategory = "Basic Nursing";
    let finalPrice = 0;
    let basePrice = 0;
    let cutPercent = 0;
    let cutAmount = 0;
    let providerPayoutAmount = 0;
    let platformFeeMode = "included_final_price";
    let finalPriceUnit = "Visit";
    let preferredDoctorId = "";

    if (bookingType === "doctor") {
      const docFee = calculateDoctorFeeBreakdown(cutConfig);
      basePrice = docFee.baseFee;
      cutPercent = docFee.platformFeePercent;
      cutAmount = docFee.platformFee;
      finalPrice = docFee.totalFee;
      providerPayoutAmount = docFee.doctorPayout;
      platformFeeMode = "platform_fee";
      finalPriceUnit = "Home Visit";
      finalCategory = "Doctor Home Visit";
      finalServiceName = "Doctor Home Visit Consultation";
      // Broadcast to ALL on-duty home-visit doctors simultaneously (first-to-accept wins)
      preferredDoctorId = "";

      const nowCheck = new Date();
      const eligibleDocs = await Doctor.find(
        { homeVisit: true, status: { $nin: ["Suspended", "Terminated", "Pending"] } },
        "doctorId status dutyStatus dutyManualOverride workingTime workingHours availability"
      ).lean();
      const anyOnDuty = eligibleDocs.some((d) => isClinicianOnDuty(d, nowCheck));
      if (!anyOnDuty) {
        return res.status(409).json({
          ok: false,
          code: "NO_DOCTOR_ON_DUTY",
          message: "No Home-Visit CareWell doctors are currently on duty. Please try again in a few moments.",
        });
      }
    } else {
      if (serviceId && mongoose.Types.ObjectId.isValid(String(serviceId))) {
        svc = await Service.findById(serviceId).lean();
      }
      if (!svc && serviceName) {
        svc = await Service.findOne({ serviceName: String(serviceName).trim() }).lean();
      }

      finalServiceName = svc?.serviceName || String(serviceName || "").trim();
      const rawBasePrice = Number(svc?.price ?? req.body?.basePrice ?? req.body?.price ?? 0);
      finalCategory = svc?.category || String(req.body?.category || "Basic Nursing");
      finalPriceUnit = svc?.priceUnit || String(req.body?.priceUnit || "Visit");
      if (!finalServiceName || !Number.isFinite(rawBasePrice) || rawBasePrice <= 0) {
        return res.status(400).json({ ok: false, message: "Valid CareWell service and pricing required." });
      }
      const nursePricing = calculateNurseServicePricing(rawBasePrice, cutConfig);
      basePrice = nursePricing.basePrice;
      cutPercent = nursePricing.cutPercent;
      cutAmount = nursePricing.cutAmount;
      finalPrice = nursePricing.finalPrice;
      providerPayoutAmount = nursePricing.nursePayout;
      platformFeeMode = "included_final_price";
    }

    const cleanClientRequestId = String(req.body?.clientRequestId || "").trim().slice(0, 80);
    const patientIdStr = String(req.user._id);

    // Prevent duplicate booking requests & double notifications (by clientRequestId or 10s window)
    if (cleanClientRequestId) {
      const existingByReq = await ServiceBooking.findOne({
        patientUserId: patientIdStr,
        clientRequestId: cleanClientRequestId,
      });
      if (existingByReq) {
        return res.status(200).json({
          ok: true,
          deduped: true,
          message: "Booking request already submitted.",
          booking: formatPatientBooking(existingByReq),
        });
      }
    }
    const recentDup = await ServiceBooking.findOne({
      patientUserId: patientIdStr,
      bookingType,
      serviceName: finalServiceName,
      preferredDoctorId,
      status: bookingType === "doctor" ? "searching_doctor" : "searching_nurse",
      createdAt: { $gte: new Date(Date.now() - 10 * 1000) },
    });
    if (recentDup) {
      return res.status(200).json({
        ok: true,
        deduped: true,
        message: "Your request is already live and searching for a CareWell clinician.",
        booking: formatPatientBooking(recentDup),
      });
    }

    const p1 = req.user.personalInformation || {};
    const p2 = req.user.contactInformation || {};
    const patientCode = await ensureUserPatientCode(req.user);
    const patientName = String(p1.fullName || req.user.fullName || "CareWell Patient").trim();
    const patientPhone = String(p2.phoneNumber || req.user.phoneNumber || "").trim();
    const patientEmail = String(p2.email || req.user.email || "").trim();

    let bookingCode = generateBookingCode();
    while (await ServiceBooking.exists({ bookingCode })) {
      bookingCode = generateBookingCode();
    }

    const now = new Date();
    const searchExpiresAt = new Date(now.getTime() + SEARCH_TIMEOUT_MS);
    const bookedAtStr = now.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
    const bookedDay = now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long" });
    const finalBookedTime = String(preferredTime || "").trim() || bookedAtStr;
    const doctorActionToken = bookingType === "doctor" ? crypto.randomBytes(24).toString("hex") : "";

    const booking = await ServiceBooking.create({
      bookingCode,
      bookingType,
      preferredDoctorId,
      patientUserId: patientIdStr,
      clientRequestId: cleanClientRequestId,
      searchExpiresAt,
      patientCode,
      patientName,
      patientPhone,
      patientEmail,
      address: cleanAddr,
      preferredTime: finalBookedTime,
      bookedDay,
      notes: String(notes || "").trim(),
      serviceId: svc ? String(svc._id) : String(serviceId || ""),
      serviceName: finalServiceName,
      category: finalCategory,
      price: finalPrice,
      basePrice,
      cutPercent,
      cutAmount,
      providerPayoutAmount,
      platformFeeMode,
      priceUnit: finalPriceUnit,
      status: bookingType === "doctor" ? "searching_doctor" : "searching_nurse",
      paymentStatus: "unpaid",
      doctorActionToken,
    });

    const providerPayload = formatNurseBooking(booking);
    if (bookingType === "doctor") {
      // Broadcast simultaneously to ALL on-duty Home-Visit doctors (first-to-accept wins)
      const onDutyDocs = await broadcastToOnDutyDoctors(providerPayload);

      // Email all on-duty Home-Visit doctors with one-click Confirm / Reject links
      const { primaryBase, localFallbackBase } = await getEmailActionBaseUrls(req);
      const actionPath = `/api/bookings/${encodeURIComponent(String(booking._id))}/doctor-email-action`;
      for (const docRec of onDutyDocs) {
        if (!docRec.email) continue;
        const queryQs = `token=${encodeURIComponent(doctorActionToken)}&doctorId=${encodeURIComponent(docRec.doctorId)}`;
        const confirmUrl = `${primaryBase}${actionPath}?action=confirm&${queryQs}`;
        const rejectUrl = `${primaryBase}${actionPath}?action=reject&${queryQs}`;
        const localConfirmUrl = localFallbackBase && localFallbackBase !== primaryBase
          ? `${localFallbackBase}${actionPath}?action=confirm&${queryQs}`
          : "";
        const localRejectUrl = localFallbackBase && localFallbackBase !== primaryBase
          ? `${localFallbackBase}${actionPath}?action=reject&${queryQs}`
          : "";
        const docDisplay = String(docRec.name || "Doctor").toLowerCase().startsWith("dr") ? docRec.name : `Dr. ${docRec.name}`;
        sendMail({
          to: docRec.email,
          subject: `New CareWell Home Visit Request from ${patientName} (${patientCode || bookingCode})`,
          title: "New Patient Home Visit Request",
          heading: `Request from ${patientName}`,
          message: `
            <p>Hello <strong>${docDisplay}</strong>,</p>
            <p>A CareWell patient has requested a <strong>Home Visit Consultation (₹${finalPrice})</strong>. This request has been sent to all on-duty Home-Visit doctors — <strong>the first doctor to accept will be assigned.</strong></p>
            <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:14px;padding:18px 20px;margin:18px 0;">
              <p style="margin:5px 0;"><strong>Patient Name:</strong> ${patientName}</p>
              <p style="margin:5px 0;"><strong>User Unique ID:</strong> ${patientCode || "N/A"}</p>
              <p style="margin:5px 0;"><strong>Booking Code:</strong> ${bookingCode}</p>
              <p style="margin:5px 0;"><strong>Day &amp; Time:</strong> ${bookedDay}, ${finalBookedTime}</p>
              <p style="margin:5px 0;"><strong>Visit Address:</strong> ${cleanAddr}</p>
              ${booking.notes ? `<p style="margin:5px 0;"><strong>Patient Notes:</strong> ${booking.notes}</p>` : ""}
              <p style="margin:5px 0;"><strong>Consultation Fee:</strong> ₹${basePrice} (Your Payout)${cutAmount > 0 ? ` • Patient Total with ${cutPercent}% Platform Fee: ₹${finalPrice}` : ""}</p>
            </div>
            <div style="margin:24px 0;display:flex;gap:12px;flex-wrap:wrap;">
              <a href="${confirmUrl}" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px;margin-right:10px;">Confirm First ✓</a>
              <a href="${rejectUrl}" style="display:inline-block;background:#dc2626;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px;">Decline ✕</a>
            </div>
            ${localConfirmUrl ? `<p style="font-size:12px;color:#475569;margin-top:8px;">Opening on the server computer itself? Use <a href="${localConfirmUrl}" style="color:#059669;font-weight:700;">Local Confirm</a> or <a href="${localRejectUrl}" style="color:#dc2626;font-weight:700;">Local Decline</a>.</p>` : ""}
            <p style="font-size:12px;color:#64748b;">You can also accept directly inside your CareWell Doctor Dashboard (first to accept wins).</p>
          `,
          redactLogs: false,
        })
          .then(() =>
            ServiceBooking.updateOne(
              { _id: booking._id },
              { $set: { requestEmailSent: true, requestEmailSentAt: new Date() } }
            )
          )
          .catch((mailErr) => {
            console.warn("[DOCTOR REQUEST EMAIL WARN]", mailErr.message);
          });
      }
    } else {
      await broadcastToOnDutyNurses(providerPayload);
    }

    return res.status(201).json({
      ok: true,
      message:
        bookingType === "doctor"
          ? "Request broadcasted to all on-duty Home-Visit doctors! First doctor to accept will be assigned."
          : "Booking confirmed! Broadcasted to all on-duty CareWell nurses...",
      booking: formatPatientBooking(booking),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to create booking." });
  }
});

// ── PATIENT: LIST OWN BOOKINGS ───────────────────────────────────────────────
bookingsRouter.get("/me", requireAuth, async (req, res) => {
  try {
    await expireTimedOutSearches();
    const list = await ServiceBooking.find({ patientUserId: String(req.user._id) })
      .sort({ createdAt: -1 })
      .limit(50);
    return res.json({
      ok: true,
      bookings: list.map(formatPatientBooking),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to load bookings." });
  }
});

// ── PATIENT: CANCEL UNPAID / SEARCHING BOOKING ───────────────────────────────
bookingsRouter.post("/:id/cancel", requireAuth, async (req, res) => {
  try {
    const booking = await ServiceBooking.findOneAndUpdate(
      {
        _id: req.params.id,
        patientUserId: String(req.user._id),
        status: { $in: ["searching_nurse", "nurse_accepted", "searching_doctor", "doctor_accepted"] },
        paymentStatus: "unpaid",
      },
      { $set: { status: "cancelled" } },
      { new: true }
    );
    if (!booking) {
      return res.status(400).json({ ok: false, message: "Only unpaid bookings before treatment can be cancelled." });
    }
    broadcastBookingEvent("booking_cancelled", { bookingId: String(booking._id) });
    return res.json({ ok: true, booking: formatPatientBooking(booking) });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to cancel booking." });
  }
});

// ── PATIENT: PAY VIA CAREWELL PAY GATEWAY OR WALLET ──────────────────────────
bookingsRouter.post("/:id/pay", requireAuth, async (req, res) => {
  try {
    const paymentMethod = String(req.body?.paymentMethod || "Razorpay").trim();
    const allowedMethods = new Set(["CareWell Wallet", "Razorpay"]);
    if (!allowedMethods.has(paymentMethod)) {
      return res.status(400).json({ ok: false, message: "Please pay using Razorpay or CareWell Wallet." });
    }

    const booking = await ServiceBooking.findOne({
      _id: req.params.id,
      patientUserId: String(req.user._id),
    });
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Booking not found." });
    }
    if (booking.paymentStatus === "Prepaid") {
      return res.json({
        ok: true,
        alreadyPaid: true,
        message: "Booking is already Prepaid.",
        booking: formatPatientBooking(booking),
      });
    }
    if (booking.status !== "nurse_accepted" && booking.status !== "doctor_accepted") {
      return res.status(400).json({
        ok: false,
        message: "Please wait for a CareWell clinician to accept your booking before completing payment.",
      });
    }

    const originalAmount = Number(booking.price || 0);
    const requestedCoupon = String(req.body?.couponCode || "").trim().toUpperCase();
    const couponCheck = await validateCouponForBooking({
      code: requestedCoupon,
      userId: req.user._id,
      bookingPrice: originalAmount,
    });
    if (!couponCheck.ok) {
      return res.status(400).json(couponCheck);
    }
    if (couponCheck.applied && couponCheck.coupon?.code) {
      const concurrentDup = await ServiceBooking.exists({
        _id: { $ne: booking._id },
        patientUserId: String(req.user._id),
        couponCode: couponCheck.coupon.code,
        paymentStatus: "Prepaid",
      });
      if (concurrentDup) {
        return res.status(400).json({
          ok: false,
          code: "COUPON_ALREADY_USED",
          message: `You have already redeemed coupon "${couponCheck.coupon.code}" on this CareWell account.`,
        });
      }
    }
    const amount = couponCheck.payableAmount;
    const appliedCouponCode = couponCheck.applied ? couponCheck.coupon.code : "";
    const appliedCouponDiscount = couponCheck.applied ? couponCheck.discountApplied : 0;
    const appliedCouponType = couponCheck.applied ? couponCheck.coupon.discountType : "";
    const appliedCouponValue = couponCheck.applied ? couponCheck.coupon.discountAmount : 0;
    let txnId = `CWW-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    let updatedBalance = Number(req.user.walletBalance || 0);
    if (paymentMethod === "CareWell Wallet") {
      const walletTxn = {
        txnId,
        type: "debit",
        amount,
        title: `Paid: ${booking.serviceName} (${booking.bookingCode})${appliedCouponCode ? ` • ${appliedCouponCode}` : ""}`,
        method: "CareWell Wallet",
        referenceId: booking.bookingCode,
        createdAt: new Date().toISOString(),
      };
      const debited = await User.findOneAndUpdate(
        { _id: req.user._id, walletBalance: { $gte: amount } },
        {
          $inc: { walletBalance: -amount },
          $push: {
            walletTransactions: { $each: [walletTxn], $position: 0, $slice: 50 },
          },
        },
        { new: true }
      );
      if (!debited) {
        return res.status(400).json({
          ok: false,
          code: "INSUFFICIENT_WALLET_BALANCE",
          message: `Insufficient CareWell Wallet balance (₹${updatedBalance}). Please pay via Razorpay or add money to Wallet.`,
        });
      }
      updatedBalance = Number(debited.walletBalance || 0);
    } else {
      const razorpay_payment_id = String(req.body?.razorpay_payment_id || "").trim();
      const razorpay_order_id = String(req.body?.razorpay_order_id || "").trim();
      const razorpay_signature = String(req.body?.razorpay_signature || "").trim();

      if (!verifyRazorpaySignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature })) {
        return res.status(400).json({
          ok: false,
          code: "INVALID_RAZORPAY_SIGNATURE",
          message: "Razorpay payment signature verification failed.",
        });
      }
      txnId = razorpay_payment_id;
      const gatewayTxn = {
        txnId,
        type: "payment",
        amount,
        title: `Razorpay: ${booking.serviceName}${appliedCouponCode ? ` • ${appliedCouponCode}` : ""}`,
        method: "Razorpay",
        referenceId: razorpay_order_id || booking.bookingCode,
        createdAt: new Date().toISOString(),
      };
      await User.findByIdAndUpdate(req.user._id, {
        $push: {
          walletTransactions: { $each: [gatewayTxn], $position: 0, $slice: 50 },
        },
      });
    }

    const verificationCode = generateVerificationCode();
    const qrPayload = `CWSTART:${String(booking._id)}:${verificationCode}`;
    const qrDataUrl = await QRCode.toDataURL(qrPayload, {
      width: 320,
      margin: 2,
      color: { dark: "#061c3d", light: "#ffffff" },
    });

    const paidBooking = await ServiceBooking.findOneAndUpdate(
      { _id: booking._id, paymentStatus: "unpaid" },
      {
        $set: {
          status: "paid_awaiting_arrival",
          paymentStatus: "Prepaid",
          paymentMethod,
          paymentTransactionId: txnId,
          paidAt: new Date(),
          verificationCode,
          qrPayload,
          qrDataUrl,
          originalPrice: originalAmount,
          couponCode: appliedCouponCode,
          couponDiscountType: appliedCouponType,
          couponDiscountValue: appliedCouponValue,
          couponDiscountAmount: appliedCouponDiscount,
          finalPaidAmount: amount,
        },
      },
      { new: true }
    );

    if (!paidBooking) {
      return res.status(409).json({ ok: false, message: "Payment already recorded." });
    }

    // Record exact CareWell commission (Cut) calculation in History
    try {
      await recordBookingCommissionHistory(paidBooking);
    } catch (cutHistErr) {
      console.warn("[CUT HISTORY RECORD WARN]", cutHistErr.message);
    }

    // Look up assigned Clinician's (Doctor or Nurse) email in DB and dispatch official Payment Receipt email
    const isDoctorBk = paidBooking.bookingType === "doctor";
    const clinicianPayout = Number(
      paidBooking.providerPayoutAmount > 0
        ? paidBooking.providerPayoutAmount
        : paidBooking.basePrice > 0
          ? paidBooking.basePrice
          : amount
    );
    let staffEmail = isDoctorBk ? paidBooking.doctorEmail : paidBooking.nurseEmail;
    let staffGreetingName = isDoctorBk ? (paidBooking.doctorName || "CareWell Doctor") : (paidBooking.nurseName || "CareWell Nurse");
    if (!staffEmail && isDoctorBk && paidBooking.doctorId) {
      const docRec = await Doctor.findOne({ doctorId: paidBooking.doctorId }, "email name").lean();
      staffEmail = docRec?.email || "";
    } else if (!staffEmail && !isDoctorBk && paidBooking.nurseId) {
      const nurseRec = await Nurse.findOne({ nurseId: paidBooking.nurseId }, "email name").lean();
      staffEmail = nurseRec?.email || "";
    }

    if (staffEmail) {
      try {
        await sendMail({
          to: staffEmail,
          subject: `CareWell Prepaid Visit Confirmed — ₹${amount} (${paidBooking.bookingCode})`,
          title: "CareWell Visit Payment Receipt",
          heading: `Prepaid Visit Confirmed — ₹${amount}`,
          message: `
            <p>Hello <strong>${staffGreetingName}</strong>,</p>
            <p>The patient has completed the payment via <strong>Razorpay Checkout (${paymentMethod})</strong>. This booking is now <strong>PREPAID</strong>.</p>
            <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:14px;padding:18px 20px;margin:20px 0;">
              <p style="margin:6px 0;"><strong>Booking ID:</strong> ${paidBooking.bookingCode}</p>
              <p style="margin:6px 0;"><strong>Booked Date &amp; Time:</strong> ${paidBooking.preferredTime || new Date(paidBooking.createdAt).toLocaleString("en-IN")}</p>
              <p style="margin:6px 0;"><strong>Transaction Ref:</strong> ${txnId}</p>
              <p style="margin:6px 0;"><strong>Patient Name:</strong> ${paidBooking.patientName}</p>
              <p style="margin:6px 0;"><strong>Service:</strong> ${paidBooking.serviceName} (${paidBooking.category})</p>
              <p style="margin:6px 0;"><strong>Visit Address:</strong> ${paidBooking.address}</p>
              <p style="margin:6px 0;"><strong>Amount Paid:</strong> ₹${amount}${appliedCouponCode ? ` <span style="font-size:12px;color:#0b4f8c;">(Coupon ${appliedCouponCode}: -₹${appliedCouponDiscount})</span>` : ""} <span style="display:inline-block;background:#dcfce7;color:#15803d;font-weight:800;padding:2px 8px;border-radius:999px;font-size:12px;">PREPAID</span></p>
            </div>
            <p style="color:#0b4f8c;font-weight:600;">Important: Upon reaching the patient's doorstep, scan the Patient's CareWell QR Code or enter their Alpha-Numeric Verification Code in your ${isDoctorBk ? "Doctor" : "Nurse"} Dashboard to begin ${isDoctorBk ? "consultation" : "treatment"} and mark ₹${clinicianPayout} to your earnings.</p>
          `,
          redactLogs: false,
        });
        await ServiceBooking.updateOne(
          { _id: paidBooking._id },
          { $set: { receiptEmailSent: true, receiptEmailSentAt: new Date() } }
        );
      } catch (mailErr) {
        console.warn("[BOOKING RECEIPT EMAIL WARN]", mailErr.message);
      }
    }

    broadcastBookingEvent(
      "booking_paid",
      {
        bookingId: String(paidBooking._id),
        booking: formatNurseBooking(paidBooking),
      },
      (c) =>
        (c.role === "nurse" && c.nurseId === paidBooking.nurseId) ||
        (c.role === "doctor" && c.doctorId === paidBooking.doctorId) ||
        (c.role === "patient" && c.patientUserId === paidBooking.patientUserId)
    );

    return res.json({
      ok: true,
      message: `Payment successful! Booking is Prepaid. Share your QR / Verification Code when the ${isDoctorBk ? "doctor" : "nurse"} arrives.`,
      walletBalance: updatedBalance,
      booking: formatPatientBooking(paidBooking),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Payment failed. Please retry." });
  }
});

// ── NURSE: LIVE INCOMING REQUESTS + ASSIGNED VISITS + EARNINGS ───────────────
bookingsRouter.get("/nurse/feed", requireNurseAuth, async (req, res) => {
  try {
    await expireTimedOutSearches();
    const now = new Date();
    const nurseOnDuty = isClinicianOnDuty(req.nurse, now);
    const [incomingRequests, myBookings] = await Promise.all([
      nurseOnDuty
        ? ServiceBooking.find({
            status: "searching_nurse",
            $or: [{ searchExpiresAt: null }, { searchExpiresAt: { $exists: false } }, { searchExpiresAt: { $gt: now } }],
          })
            .sort({ createdAt: -1 })
            .limit(30)
        : Promise.resolve([]),
      ServiceBooking.find({ nurseId: req.nurse.nurseId }).sort({ createdAt: -1 }).limit(50),
    ]);

    const verifiedVisits = myBookings.filter((b) => b.earningsCredited);
    const pendingPaidVisits = myBookings.filter((b) => b.status === "paid_awaiting_arrival");
    const totalEarnings = verifiedVisits.reduce((sum, b) => sum + Number(b.nurseEarningAmount || b.providerPayoutAmount || b.basePrice || b.price || 0), 0);
    const pendingAmount = pendingPaidVisits.reduce((sum, b) => sum + Number(b.providerPayoutAmount || b.basePrice || b.price || 0), 0);
    const completedVisitsCount = myBookings.filter((b) => b.status === "completed").length;

    return res.json({
      ok: true,
      isOnDuty: nurseOnDuty,
      incomingRequests: incomingRequests.map(formatNurseBooking),
      myBookings: myBookings.map(formatNurseBooking),
      earningsSummary: {
        totalEarnings,
        verifiedVisitsCount: verifiedVisits.length,
        completedVisitsCount,
        pendingVerificationCount: pendingPaidVisits.length,
        pendingAmount,
        averagePayout: verifiedVisits.length > 0 ? Math.round(totalEarnings / verifiedVisits.length) : 0,
        ledger: verifiedVisits.map((b) => ({
          bookingId: String(b._id),
          bookingCode: b.bookingCode,
          serviceName: b.serviceName,
          patientName: b.patientName,
          amount: Number(b.nurseEarningAmount || b.providerPayoutAmount || b.basePrice || b.price || 0),
          bookedTime: b.preferredTime || "",
          verifiedMethod: b.verifiedMethod || "code",
          creditedAt: b.earningsCreditedAt || b.treatmentStartedAt || b.updatedAt,
          status: b.status,
        })),
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to fetch nurse bookings feed." });
  }
});

// ── NURSE: ATOMIC FIRST-TO-ACCEPT CLAIM ──────────────────────────────────────
bookingsRouter.post("/:id/accept", requireNurseAuth, async (req, res) => {
  try {
    const nurse = req.nurse;
    const now = new Date();
    if (!isClinicianOnDuty(nurse, now)) {
      return res.status(403).json({
        ok: false,
        code: "NURSE_OFF_DUTY",
        message: "You are currently Off Duty or outside your shift schedule. Turn Duty ON to accept requests.",
      });
    }
    await expireTimedOutSearches();
    const accepted = await ServiceBooking.findOneAndUpdate(
      {
        _id: req.params.id,
        status: "searching_nurse",
        $or: [{ searchExpiresAt: null }, { searchExpiresAt: { $exists: false } }, { searchExpiresAt: { $gt: now } }],
      },
      {
        $set: {
          status: "nurse_accepted",
          nurseId: nurse.nurseId,
          nurseDbId: String(nurse._id),
          nurseName: nurse.name || "CareWell Nurse",
          nurseEmail: nurse.email || "",
          nursePhone: nurse.phone || "",
          nurseSpecialty: nurse.specialty || "Home Care Nurse",
          nurseExperience: nurse.experience || "1",
          nursePhoto: nurse.photo || "nurse_default_avatar.jpg",
          acceptedAt: new Date(),
        },
      },
      { new: true }
    );

    if (!accepted) {
      return res.status(409).json({
        ok: false,
        code: "ALREADY_TAKEN",
        message: "This booking request was already accepted or cancelled.",
      });
    }

    // Notify ALL nurses (to remove incoming card) and target Patient (to show assigned nurse & payment option)
    broadcastBookingEvent(
      "booking_accepted",
      {
        bookingId: String(accepted._id),
        acceptedByNurseId: nurse.nurseId,
        booking: formatNurseBooking(accepted),
      }
    );

    return res.json({
      ok: true,
      message: `Booking ${accepted.bookingCode} accepted! Waiting for patient prepaid confirmation.`,
      booking: formatNurseBooking(accepted),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to accept booking." });
  }
});

// ── NURSE: VERIFY QR OR ALPHA-NUMERIC CODE TO START TREATMENT & MARK EARNINGS
bookingsRouter.post("/:id/verify-start", requireNurseAuth, async (req, res) => {
  try {
    const parsed = parseStartVerificationInput(req, req.params.id);
    if (parsed.error) {
      return res.status(400).json({ ok: false, code: "INVALID_VERIFICATION_INPUT", message: parsed.error });
    }
    const { parsedCode, method } = parsed;

    const booking = await ServiceBooking.findOne({
      _id: req.params.id,
      nurseId: req.nurse.nurseId,
    });
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Assigned booking not found." });
    }
    if (booking.paymentStatus !== "Prepaid") {
      return res.status(400).json({ ok: false, message: "Patient payment is not Prepaid yet." });
    }
    if (booking.status !== "paid_awaiting_arrival" || booking.earningsCredited === true) {
      return res.status(409).json({
        ok: false,
        code: "ALREADY_VERIFIED_OR_INVALID_STATE",
        message: "This visit has already been verified or is not awaiting arrival verification.",
      });
    }

    const expected = String(booking.verificationCode || "").trim().toUpperCase();
    if (!expected || !verifyCodeMatch(parsedCode, expected)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_VERIFICATION_CODE",
        message: "Verification code or QR does not match. Please re-check with the patient.",
      });
    }

    const earnAmt = Number(
      booking.providerPayoutAmount > 0
        ? booking.providerPayoutAmount
        : booking.basePrice > 0
          ? booking.basePrice
          : booking.price || 0
    );
    const now = new Date();
    const updated = await ServiceBooking.findOneAndUpdate(
      {
        _id: booking._id,
        nurseId: req.nurse.nurseId,
        status: "paid_awaiting_arrival",
        paymentStatus: "Prepaid",
        earningsCredited: { $ne: true },
        verificationCode: expected,
      },
      {
        $set: {
          status: "treatment_started",
          verifiedMethod: method,
          treatmentStartedAt: now,
          earningsCredited: true,
          nurseEarningAmount: earnAmt,
          earningsCreditedAt: now,
        },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(409).json({ ok: false, message: "Visit already verified or code mismatch." });
    }

    await Nurse.updateOne(
      { nurseId: req.nurse.nurseId },
      { $inc: { totalEarnings: earnAmt, completedVisitsCount: 1 } }
    );

    broadcastBookingEvent(
      "treatment_started",
      {
        bookingId: String(updated._id),
        creditedAmount: earnAmt,
        booking: formatNurseBooking(updated),
      },
      (c) =>
        (c.role === "patient" && c.patientUserId === updated.patientUserId) ||
        (c.role === "nurse" && c.nurseId === updated.nurseId)
    );

    return res.json({
      ok: true,
      message: `Verified! Treatment started & ₹${earnAmt} marked to your CareWell Earnings.`,
      creditedAmount: earnAmt,
      booking: formatNurseBooking(updated),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to verify treatment start." });
  }
});

// ── NURSE: REQUEST 3-CHAR COMPLETION CODE ────────────────────────────────────
bookingsRouter.post("/:id/nurse-request-complete", requireNurseAuth, async (req, res) => {
  try {
    const booking = await ServiceBooking.findOne({
      _id: req.params.id,
      nurseId: req.nurse.nurseId,
      paymentStatus: "Prepaid",
      earningsCredited: true,
      verifiedMethod: { $in: ["qr", "code"] },
      status: { $in: ["treatment_started", "awaiting_completion_code"] },
    });
    if (!booking) {
      return res.status(400).json({
        ok: false,
        message: "Only prepaid visits that were verified via Patient QR/Code at arrival can request completion.",
      });
    }

    if (booking.status !== "awaiting_completion_code" || !/^[A-Z0-9]{3}$/.test(String(booking.completionCode || ""))) {
      booking.status = "awaiting_completion_code";
      booking.completionCode = generateThreeCharCode();
      booking.completionRequestedAt = new Date();
      await booking.save();
    }

    const patientPayload = formatPatientBooking(booking);
    const staffPayload = formatNurseBooking(booking);

    broadcastBookingEvent(
      "completion_code_requested",
      { bookingId: String(booking._id), booking: patientPayload },
      (c) => c.role === "patient" && c.patientUserId === String(booking.patientUserId)
    );
    broadcastBookingEvent(
      "booking_update",
      { bookingId: String(booking._id), booking: staffPayload },
      (c) => c.role === "nurse" && c.nurseId === booking.nurseId
    );

    return res.json({
      ok: true,
      message: "3-character completion code sent to patient. Enter the code from patient to finish.",
      booking: staffPayload,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to request visit completion." });
  }
});

// ── NURSE: COMPLETE TREATMENT (REQUIRES 3-CHAR PATIENT CODE) ─────────────────
bookingsRouter.post("/:id/complete", requireNurseAuth, async (req, res) => {
  try {
    const submittedCode = String(req.body?.completionCode || "").trim().toUpperCase();
    if (!submittedCode || !/^[A-Z0-9]{3}$/.test(submittedCode)) {
      return res.status(400).json({ ok: false, code: "INVALID_END_CODE_FORMAT", message: "Enter the exact 3-character alphanumeric completion code from the patient." });
    }

    const booking = await ServiceBooking.findOne({
      _id: req.params.id,
      nurseId: req.nurse.nurseId,
      paymentStatus: "Prepaid",
      earningsCredited: true,
      verifiedMethod: { $in: ["qr", "code"] },
      status: "awaiting_completion_code",
    });
    if (!booking) {
      return res.status(400).json({ ok: false, message: "Please verify arrival code and request visit completion first." });
    }

    const expected = String(booking.completionCode || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{3}$/.test(expected) || !verifyCodeMatch(submittedCode, expected)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_END_CODE",
        message: "Invalid 3-character completion code. Ask the patient for the End? code.",
      });
    }

    const completed = await ServiceBooking.findOneAndUpdate(
      {
        _id: booking._id,
        nurseId: req.nurse.nurseId,
        paymentStatus: "Prepaid",
        earningsCredited: true,
        verifiedMethod: { $in: ["qr", "code"] },
        status: "awaiting_completion_code",
        completionCode: expected,
      },
      {
        $set: {
          status: "completed",
          completedAt: new Date(),
          completionCode: null,
        },
      },
      { new: true }
    );
    if (!completed) {
      return res.status(409).json({ ok: false, message: "Visit completion code mismatch or already completed." });
    }

    broadcastBookingEvent(
      "treatment_completed",
      { bookingId: String(completed._id), booking: formatNurseBooking(completed) },
      (c) =>
        (c.role === "patient" && c.patientUserId === String(completed.patientUserId)) ||
        (c.role === "nurse" && c.nurseId === completed.nurseId)
    );

    return res.json({
      ok: true,
      message: `Visit ${completed.bookingCode} verified & marked Completed!`,
      booking: formatNurseBooking(completed),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to complete booking." });
  }
});

// ── DOCTOR: LIVE INCOMING HOME-VISIT REQUESTS + ASSIGNED VISITS + HISTORY ────
bookingsRouter.get("/doctor/feed", requireDoctorAuth, async (req, res) => {
  try {
    await expireTimedOutSearches();
    const doc = req.doctor;
    const now = new Date();
    const isHomeVisitEnabled = doc.homeVisit === true;
    const isDoctorOnDuty = isClinicianOnDuty(doc, now);
    const [incomingRequests, myBookings, historyBookings] = await Promise.all([
      isHomeVisitEnabled && isDoctorOnDuty
        ? ServiceBooking.find({
            bookingType: "doctor",
            status: "searching_doctor",
            rejectedDoctorIds: { $ne: doc.doctorId },
            $and: [
              { $or: [{ preferredDoctorId: "" }, { preferredDoctorId: { $exists: false } }, { preferredDoctorId: doc.doctorId }] },
              { $or: [{ searchExpiresAt: null }, { searchExpiresAt: { $exists: false } }, { searchExpiresAt: { $gt: now } }] },
            ],
          })
            .sort({ createdAt: -1 })
            .limit(30)
        : Promise.resolve([]),
      ServiceBooking.find({ bookingType: "doctor", doctorId: doc.doctorId, status: { $ne: "doctor_rejected" } })
        .sort({ createdAt: -1 })
        .limit(50),
      ServiceBooking.find({
        bookingType: "doctor",
        $or: [{ doctorId: doc.doctorId }, { preferredDoctorId: doc.doctorId }],
      })
        .sort({ createdAt: -1 })
        .limit(100),
    ]);

    const verifiedVisits = myBookings.filter((b) => b.earningsCredited);
    const pendingPaidVisits = myBookings.filter((b) => b.status === "paid_awaiting_arrival");
    const totalEarnings = verifiedVisits.reduce((sum, b) => sum + Number(b.nurseEarningAmount || b.providerPayoutAmount || b.basePrice || FIXED_DOCTOR_HOME_VISIT_FEE), 0);
    const pendingAmount = pendingPaidVisits.reduce((sum, b) => sum + Number(b.providerPayoutAmount || b.basePrice || FIXED_DOCTOR_HOME_VISIT_FEE), 0);
    const completedVisitsCount = myBookings.filter((b) => b.status === "completed").length;

    return res.json({
      ok: true,
      homeVisitEnabled: isHomeVisitEnabled,
      isOnDuty: isDoctorOnDuty,
      fixedFee: FIXED_DOCTOR_HOME_VISIT_FEE,
      incomingRequests: incomingRequests.map(formatNurseBooking),
      myBookings: myBookings.map(formatNurseBooking),
      historyBookings: historyBookings.map(formatNurseBooking),
      earningsSummary: {
        totalEarnings,
        verifiedVisitsCount: verifiedVisits.length,
        completedVisitsCount,
        pendingVerificationCount: pendingPaidVisits.length,
        pendingAmount,
        averagePayout: verifiedVisits.length > 0 ? Math.round(totalEarnings / verifiedVisits.length) : 0,
        ledger: verifiedVisits.map((b) => ({
          bookingId: String(b._id),
          bookingCode: b.bookingCode,
          serviceName: b.serviceName,
          patientName: b.patientName,
          patientCode: b.patientCode || "",
          amount: Number(b.nurseEarningAmount || b.providerPayoutAmount || b.basePrice || FIXED_DOCTOR_HOME_VISIT_FEE),
          bookedTime: b.preferredTime || "",
          bookedDay: b.bookedDay || "",
          verifiedMethod: b.verifiedMethod || "code",
          creditedAt: b.earningsCreditedAt || b.treatmentStartedAt || b.updatedAt,
          status: b.status,
        })),
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to fetch doctor home-visit feed." });
  }
});

async function executeDoctorDecision(bookingId, doc, action) {
  if (doc.homeVisit !== true) {
    const err = new Error("Only doctors opted into Home Visits can respond to home visit bookings.");
    err.status = 403;
    throw err;
  }
  const now = new Date();
  if (action === "confirm" && !isClinicianOnDuty(doc, now)) {
    const err = new Error("You are currently Off Duty or outside your working hours. Turn Duty ON to confirm requests.");
    err.status = 403;
    throw err;
  }
  await expireTimedOutSearches();
  const docName = doc.name
    ? (String(doc.name).toLowerCase().startsWith("dr") ? doc.name : `Dr. ${doc.name}`)
    : "CareWell Doctor";

  if (action === "reject") {
    const existing = await ServiceBooking.findOne({ _id: bookingId, bookingType: "doctor", status: "searching_doctor" });
    if (!existing) {
      const err = new Error("This home visit request was already handled or cancelled.");
      err.status = 409;
      throw err;
    }

    // For broadcast doctor requests (no single preferredDoctorId), only hide it for this doctor
    // so all OTHER on-duty doctors keep seeing it and can still accept!
    if (!existing.preferredDoctorId) {
      const updatedBroadcast = await ServiceBooking.findOneAndUpdate(
        { _id: bookingId, status: "searching_doctor" },
        { $addToSet: { rejectedDoctorIds: doc.doctorId } },
        { new: true }
      );
      broadcastBookingEvent(
        "booking_update",
        { bookingId: String(existing._id), declinedByDoctorId: doc.doctorId },
        (c) => c.role === "doctor" && c.doctorId === doc.doctorId
      );
      return updatedBroadcast || existing;
    }

    const rejected = await ServiceBooking.findOneAndUpdate(
      {
        _id: bookingId,
        bookingType: "doctor",
        status: "searching_doctor",
        preferredDoctorId: doc.doctorId,
      },
      {
        $set: {
          status: "doctor_rejected",
          doctorId: doc.doctorId,
          doctorDbId: String(doc._id),
          doctorName: docName,
          doctorSpecialty: doc.specialty || "General Physician",
          doctorClinicName: doc.clinicName || "CareWell Partner Clinic",
          rejectedAt: new Date(),
          rejectionMessage: DOCTOR_REJECTED_USER_MSG,
          doctorActionToken: "",
        },
      },
      { new: true }
    );
    if (!rejected) {
      const err = new Error("This home visit request was already handled or cancelled.");
      err.status = 409;
      throw err;
    }
    broadcastBookingEvent(
      "booking_rejected",
      {
        bookingId: String(rejected._id),
        doctorId: doc.doctorId,
        message: DOCTOR_REJECTED_USER_MSG,
        booking: formatNurseBooking(rejected),
      },
      (c) =>
        (c.role === "patient" && c.patientUserId === rejected.patientUserId) ||
        (c.role === "doctor" && c.doctorId === doc.doctorId)
    );
    return rejected;
  }

  const accepted = await ServiceBooking.findOneAndUpdate(
    {
      _id: bookingId,
      bookingType: "doctor",
      status: "searching_doctor",
      $and: [
        { $or: [{ preferredDoctorId: "" }, { preferredDoctorId: { $exists: false } }, { preferredDoctorId: doc.doctorId }] },
        { $or: [{ searchExpiresAt: null }, { searchExpiresAt: { $exists: false } }, { searchExpiresAt: { $gt: now } }] },
      ],
    },
    {
      $set: {
        status: "doctor_accepted",
        doctorId: doc.doctorId,
        doctorDbId: String(doc._id),
        doctorName: docName,
        doctorEmail: doc.email || "",
        doctorPhone: doc.phone || "",
        doctorSpecialty: doc.specialty || "General Physician",
        doctorExperience: doc.experience || "1",
        doctorPhoto: doc.doctorPhoto || doc.photo || "head_doctor_avatar_2x.png",
        doctorClinicName: doc.clinicName || "CareWell Partner Clinic",
        acceptedAt: new Date(),
        doctorActionToken: "",
      },
    },
    { new: true }
  );

  if (!accepted) {
    const err = new Error("This home visit request was already accepted, rejected, or cancelled.");
    err.status = 409;
    throw err;
  }

  // Notify ALL doctors (so incoming card disappears immediately from every other doctor's screen!) and the target Patient
  broadcastBookingEvent(
    "booking_accepted",
    {
      bookingId: String(accepted._id),
      acceptedByDoctorId: doc.doctorId,
      booking: formatNurseBooking(accepted),
    },
    (c) =>
      (c.role === "patient" && c.patientUserId === accepted.patientUserId) ||
      c.role === "doctor"
  );
  return accepted;
}

// ── DOCTOR: CONFIRM HOME VISIT REQUEST ───────────────────────────────────────
bookingsRouter.post("/:id/doctor-accept", requireDoctorAuth, async (req, res) => {
  try {
    const accepted = await executeDoctorDecision(req.params.id, req.doctor, "confirm");
    return res.json({
      ok: true,
      message: `Home Visit ${accepted.bookingCode} confirmed! Waiting for patient ₹${accepted.price} Razorpay confirmation.`,
      booking: formatNurseBooking(accepted),
    });
  } catch (err) {
    return res.status(err.status || 500).json({ ok: false, message: err.message || "Unable to accept doctor home visit." });
  }
});

// ── DOCTOR: REJECT HOME VISIT REQUEST ────────────────────────────────────────
bookingsRouter.post("/:id/doctor-reject", requireDoctorAuth, async (req, res) => {
  try {
    const rejected = await executeDoctorDecision(req.params.id, req.doctor, "reject");
    return res.json({
      ok: true,
      message: `Home Visit ${rejected.bookingCode} rejected. Patient notified.`,
      booking: formatNurseBooking(rejected),
    });
  } catch (err) {
    return res.status(err.status || 500).json({ ok: false, message: err.message || "Unable to reject doctor home visit." });
  }
});

// ── DOCTOR: ONE-CLICK EMAIL CONFIRM OR REJECT ACTION ─────────────────────────
bookingsRouter.get("/:id/doctor-email-action", async (req, res) => {
  const renderHtml = (title, msg, accent) => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:Inter,Arial,sans-serif;background:#f2f8ff;margin:0;padding:32px;display:flex;align-items:center;justify-content:center;min-height:90vh;"><div style="max-width:480px;width:100%;background:#fff;border:1px solid #dbeafe;border-radius:20px;padding:28px;box-shadow:0 16px 38px rgba(7,82,154,0.12);text-align:center;"><div style="width:52px;height:52px;border-radius:50%;background:${accent};color:#fff;font-size:24px;line-height:52px;margin:0 auto 14px;font-weight:800;">CW</div><h2 style="margin:0 0 8px;color:#0f172a;">${title}</h2><p style="margin:0 0 20px;color:#475569;line-height:1.5;">${msg}</p><a href="/head-doctor-dashboard.html" style="display:inline-block;background:#07529A;color:#fff;text-decoration:none;font-weight:700;padding:11px 22px;border-radius:10px;">Open CareWell Doctor Dashboard</a></div></body></html>`;
  try {
    const action = String(req.query?.action || "").toLowerCase();
    const token = String(req.query?.token || "").trim();
    if (!["confirm", "reject"].includes(action) || !token) {
      return res.status(400).send(renderHtml("Invalid Link", "This email action link is missing parameters or invalid.", "#dc2626"));
    }

    const booking = await ServiceBooking.findById(req.params.id);
    if (!booking || !booking.doctorActionToken || booking.doctorActionToken !== token) {
      return res.status(400).send(renderHtml("Link Expired or Already Used", "You have already responded to this request, or the token is no longer active.", "#d97706"));
    }

    const targetDoctorId = String(req.query?.doctorId || booking.preferredDoctorId || "").trim().toUpperCase();
    const doc = targetDoctorId ? await Doctor.findOne({ doctorId: targetDoctorId }) : null;
    if (!doc) {
      return res.status(404).send(renderHtml("Doctor Not Found", "Target doctor record could not be located.", "#dc2626"));
    }

    const result = await executeDoctorDecision(String(booking._id), doc, action);
    if (action === "confirm") {
      return res.send(
        renderHtml(
          "Home Visit Confirmed",
          `You confirmed Patient <strong>${result.patientName}</strong> (${result.patientCode || result.bookingCode}). The patient has been notified to complete the ₹${FIXED_DOCTOR_HOME_VISIT_FEE} payment.`,
          "#059669"
        )
      );
    }
    return res.send(
      renderHtml(
        "Home Visit Request Rejected",
        `You declined the request from Patient <strong>${result.patientName}</strong> (${result.patientCode || result.bookingCode}). The patient has been informed.`,
        "#dc2626"
      )
    );
  } catch (err) {
    return res.status(err.status || 500).send(renderHtml("Action Unable to Complete", err.message || "Request already handled.", "#d97706"));
  }
});

// ── DOCTOR: VERIFY QR OR CODE TO START TREATMENT & CREDIT ₹300 EARNINGS ──────
bookingsRouter.post("/:id/doctor-verify-start", requireDoctorAuth, async (req, res) => {
  try {
    const parsed = parseStartVerificationInput(req, req.params.id);
    if (parsed.error) {
      return res.status(400).json({ ok: false, code: "INVALID_VERIFICATION_INPUT", message: parsed.error });
    }
    const { parsedCode, method } = parsed;

    const booking = await ServiceBooking.findOne({
      _id: req.params.id,
      bookingType: "doctor",
      doctorId: req.doctor.doctorId,
    });
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Assigned doctor visit not found." });
    }
    if (booking.paymentStatus !== "Prepaid") {
      return res.status(400).json({ ok: false, message: "Patient payment is not Prepaid yet." });
    }
    if (booking.status !== "paid_awaiting_arrival" || booking.earningsCredited === true) {
      return res.status(409).json({
        ok: false,
        code: "ALREADY_VERIFIED_OR_INVALID_STATE",
        message: "This visit has already been verified or is not awaiting arrival verification.",
      });
    }

    const expected = String(booking.verificationCode || "").trim().toUpperCase();
    if (!expected || !verifyCodeMatch(parsedCode, expected)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_VERIFICATION_CODE",
        message: "Verification code or QR does not match. Please re-check with the patient.",
      });
    }

    const earnAmt = Number(
      booking.providerPayoutAmount > 0
        ? booking.providerPayoutAmount
        : booking.basePrice > 0
          ? booking.basePrice
          : DEFAULT_DOCTOR_BASE_FEE
    );
    const now = new Date();
    const updated = await ServiceBooking.findOneAndUpdate(
      {
        _id: booking._id,
        bookingType: "doctor",
        doctorId: req.doctor.doctorId,
        status: "paid_awaiting_arrival",
        paymentStatus: "Prepaid",
        earningsCredited: { $ne: true },
        verificationCode: expected,
      },
      {
        $set: {
          status: "treatment_started",
          verifiedMethod: method,
          treatmentStartedAt: now,
          earningsCredited: true,
          nurseEarningAmount: earnAmt,
          earningsCreditedAt: now,
        },
      },
      { new: true }
    );
    if (!updated) {
      return res.status(409).json({ ok: false, message: "Visit already verified or code mismatch." });
    }

    await Doctor.updateOne(
      { doctorId: req.doctor.doctorId },
      { $inc: { totalEarnings: earnAmt, completedVisitsCount: 1 } }
    );

    broadcastBookingEvent(
      "treatment_started",
      { bookingId: String(updated._id), creditedAmount: earnAmt, booking: formatNurseBooking(updated) },
      (c) =>
        (c.role === "patient" && c.patientUserId === updated.patientUserId) ||
        (c.role === "doctor" && c.doctorId === updated.doctorId)
    );

    return res.json({
      ok: true,
      message: `Verified! Consultation started & ₹${earnAmt} marked to your CareWell Earnings.`,
      creditedAmount: earnAmt,
      booking: formatNurseBooking(updated),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to verify doctor consultation start." });
  }
});

// ── DOCTOR: REQUEST 3-CHAR COMPLETION CODE ───────────────────────────────────
bookingsRouter.post("/:id/doctor-request-complete", requireDoctorAuth, async (req, res) => {
  try {
    const booking = await ServiceBooking.findOne({
      _id: req.params.id,
      bookingType: "doctor",
      doctorId: req.doctor.doctorId,
      paymentStatus: "Prepaid",
      earningsCredited: true,
      verifiedMethod: { $in: ["qr", "code"] },
      status: { $in: ["treatment_started", "awaiting_completion_code"] },
    });
    if (!booking) {
      return res.status(400).json({
        ok: false,
        message: "Only prepaid consultations verified via Patient QR/Code at arrival can request completion.",
      });
    }

    if (booking.status !== "awaiting_completion_code" || !/^[A-Z0-9]{3}$/.test(String(booking.completionCode || ""))) {
      booking.status = "awaiting_completion_code";
      booking.completionCode = generateThreeCharCode();
      booking.completionRequestedAt = new Date();
      await booking.save();
    }

    const patientPayload = formatPatientBooking(booking);
    const staffPayload = formatNurseBooking(booking);

    broadcastBookingEvent(
      "completion_code_requested",
      { bookingId: String(booking._id), booking: patientPayload },
      (c) => c.role === "patient" && c.patientUserId === String(booking.patientUserId)
    );
    broadcastBookingEvent(
      "booking_update",
      { bookingId: String(booking._id), booking: staffPayload },
      (c) => c.role === "doctor" && c.doctorId === booking.doctorId
    );

    return res.json({
      ok: true,
      message: "3-character completion code sent to patient. Enter the code from patient to finish.",
      booking: staffPayload,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to request visit completion." });
  }
});

// ── DOCTOR: COMPLETE HOME VISIT (REQUIRES 3-CHAR PATIENT CODE) ───────────────
bookingsRouter.post("/:id/doctor-complete", requireDoctorAuth, async (req, res) => {
  try {
    const submittedCode = String(req.body?.completionCode || "").trim().toUpperCase();
    if (!submittedCode || !/^[A-Z0-9]{3}$/.test(submittedCode)) {
      return res.status(400).json({ ok: false, code: "INVALID_END_CODE_FORMAT", message: "Enter the exact 3-character alphanumeric completion code from the patient." });
    }

    const booking = await ServiceBooking.findOne({
      _id: req.params.id,
      bookingType: "doctor",
      doctorId: req.doctor.doctorId,
      paymentStatus: "Prepaid",
      earningsCredited: true,
      verifiedMethod: { $in: ["qr", "code"] },
      status: "awaiting_completion_code",
    });
    if (!booking) {
      return res.status(400).json({ ok: false, message: "Please verify arrival code and click Complete Visit first to generate the patient End? code." });
    }

    const expected = String(booking.completionCode || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{3}$/.test(expected) || !verifyCodeMatch(submittedCode, expected)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_END_CODE",
        message: "Invalid 3-character completion code. Ask the patient for the End? code.",
      });
    }

    const completed = await ServiceBooking.findOneAndUpdate(
      {
        _id: booking._id,
        bookingType: "doctor",
        doctorId: req.doctor.doctorId,
        paymentStatus: "Prepaid",
        earningsCredited: true,
        verifiedMethod: { $in: ["qr", "code"] },
        status: "awaiting_completion_code",
        completionCode: expected,
      },
      {
        $set: {
          status: "completed",
          completedAt: new Date(),
          completionCode: null,
        },
      },
      { new: true }
    );
    if (!completed) {
      return res.status(409).json({ ok: false, message: "Visit completion code mismatch or already completed." });
    }

    broadcastBookingEvent(
      "treatment_completed",
      { bookingId: String(completed._id), booking: formatNurseBooking(completed) },
      (c) =>
        (c.role === "patient" && c.patientUserId === String(completed.patientUserId)) ||
        (c.role === "doctor" && c.doctorId === completed.doctorId)
    );

    return res.json({
      ok: true,
      message: `Home Visit ${completed.bookingCode} verified & marked Completed!`,
      booking: formatNurseBooking(completed),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to complete home visit." });
  }
});

module.exports = {
  bookingsRouter,
  broadcastBookingEvent,
  formatPatientBooking,
  requireNurseAuth,
  requireDoctorAuth,
};
