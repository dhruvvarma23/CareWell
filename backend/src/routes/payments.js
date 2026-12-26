const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const { ServiceBooking } = require("../models/ServiceBooking");
const { createRazorpayOrder } = require("../services/razorpayService");
const { validateCouponForBooking } = require("../utils/couponHelper");

const paymentsRouter = express.Router();

paymentsRouter.post("/razorpay/order", requireAuth, async (req, res) => {
  try {
    const mode = String(req.body?.mode || "booking").trim();
    const p1 = req.user.personalInformation || {};
    const p2 = req.user.contactInformation || {};
    const prefill = {
      name: String(p1.fullName || req.user.fullName || "CareWell Patient").trim(),
      email: String(p2.email || req.user.email || "").trim(),
      contact: String(p2.phoneNumber || req.user.phoneNumber || "").replace(/\s+/g, ""),
    };

    if (mode === "wallet_topup") {
      const amount = Math.round(Number(req.body?.amount || 0));
      if (!Number.isFinite(amount) || amount < 10 || amount > 100000) {
        return res.status(400).json({ ok: false, message: "Enter a valid top-up amount between ₹10 and ₹1,00,000." });
      }
      const { keyId, order } = await createRazorpayOrder({
        amountInRupees: amount,
        receipt: `cww_${String(req.user._id).slice(-8)}_${Date.now().toString().slice(-6)}`,
        notes: { mode: "wallet_topup", userId: String(req.user._id) },
      });
      return res.json({
        ok: true,
        keyId,
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        description: `CareWell Wallet Top-Up (₹${amount})`,
        prefill,
      });
    }

    const bookingId = String(req.body?.bookingId || "").trim();
    if (!bookingId) {
      return res.status(400).json({ ok: false, message: "Booking ID is required." });
    }
    const booking = await ServiceBooking.findOne({
      _id: bookingId,
      patientUserId: String(req.user._id),
    }).lean();
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Booking not found." });
    }
    if (booking.paymentStatus === "Prepaid") {
      return res.status(400).json({ ok: false, message: "Booking is already Prepaid." });
    }
    if (booking.status !== "nurse_accepted" && booking.status !== "doctor_accepted") {
      return res.status(400).json({ ok: false, message: "Waiting for CareWell clinician acceptance before payment." });
    }

    const couponCode = String(req.body?.couponCode || "").trim().toUpperCase();
    const couponCheck = await validateCouponForBooking({
      code: couponCode,
      userId: req.user._id,
      bookingPrice: booking.price,
    });
    if (!couponCheck.ok) {
      return res.status(400).json(couponCheck);
    }
    const chargeAmount = couponCheck.payableAmount;

    const { keyId, order } = await createRazorpayOrder({
      amountInRupees: chargeAmount,
      receipt: `cwbk_${booking.bookingCode || bookingId.slice(-8)}`,
      notes: {
        mode: "booking",
        bookingId: String(booking._id),
        bookingCode: booking.bookingCode || "",
        serviceName: booking.serviceName || "",
        couponCode: couponCheck.applied ? couponCheck.coupon.code : "",
        discountApplied: couponCheck.applied ? String(couponCheck.discountApplied) : "0",
      },
    });

    return res.json({
      ok: true,
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      originalAmount: couponCheck.originalAmount,
      discountApplied: couponCheck.discountApplied,
      payableAmount: chargeAmount,
      couponCode: couponCheck.applied ? couponCheck.coupon.code : "",
      description: `${booking.serviceName} (${booking.bookingCode})${couponCheck.applied ? ` • ${couponCheck.coupon.code} Applied` : ""}`,
      prefill,
    });
  } catch (err) {
    const apiErr = err.response?.data?.error?.description || err.message || "Unable to initialize Razorpay checkout.";
    return res.status(500).json({ ok: false, message: apiErr });
  }
});

module.exports = { paymentsRouter };
