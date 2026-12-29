const { Coupon } = require("../models/Coupon");
const { ServiceBooking } = require("../models/ServiceBooking");
const { User } = require("../models/User");
const { roundMoney } = require("./commission");

const ELIGIBILITY_LABELS = {
  any: "All Users",
  first: "For First Time",
  second: "For Second Time",
  third: "For Third Time",
};

function normalizeEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  return clean && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : "";
}

function normalizePhoneLast10(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

async function purgeExpiredCoupons() {
  const now = new Date();
  await Coupon.deleteMany({ expiresAt: { $ne: null, $lte: now } });
}

function getEligibilityError(eligibility, paidCount) {
  if (eligibility === "first" && paidCount !== 0) {
    return "This coupon is strictly for first-time CareWell users only. Your account has already completed a purchase.";
  }
  if (eligibility === "second" && paidCount !== 1) {
    return "This coupon is valid only for your 2nd purchase on CareWell.";
  }
  if (eligibility === "third" && paidCount !== 2) {
    return "This coupon is valid only for your 3rd purchase on CareWell.";
  }
  return "";
}

/**
 * Gathers all account identifiers (userId, normalized email, last-10 phone digits)
 * so coupon usage and first-time eligibility are enforced strictly per real user/account.
 */
async function buildPatientCouponMatchQuery(userId) {
  const cleanId = String(userId || "").trim();
  if (!cleanId) return null;

  const orClauses = [{ patientUserId: cleanId }];
  let emails = new Set();
  let phoneTail = "";

  try {
    const user = await User.findById(
      cleanId,
      "email contactInformation.email authentication.email phoneNumber contactInformation.phoneNumber contactInformation.primaryPhone authentication.phoneNumber"
    ).lean();

    if (user) {
      [user.email, user.contactInformation?.email, user.authentication?.email].forEach((e) => {
        const ne = normalizeEmail(e);
        if (ne) emails.add(ne);
      });
      const phoneCandidates = [
        user.contactInformation?.phoneNumber,
        user.contactInformation?.primaryPhone,
        user.phoneNumber,
        user.authentication?.phoneNumber,
      ];
      for (const ph of phoneCandidates) {
        const tail = normalizePhoneLast10(ph);
        if (tail) {
          phoneTail = tail;
          break;
        }
      }
    }
  } catch {
    // Fallback to patientUserId match only if lookup fails
  }

  for (const em of emails) {
    orClauses.push({ patientEmail: new RegExp(`^${em.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
  }
  if (phoneTail) {
    orClauses.push({ patientPhone: new RegExp(`${phoneTail}$`) });
  }

  return { $or: orClauses };
}

/**
 * Computes exact real-world coupon usage metrics for this patient account.
 * Counts any Prepaid/completed booking (including already-completed purchases).
 */
async function getPatientPurchaseStats(userId, targetCode = "") {
  const matchQuery = await buildPatientCouponMatchQuery(userId);
  if (!matchQuery) {
    return { paidBookingsCount: 0, alreadyUsedThisCode: false, alreadyUsedFirstTimeCoupon: false, usedCouponCodes: [] };
  }

  const paidFilter = {
    ...matchQuery,
    $and: [
      {
        $or: [
          { paymentStatus: "Prepaid" },
          { status: { $in: ["paid_awaiting_arrival", "treatment_started", "awaiting_completion_code", "completed"] } },
        ],
      },
    ],
  };

  const paidBookings = await ServiceBooking.find(paidFilter, "couponCode paymentStatus status").lean();
  const usedCouponCodesSet = new Set();
  for (const b of paidBookings) {
    const cc = String(b.couponCode || "").trim().toUpperCase();
    if (cc) usedCouponCodesSet.add(cc);
  }

  const cleanTarget = String(targetCode || "").trim().toUpperCase();
  const usedCouponCodes = Array.from(usedCouponCodesSet);
  let alreadyUsedFirstTimeCoupon = false;

  if (usedCouponCodes.length > 0) {
    const redeemedFirst = await Coupon.exists({
      code: { $in: usedCouponCodes },
      userEligibility: "first",
    });
    alreadyUsedFirstTimeCoupon = Boolean(redeemedFirst);
  }

  return {
    paidBookingsCount: paidBookings.length,
    alreadyUsedThisCode: Boolean(cleanTarget && usedCouponCodesSet.has(cleanTarget)),
    alreadyUsedFirstTimeCoupon,
    usedCouponCodes,
  };
}

/**
 * Evaluates a coupon strictly for a given userId & bookingPrice.
 * Enforces:
 * - Exists, not expired, isActive !== false
 * - One redemption per account per coupon code
 * - First-time coupon: paidBookingsCount === 0 AND never redeemed any first-time coupon before
 * - Second-time / Third-time coupons: exact purchase count match
 * - Optionally excludes the current bookingId when checking (never skips past purchases)
 */
async function validateCouponForBooking({ code, userId, bookingPrice }) {
  const cleanCode = String(code || "").trim().toUpperCase();
  const originalAmount = roundMoney(Math.max(0, Number(bookingPrice || 0)));

  if (!cleanCode) {
    return {
      ok: true,
      applied: false,
      coupon: null,
      originalAmount,
      discountApplied: 0,
      payableAmount: originalAmount,
      paidBookingsCount: 0,
    };
  }

  if (!userId) {
    return {
      ok: false,
      code: "AUTH_REQUIRED",
      message: "Please sign in to apply a coupon code.",
    };
  }

  await purgeExpiredCoupons();
  const now = new Date();
  const coupon = await Coupon.findOne({
    code: cleanCode,
    $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }],
  }).lean();

  if (!coupon) {
    return {
      ok: false,
      code: "COUPON_NOT_FOUND",
      message: `Coupon "${cleanCode}" is invalid or has expired.`,
    };
  }

  if (coupon.isActive === false) {
    return {
      ok: false,
      code: "COUPON_INACTIVE",
      message: `Coupon "${cleanCode}" is currently paused by CareWell.`,
    };
  }

  const stats = await getPatientPurchaseStats(userId, cleanCode);
  const eligKey = ELIGIBILITY_LABELS[coupon.userEligibility] ? coupon.userEligibility : "any";

  // 1) Never allow reusing the same coupon code twice on the same account/email/phone
  if (stats.alreadyUsedThisCode) {
    return {
      ok: false,
      code: "COUPON_ALREADY_USED",
      message: `You have already redeemed coupon "${cleanCode}" on this CareWell account.`,
      paidBookingsCount: stats.paidBookingsCount,
    };
  }

  // 2) Strict first-time / second-time / third-time purchase count check
  if (eligKey === "first" && (stats.paidBookingsCount > 0 || stats.alreadyUsedFirstTimeCoupon)) {
    return {
      ok: false,
      code: "COUPON_NOT_ELIGIBLE",
      message: "This coupon is strictly for first-time CareWell users only. Your account has already completed a purchase.",
      paidBookingsCount: stats.paidBookingsCount,
    };
  }

  const eligErr = getEligibilityError(eligKey, stats.paidBookingsCount);
  if (eligErr) {
    return {
      ok: false,
      code: "COUPON_NOT_ELIGIBLE",
      message: eligErr,
      paidBookingsCount: stats.paidBookingsCount,
    };
  }

  let rawDiscount = 0;
  if (coupon.discountType === "percent") {
    rawDiscount = roundMoney((originalAmount * Number(coupon.discountAmount || 0)) / 100);
  } else {
    rawDiscount = roundMoney(Number(coupon.discountAmount || 0));
  }

  // Keep payable >= ₹1 so Razorpay Checkout always accepts the order
  const maxAllowedDiscount = originalAmount > 1 ? roundMoney(originalAmount - 1) : 0;
  const discountApplied = Math.min(Math.max(0, rawDiscount), maxAllowedDiscount);
  const payableAmount = roundMoney(Math.max(0, originalAmount - discountApplied));

  return {
    ok: true,
    applied: discountApplied > 0,
    coupon: {
      _id: String(coupon._id),
      code: coupon.code,
      name: coupon.name,
      discountType: coupon.discountType,
      discountAmount: Number(coupon.discountAmount || 0),
      userEligibility: eligKey,
      eligibilityLabel: coupon.eligibilityLabel || ELIGIBILITY_LABELS[eligKey],
      durationLabel: coupon.durationLabel || (coupon.isUnlimited ? "No Time Limit" : ""),
      expiresAt: coupon.expiresAt || null,
    },
    originalAmount,
    discountApplied,
    payableAmount,
    paidBookingsCount: stats.paidBookingsCount,
  };
}

module.exports = {
  ELIGIBILITY_LABELS,
  purgeExpiredCoupons,
  getPatientPurchaseStats,
  validateCouponForBooking,
};
