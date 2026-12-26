const { CommissionConfig } = require("../models/CommissionConfig");
const { CommissionHistory } = require("../models/CommissionHistory");

const DEFAULT_DOCTOR_BASE_FEE = 300;

function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function clampPercent(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.min(100, Math.max(0, roundMoney(num)));
}

function formatInr(amount) {
  const rounded = roundMoney(amount);
  return Number.isInteger(rounded) ? `₹${rounded}` : `₹${rounded.toFixed(2)}`;
}

async function getCommissionConfig() {
  let cfg = await CommissionConfig.findOne({ key: "global" }).lean();
  if (!cfg) {
    const created = await CommissionConfig.create({
      key: "global",
      doctorCutPercent: 0,
      nurseCutPercent: 0,
      doctorFixedBaseFee: DEFAULT_DOCTOR_BASE_FEE,
      updatedBy: "Founder",
      rateHistory: [
        {
          doctorCutPercent: 0,
          nurseCutPercent: 0,
          doctorFixedBaseFee: DEFAULT_DOCTOR_BASE_FEE,
          note: "Initial default configuration",
          changedBy: "System",
          changedAt: new Date(),
        },
      ],
    });
    cfg = created.toObject();
  }
  return {
    doctorCutPercent: clampPercent(cfg.doctorCutPercent),
    nurseCutPercent: clampPercent(cfg.nurseCutPercent),
    doctorFixedBaseFee:
      Number.isFinite(Number(cfg.doctorFixedBaseFee)) && Number(cfg.doctorFixedBaseFee) > 0
        ? roundMoney(cfg.doctorFixedBaseFee)
        : DEFAULT_DOCTOR_BASE_FEE,
    updatedBy: cfg.updatedBy || "Founder",
    updatedAt: cfg.updatedAt || null,
    rateHistory: Array.isArray(cfg.rateHistory) ? cfg.rateHistory : [],
  };
}

function calculateLeg(baseAmount, cutPercent, mode = "included_final_price") {
  const safeBase = Math.max(0, roundMoney(baseAmount));
  const safePercent = clampPercent(cutPercent);
  const cutAmount = roundMoney((safeBase * safePercent) / 100);
  const patientTotal = roundMoney(safeBase + cutAmount);
  const formula =
    mode === "platform_fee"
      ? `${formatInr(safeBase)} base + ${safePercent}% Platform Fee (${formatInr(cutAmount)}) = ${formatInr(patientTotal)}`
      : `${formatInr(safeBase)} base + ${safePercent}% Cut (${formatInr(cutAmount)}) = ${formatInr(patientTotal)} final price`;
  return {
    baseAmount: safeBase,
    cutPercent: safePercent,
    cutAmount,
    patientTotal,
    providerPayoutAmount: safeBase,
    displayMode: mode,
    formula,
  };
}

function calculateDoctorFeeBreakdown(config) {
  const baseFee = Number(config?.doctorFixedBaseFee || DEFAULT_DOCTOR_BASE_FEE);
  const cutPercent = clampPercent(config?.doctorCutPercent);
  const leg = calculateLeg(baseFee, cutPercent, "platform_fee");
  return {
    baseFee: leg.baseAmount,
    platformFeePercent: leg.cutPercent,
    platformFee: leg.cutAmount,
    totalFee: leg.patientTotal,
    doctorPayout: leg.providerPayoutAmount,
    formula: leg.formula,
  };
}

function calculateNurseServicePricing(basePrice, config) {
  const cutPercent = clampPercent(config?.nurseCutPercent);
  const leg = calculateLeg(basePrice, cutPercent, "included_final_price");
  return {
    basePrice: leg.baseAmount,
    cutPercent: leg.cutPercent,
    cutAmount: leg.cutAmount,
    finalPrice: leg.patientTotal,
    nursePayout: leg.providerPayoutAmount,
    formula: leg.formula,
  };
}

