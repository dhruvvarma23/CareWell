const { Coupon } = require("../models/Coupon");
const { ServiceBooking } = require("../models/ServiceBooking");
const { roundMoney } = require("./commission");

const ELIGIBILITY_LABELS = {
  any: "All Users",
  first: "For First Time",
  second: "For Second Time",
  third: "For Third Time",
};

async function purgeExpiredCoupons() {
  const now = new Date();
  await Coupon.deleteMany({ expiresAt: { $ne: null, $lte: now } });
}

function getEligibilityError(eligibility, paidCount) {
  if (eligibility === "first" && paidCount !== 0) {
    return "This coupon is valid only for your 1st booking on CareWell.";
  }
  if (eligibility === "second" && paidCount !== 1) {
    return "This coupon is valid only for your 2nd booking on CareWell.";
  }
  if (eligibility === "third" && paidCount !== 2) {
    return "This coupon is valid only for your 3rd booking on CareWell.";
  }
  return "";
}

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

  const paidBookingsCount = userId
    ? await ServiceBooking.countDocuments({
        patientUserId: String(userId),
        paymentStatus: "Prepaid",
      })
    : 0;

  const eligKey = ELIGIBILITY_LABELS[coupon.userEligibility] ? coupon.userEligibility : "any";
  const eligErr = getEligibilityError(eligKey, paidBookingsCount);
  if (eligErr) {
    return {
      ok: false,
      code: "COUPON_NOT_ELIGIBLE",
      message: eligErr,
      paidBookingsCount,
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
    paidBookingsCount,
  };
}

module.exports = {
  ELIGIBILITY_LABELS,
  purgeExpiredCoupons,
  validateCouponForBooking,
};
