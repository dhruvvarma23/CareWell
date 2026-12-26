const express = require("express");
const crypto = require("crypto");
const { User } = require("../models/User");
const { requireAuth } = require("../middleware/requireAuth");
const { verifyRazorpaySignature } = require("../services/razorpayService");

const walletRouter = express.Router();

walletRouter.get("/", requireAuth, async (req, res) => {
  return res.json({
    ok: true,
    balance: Number(req.user.walletBalance || 0),
    transactions: Array.isArray(req.user.walletTransactions) ? req.user.walletTransactions : [],
  });
});

walletRouter.post("/topup", requireAuth, async (req, res) => {
  try {
    const rawAmount = Number(req.body?.amount);
    const razorpay_payment_id = String(req.body?.razorpay_payment_id || "").trim();
    const razorpay_order_id = String(req.body?.razorpay_order_id || "").trim();
    const razorpay_signature = String(req.body?.razorpay_signature || "").trim();

    if (!Number.isFinite(rawAmount) || rawAmount < 10 || rawAmount > 100000) {
      return res.status(400).json({
        ok: false,
        message: "Please enter a valid top-up amount between ₹10 and ₹1,00,000.",
      });
    }

    if (!verifyRazorpaySignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature })) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_RAZORPAY_SIGNATURE",
        message: "Razorpay payment signature verification failed.",
      });
    }

    const amount = Math.round(rawAmount);
    const txn = {
      txnId: razorpay_payment_id || `CWW-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
      type: "credit",
      amount,
      title: "CareWell Wallet Top-Up (Razorpay)",
      method: "Razorpay",
      referenceId: razorpay_order_id || `RZP-${Date.now().toString().slice(-6)}`,
      createdAt: new Date().toISOString(),
    };

    const updated = await User.findByIdAndUpdate(
      req.user._id,
      {
        $inc: { walletBalance: amount },
        $push: {
          walletTransactions: {
            $each: [txn],
            $position: 0,
            $slice: 50,
          },
        },
      },
      { new: true }
    );

    return res.json({
      ok: true,
      message: `₹${amount} added to your CareWell Wallet via Razorpay!`,
      balance: Number(updated?.walletBalance || 0),
      transaction: txn,
      transactions: Array.isArray(updated?.walletTransactions) ? updated.walletTransactions : [],
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to add money to wallet." });
  }
});

module.exports = { walletRouter };