async function recordBookingCommissionHistory(booking) {
  if (!booking || !booking._id) return null;
  const bookingId = String(booking._id);
  const existing = await CommissionHistory.findOne({
    bookingId,
    entryType: booking.bookingType === "doctor" ? "doctor_booking" : "nurse_booking",
  });
  if (existing) return existing;

  const isDoc = booking.bookingType === "doctor";
  const baseAmount =
    Number(booking.basePrice) > 0
      ? roundMoney(booking.basePrice)
      : Number(booking.providerPayoutAmount) > 0
        ? roundMoney(booking.providerPayoutAmount)
        : isDoc
          ? DEFAULT_DOCTOR_BASE_FEE
          : roundMoney(booking.price || 0);
  const patientTotal = roundMoney(booking.price || baseAmount);
  const cutPercent = clampPercent(
    booking.cutPercent !== undefined && booking.cutPercent !== null
      ? booking.cutPercent
      : baseAmount > 0
        ? ((patientTotal - baseAmount) / baseAmount) * 100
        : 0
  );
  const cutAmount =
    booking.cutAmount !== undefined && booking.cutAmount !== null
      ? roundMoney(booking.cutAmount)
      : roundMoney(Math.max(0, patientTotal - baseAmount));

  const mode = isDoc ? "platform_fee" : "included_final_price";
  const couponCode = String(booking.couponCode || "").trim().toUpperCase();
  const couponDiscountAmount = roundMoney(Math.max(0, Number(booking.couponDiscountAmount || 0)));
  const netPatientPaid =
    Number(booking.finalPaidAmount) > 0
      ? roundMoney(booking.finalPaidAmount)
      : roundMoney(Math.max(0, patientTotal - couponDiscountAmount));
  const netCutAmount = roundMoney(cutAmount - couponDiscountAmount);

  let formula = isDoc
    ? `${formatInr(baseAmount)} Doctor Base + ${cutPercent}% Platform Fee (${formatInr(cutAmount)}) = ${formatInr(patientTotal)}`
    : `${formatInr(baseAmount)} Nurse Base + ${cutPercent}% Cut (${formatInr(cutAmount)}) = ${formatInr(patientTotal)} Final Price`;
  if (couponCode && couponDiscountAmount > 0) {
    formula += ` | Coupon ${couponCode} (-${formatInr(couponDiscountAmount)}) => Patient Paid ${formatInr(netPatientPaid)} | Net Profit: ${formatInr(netCutAmount)}`;
  } else {
    formula += ` Patient Paid`;
  }

  const leg = {
    legType: isDoc ? "doctor" : "nurse",
    label: isDoc ? "Doctor Home Visit" : "Nurse Home Service",
    providerId: isDoc ? booking.doctorId || "" : booking.nurseId || "",
    providerName: isDoc ? booking.doctorName || "CareWell Doctor" : booking.nurseName || "CareWell Nurse",
    serviceName: booking.serviceName || (isDoc ? "Doctor Home Visit" : "Nurse Service"),
    baseAmount,
    cutPercent,
    cutAmount,
    patientTotal,
    displayMode: mode,
    formula,
  };

  return CommissionHistory.create({
    entryType: isDoc ? "doctor_booking" : "nurse_booking",
    bookingId,
    bookingCode: booking.bookingCode || "",
    patientUserId: booking.patientUserId || "",
    patientCode: booking.patientCode || "",
    patientName: booking.patientName || "CareWell Patient",
    nurseId: isDoc ? "" : booking.nurseId || "",
    nurseName: isDoc ? "" : booking.nurseName || "",
    doctorId: isDoc ? booking.doctorId || "" : "",
    doctorName: isDoc ? booking.doctorName || "" : "",
    serviceName: booking.serviceName || "",
    category: booking.category || "",
    paymentStatus: booking.paymentStatus || "Prepaid",
    paymentMethod: booking.paymentMethod || "",
    paymentTransactionId: booking.paymentTransactionId || "",
    paidAt: booking.paidAt || new Date(),
    nurseBaseAmount: isDoc ? 0 : baseAmount,
    nurseCutPercent: isDoc ? 0 : cutPercent,
    nurseCutAmount: isDoc ? 0 : cutAmount,
    nursePatientTotal: isDoc ? 0 : patientTotal,
    doctorBaseAmount: isDoc ? baseAmount : 0,
    doctorCutPercent: isDoc ? cutPercent : 0,
    doctorCutAmount: isDoc ? cutAmount : 0,
    doctorPatientTotal: isDoc ? patientTotal : 0,
    totalBaseAmount: baseAmount,
    totalCutAmount: cutAmount,
    couponCode,
    couponDiscountAmount,
    netCutAmount,
    totalPatientAmount: netPatientPaid,
    formulaSummary: formula,
    legs: [leg],
  });
}

