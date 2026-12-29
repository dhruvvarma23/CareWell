const express = require("express");
const { Coupon } = require("../models/Coupon");
const { User } = require("../models/User");
const { ServiceBooking } = require("../models/ServiceBooking");
const { requireAuth } = require("../middleware/requireAuth");
const { sendMail, OFFICIAL_SENDER_EMAIL } = require("../services/mailService");
const { broadcastEvent } = require("../utils/sseHub");
const {
  ELIGIBILITY_LABELS,
  purgeExpiredCoupons,
  getPatientPurchaseStats,
  validateCouponForBooking,
} = require("../utils/couponHelper");

const couponsRouter = express.Router();

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
}

function escapeMailHtml(v) {
  return String(v || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function buildCouponEmailHtml(coupon, patientName) {
  const safeName = escapeMailHtml(patientName || "Valued Patient");
  const safeCode = escapeMailHtml(coupon.code);
  const safeTitle = escapeMailHtml(coupon.name || "Special CareWell Offer");
  const offLabel =
    coupon.discountType === "percent"
      ? `${Number(coupon.discountAmount || 0)}% OFF`
      : `₹${Number(coupon.discountAmount || 0).toLocaleString("en-IN")} OFF`;
  const eligLabel = escapeMailHtml(coupon.eligibilityLabel || "All Users");
  const validText = coupon.isUnlimited || !coupon.expiresAt
    ? "No Time Limit"
    : `Valid until ${new Date(coupon.expiresAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}`;
  const appUrl = String(process.env.PUBLIC_BASE_URL || "http://localhost:3000").replace(/\/$/, "");

  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f0f6fc;font-family:Inter,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:600px;margin:0 auto;padding:28px 16px;">
      <div style="background:#ffffff;border-radius:22px;overflow:hidden;border:1px solid #dbeafe;box-shadow:0 16px 40px rgba(7,82,154,0.10);">
        <div style="background:linear-gradient(135deg,#061c3d 0%,#0b4f8c 60%,#1896f2 100%);padding:26px 28px;color:#ffffff;">
          <div style="font-size:12px;font-weight:800;letter-spacing:0.14em;text-transform:uppercase;color:#bae6fd;">CareWell Healthcare &bull; Exclusive Offer</div>
          <h1 style="margin:10px 0 6px;font-size:26px;line-height:1.2;font-weight:800;color:#ffffff;">New Coupon Unlocked for You!</h1>
          <p style="margin:0;font-size:14px;color:#dbeafe;">Hi <strong>${safeName}</strong>, save on your next CareWell home nursing or doctor visit.</p>
        </div>

        <div style="padding:26px 28px;">
          <div style="background:linear-gradient(135deg,#f0f9ff 0%,#e0f2fe 100%);border:2px dashed #0284c7;border-radius:18px;padding:22px;text-align:center;">
            <div style="display:inline-block;background:#0b4f8c;color:#ffffff;font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;padding:4px 12px;border-radius:999px;margin-bottom:10px;">${eligLabel}</div>
            <div style="font-size:38px;font-weight:900;color:#061c3d;line-height:1.05;letter-spacing:-0.02em;">${offLabel}</div>
            <div style="font-size:15px;font-weight:700;color:#0b4f8c;margin-top:6px;">${safeTitle}</div>
            <div style="margin:16px auto 8px;display:inline-block;background:#ffffff;border:1.5px solid #0284c7;border-radius:12px;padding:10px 24px;">
              <div style="font-size:10px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:#64748b;">Use Code at Billing</div>
              <div style="font-family:'Courier New',monospace;font-size:24px;font-weight:900;letter-spacing:0.14em;color:#0b4f8c;margin-top:2px;">${safeCode}</div>
            </div>
            <div style="font-size:12px;color:#475569;margin-top:8px;font-weight:600;">${escapeMailHtml(validText)}</div>
          </div>

          <p style="margin:20px 0 0;font-size:13.5px;color:#475569;line-height:1.6;">
            Apply <strong>${safeCode}</strong> directly on the CareWell Billing screen when confirming your Doctor Home Visit or Home Nursing service.
          </p>

          <div style="text-align:center;margin-top:22px;">
            <a href="${appUrl}/dashboard.html" style="display:inline-block;background:linear-gradient(135deg,#0b4f8c,#1896f2);color:#ffffff;text-decoration:none;font-weight:800;font-size:14.5px;padding:13px 28px;border-radius:12px;">Open CareWell &amp; Book Now &rarr;</a>
          </div>
        </div>

        <div style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 28px;font-size:12px;color:#64748b;text-align:center;">
          Sent from <strong>${OFFICIAL_SENDER_EMAIL}</strong> &middot; CareWell Official Offers &amp; Updates
        </div>
      </div>
    </div>
  </body>
</html>`;
}

async function getAllPatientRecipients() {
  const users = await User.find(
    {},
    "email authentication.email contactInformation.email personalInformation.fullName fullName authentication.fullName"
  ).lean();

  const seen = new Set();
  const recipients = [];
  for (const u of users) {
    const candidates = [u?.contactInformation?.email, u?.email, u?.authentication?.email];
    const email = candidates
      .map((e) => String(e || "").trim().toLowerCase())
      .find((e) => isValidEmail(e));
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const name = String(
      u?.personalInformation?.fullName || u?.fullName || u?.authentication?.fullName || "Valued Patient"
    ).trim();
    recipients.push({ email, name });
  }
  return recipients;
}

async function broadcastNewCouponEmails(coupon, recipients) {
  if (!Array.isArray(recipients) || !recipients.length) return;
  const offLabel =
    coupon.discountType === "percent"
      ? `${Number(coupon.discountAmount || 0)}% OFF`
      : `₹${Number(coupon.discountAmount || 0).toLocaleString("en-IN")} OFF`;
  const subject = `CareWell Special Offer: ${offLabel} — Use Code ${coupon.code}!`;

  let sent = 0;
  let failed = 0;
  const BATCH_SIZE = 5;
  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const batch = recipients.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((r) =>
        sendMail({
          to: r.email,
          subject,
          title: `CareWell Offer: ${coupon.code}`,
          heading: `New Coupon: ${offLabel}`,
          html: buildCouponEmailHtml(coupon, r.name),
          text: `Hi ${r.name}, new CareWell coupon ${coupon.code} (${offLabel}) — ${coupon.name}. Valid for: ${coupon.eligibilityLabel || "All Users"}. Apply at billing!`,
          redactLogs: false,
        })
      )
    );
    for (const res of results) {
      if (res.status === "fulfilled" && res.value?.ok) sent += 1;
      else failed += 1;
    }
  }
  console.log(`[COUPON EMAIL BLAST] ${coupon.code} -> Sent: ${sent}, Failed: ${failed} (Total: ${recipients.length})`);
}

// GET all active (non-expired or unlimited) coupons sorted newest first
couponsRouter.get("/", async (req, res) => {
  try {
    await purgeExpiredCoupons();
    const now = new Date();
    const activeOnly = String(req.query?.activeOnly || "").toLowerCase() === "true";
    const filter = {
      $or: [
        { expiresAt: null },
        { expiresAt: { $exists: false } },
        { expiresAt: { $gt: now } },
      ],
    };
    if (activeOnly) filter.isActive = true;
    const coupons = await Coupon.find(filter).sort({ createdAt: -1 });
    return res.json({ success: true, coupons });
  } catch (error) {
    console.error("Failed to fetch coupons:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch coupons." });
  }
});

// GET current patient's verified purchase count & redeemed coupon codes for accurate UI locking
couponsRouter.get("/my-status", requireAuth, async (req, res) => {
  try {
    const stats = await getPatientPurchaseStats(req.user._id);
    return res.json({ ok: true, ...stats });
  } catch (error) {
    console.error("Failed to fetch coupon eligibility status:", error);
    return res.status(500).json({ ok: false, message: "Unable to check coupon eligibility." });
  }
});

// POST validate a coupon against a patient's booking (eligibility + discount calculation)
couponsRouter.post("/validate", requireAuth, async (req, res) => {
  try {
    const code = String(req.body?.code || "").trim().toUpperCase();
    const bookingId = String(req.body?.bookingId || "").trim();
    if (!code) {
      return res.status(400).json({ ok: false, message: "Please enter a coupon code." });
    }

    let bookingPrice = Number(req.body?.amount || 0);
    if (bookingId) {
      const booking = await ServiceBooking.findOne({
        _id: bookingId,
        patientUserId: String(req.user._id),
      }).lean();
      if (!booking) {
        return res.status(404).json({ ok: false, message: "Booking not found." });
      }
      bookingPrice = Number(booking.price || 0);
    }

    const result = await validateCouponForBooking({
      code,
      userId: req.user._id,
      bookingPrice,
    });
    if (!result.ok) {
      return res.status(400).json(result);
    }
    return res.json({
      ...result,
      message: `Coupon ${result.coupon.code} applied! You save ₹${result.discountApplied}.`,
    });
  } catch (error) {
    console.error("Failed to validate coupon:", error);
    return res.status(500).json({ ok: false, message: "Unable to validate coupon right now." });
  }
});

// POST create a new coupon
couponsRouter.post("/", async (req, res) => {
  try {
    await purgeExpiredCoupons();

    const {
      code,
      name,
      discountType,
      discountAmount,
      durationHours,
      durationDays,
      durationLabel,
      isUnlimited,
      userEligibility,
      eligibilityLabel,
      colorTheme,
    } = req.body;

    const cleanCode = typeof code === "string" ? code.trim().toUpperCase() : "";
    const cleanName = typeof name === "string" ? name.trim() : "";
    const discType = discountType === "percent" ? "percent" : "flat";
    const amount = Number(discountAmount);
    const unlimited = Boolean(isUnlimited) || Number(durationHours) === 0;
    const eligKey = ELIGIBILITY_LABELS[userEligibility] ? userEligibility : "any";
    const eligText = eligibilityLabel ? String(eligibilityLabel).trim() : ELIGIBILITY_LABELS[eligKey];

    // Support durationHours (primary) and fallback durationDays when not unlimited
    let hours = Number(durationHours);
    if (!unlimited && (isNaN(hours) || hours <= 0) && durationDays !== undefined) {
      hours = Number(durationDays) * 24;
    }

    if (!cleanCode || cleanCode.length < 3) {
      return res.status(400).json({ success: false, message: "Coupon code must be at least 3 characters." });
    }
    if (!cleanName) {
      return res.status(400).json({ success: false, message: "Coupon name is required." });
    }
    if (discType === "percent" && (isNaN(amount) || amount < 1 || amount > 100)) {
      return res.status(400).json({ success: false, message: "Percentage discount must be between 1% and 100%." });
    }
    if (discType === "flat" && (isNaN(amount) || amount < 1 || amount > 50000)) {
      return res.status(400).json({ success: false, message: "Discount amount must be between ₹1 and ₹50,000." });
    }
    if (!unlimited && (isNaN(hours) || hours < 0.01 || hours > 8760)) {
      return res.status(400).json({ success: false, message: "Duration must be between 1 minute and 8760 hours." });
    }

    const existing = await Coupon.findOne({ code: cleanCode });
    if (existing) {
      return res.status(409).json({ success: false, message: `Coupon code "${cleanCode}" already exists.` });
    }

    const totalCount = await Coupon.countDocuments();
    const themeIndex = typeof colorTheme === "number" ? colorTheme : totalCount % 6;
    const expiresAt = unlimited ? null : new Date(Date.now() + hours * 60 * 60 * 1000);
    const computedLabel = unlimited
      ? "No Time Limit"
      : durationLabel
        ? String(durationLabel).trim()
        : hours < 1
          ? `${Math.round(hours * 60)} Min`
          : `${hours} Hr`;

    const coupon = new Coupon({
      code: cleanCode,
      name: cleanName,
      discountType: discType,
      discountAmount: amount,
      durationHours: unlimited ? 0 : hours,
      durationDays: unlimited ? 0 : Math.max(1, Math.ceil(hours / 24)),
      durationLabel: computedLabel,
      isUnlimited: unlimited,
      userEligibility: eligKey,
      eligibilityLabel: eligText,
      colorTheme: themeIndex,
      isActive: true,
      expiresAt,
    });

    await coupon.save();
    broadcastEvent("coupons_updated", { action: "created", couponCode: coupon.code });

    // Dispatch promotional coupon email to ALL registered patients asynchronously
    let emailRecipientCount = 0;
    try {
      const recipients = await getAllPatientRecipients();
      emailRecipientCount = recipients.length;
      if (emailRecipientCount > 0) {
        setImmediate(() => {
          broadcastNewCouponEmails(coupon.toObject ? coupon.toObject() : coupon, recipients).catch((err) => {
            console.warn("[COUPON EMAIL BLAST WARN]", err.message);
          });
        });
      }
    } catch (recErr) {
      console.warn("[COUPON RECIPIENTS LOOKUP WARN]", recErr.message);
    }

    return res.status(201).json({
      success: true,
      coupon,
      emailBroadcast: { queued: emailRecipientCount },
      message:
        emailRecipientCount > 0
          ? `Coupon created & email sent to ${emailRecipientCount} patient${emailRecipientCount === 1 ? "" : "s"}!`
          : "Coupon created successfully!",
    });
  } catch (error) {
    console.error("Failed to create coupon:", error);
    return res.status(500).json({ success: false, message: "Failed to create coupon." });
  }
});

// PATCH toggle or update coupon
couponsRouter.patch("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const updates = {};
    if (req.body.isActive !== undefined) updates.isActive = Boolean(req.body.isActive);
    if (req.body.name !== undefined) updates.name = String(req.body.name).trim();

    const updated = await Coupon.findByIdAndUpdate(id, updates, { new: true });
    if (!updated) {
      return res.status(404).json({ success: false, message: "Coupon not found." });
    }
    broadcastEvent("coupons_updated", { action: "updated", couponCode: updated.code });
    return res.json({ success: true, coupon: updated, message: "Coupon updated." });
  } catch (error) {
    console.error("Failed to update coupon:", error);
    return res.status(500).json({ success: false, message: "Failed to update coupon." });
  }
});

// DELETE coupon
couponsRouter.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Coupon.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Coupon not found." });
    }
    broadcastEvent("coupons_updated", { action: "deleted", couponCode: deleted.code });
    return res.json({ success: true, message: "Coupon deleted successfully!" });
  } catch (error) {
    console.error("Failed to delete coupon:", error);
    return res.status(500).json({ success: false, message: "Failed to delete coupon." });
  }
});

module.exports = { couponsRouter };