async function recordReferralCommissionHistory({ referral, booking, config }) {
  if (!referral || !referral._id) return null;
  const referralId = String(referral._id);
  const existing = await CommissionHistory.findOne({ referralId, entryType: "nurse_doctor_referral" });
  if (existing) return existing;

  // Leg 1: Nurse service commission (prefer the snapshot stored on the booking itself)
  const nurseBaseRaw =
    Number(booking?.basePrice) > 0
      ? Number(booking.basePrice)
      : Number(booking?.providerPayoutAmount) > 0
        ? Number(booking.providerPayoutAmount)
        : Number(booking?.price || referral.servicePrice || 0);
  const nurseCutPct =
    booking?.cutPercent !== undefined && booking?.cutPercent !== null && booking?.basePrice > 0
      ? clampPercent(booking.cutPercent)
      : clampPercent(config?.nurseCutPercent);
  const nurseLegCalc =
    booking?.basePrice > 0 && booking?.price >= booking?.basePrice
      ? {
          baseAmount: roundMoney(booking.basePrice),
          cutPercent: clampPercent(booking.cutPercent),
          cutAmount: roundMoney(booking.cutAmount ?? booking.price - booking.basePrice),
          patientTotal: roundMoney(booking.price),
          displayMode: "included_final_price",
          formula: `${formatInr(booking.basePrice)} Nurse Base + ${clampPercent(booking.cutPercent)}% Cut (${formatInr(booking.cutAmount ?? booking.price - booking.basePrice)}) = ${formatInr(booking.price)} Final Price`,
        }
      : calculateLeg(nurseBaseRaw, nurseCutPct, "included_final_price");

  // Leg 2: Doctor assignment commission (fixed base ₹300 + platform fee %)
  const doctorBase = Number(config?.doctorFixedBaseFee || DEFAULT_DOCTOR_BASE_FEE);
  const doctorLegCalc = calculateLeg(doctorBase, clampPercent(config?.doctorCutPercent), "platform_fee");

  const totalBaseAmount = roundMoney(nurseLegCalc.baseAmount + doctorLegCalc.baseAmount);
  const totalCutAmount = roundMoney(nurseLegCalc.cutAmount + doctorLegCalc.cutAmount);
  const totalPatientAmount = roundMoney(nurseLegCalc.patientTotal + doctorLegCalc.patientTotal);

  const formulaSummary =
    `2× Split • Nurse: ${formatInr(nurseLegCalc.baseAmount)} + ${nurseLegCalc.cutPercent}% (${formatInr(nurseLegCalc.cutAmount)}) = ${formatInr(nurseLegCalc.patientTotal)} ` +
    `| Doctor: ${formatInr(doctorLegCalc.baseAmount)} + ${doctorLegCalc.cutPercent}% Platform Fee (${formatInr(doctorLegCalc.cutAmount)}) = ${formatInr(doctorLegCalc.patientTotal)} ` +
    `| Total Cut: ${formatInr(totalCutAmount)}`;

  return CommissionHistory.create({
    entryType: "nurse_doctor_referral",
    bookingId: booking?._id ? String(booking._id) : referral.bookingId || "",
    bookingCode: booking?.bookingCode || referral.bookingCode || "",
    referralId,
    referralCode: referral.referralCode || "",
    patientUserId: referral.patientUserId || booking?.patientUserId || "",
    patientCode: referral.patientCode || booking?.patientCode || "",
    patientName: referral.patientName || booking?.patientName || "CareWell Patient",
    nurseId: referral.nurseId || booking?.nurseId || "",
    nurseName: referral.nurseName || booking?.nurseName || "CareWell Nurse",
    doctorId: referral.doctorId || "",
    doctorName: referral.doctorName || "CareWell Doctor",
    serviceName: `${referral.serviceName || "Nurse Service"} + Doctor Assignment`,
    category: referral.serviceCategory || booking?.category || "Combined Care",
    paymentStatus: booking?.paymentStatus || referral.servicePaymentStatus || "Prepaid",
    paymentMethod: booking?.paymentMethod || referral.servicePaymentMethod || "",
    paidAt: booking?.paidAt || referral.servicePaidAt || new Date(),
    nurseBaseAmount: nurseLegCalc.baseAmount,
    nurseCutPercent: nurseLegCalc.cutPercent,
    nurseCutAmount: nurseLegCalc.cutAmount,
    nursePatientTotal: nurseLegCalc.patientTotal,
    doctorBaseAmount: doctorLegCalc.baseAmount,
    doctorCutPercent: doctorLegCalc.cutPercent,
    doctorCutAmount: doctorLegCalc.cutAmount,
    doctorPatientTotal: doctorLegCalc.patientTotal,
    totalBaseAmount,
    totalCutAmount,
    totalPatientAmount,
    formulaSummary,
    legs: [
      {
        legType: "nurse",
        label: "Leg 1: Nurse Visit Service",
        providerId: referral.nurseId || "",
        providerName: referral.nurseName || "CareWell Nurse",
        serviceName: referral.serviceName || "Nurse Home Service",
        baseAmount: nurseLegCalc.baseAmount,
        cutPercent: nurseLegCalc.cutPercent,
        cutAmount: nurseLegCalc.cutAmount,
        patientTotal: nurseLegCalc.patientTotal,
        displayMode: "included_final_price",
        formula: nurseLegCalc.formula,
      },
      {
        legType: "doctor",
        label: "Leg 2: Doctor Assigned by Nurse",
        providerId: referral.doctorId || "",
        providerName: referral.doctorName || "CareWell Doctor",
        serviceName: "Doctor Consultation (Nurse Referral)",
        baseAmount: doctorLegCalc.baseAmount,
        cutPercent: doctorLegCalc.cutPercent,
        cutAmount: doctorLegCalc.cutAmount,
        patientTotal: doctorLegCalc.patientTotal,
        displayMode: "platform_fee",
        formula: doctorLegCalc.formula,
      },
    ],
    notes: "Double commission calculated: Nurse service cut + Doctor assignment platform fee.",
  });
}

module.exports = {
  DEFAULT_DOCTOR_BASE_FEE,
  roundMoney,
  clampPercent,
  formatInr,
  getCommissionConfig,
  calculateLeg,
  calculateDoctorFeeBreakdown,
  calculateNurseServicePricing,
  recordBookingCommissionHistory,
  recordReferralCommissionHistory,
};
