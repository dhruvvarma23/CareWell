const axios = require("axios");
const crypto = require("crypto");

function getRazorpayConfig() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || "rzp_test_TjlVgmXJbCA4JX").trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || "zN6Rf93LgB3UPeEbEFSct4Yo").trim();
  return { keyId, keySecret };
}

async function createRazorpayOrder({ amountInRupees, receipt, notes = {} }) {
  const { keyId, keySecret } = getRazorpayConfig();
  if (!keyId || !keySecret) {
    throw new Error("Razorpay credentials not configured on server.");
  }
  const amountPaise = Math.round(Number(amountInRupees || 0) * 100);
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    throw new Error("Minimum Razorpay payment amount is ₹1.");
  }

  const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const resp = await axios.post(
    "https://api.razorpay.com/v1/orders",
    {
      amount: amountPaise,
      currency: "INR",
      receipt: String(receipt || `cw_${Date.now()}`).slice(0, 40),
      notes,
    },
    {
      headers: {
        Authorization: `Basic ${authHeader}`,
        "Content-Type": "application/json",
      },
      timeout: 15000,
    }
  );

  return {
    keyId,
    order: resp.data,
  };
}

function verifyRazorpaySignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const { keySecret } = getRazorpayConfig();
  const orderId = String(razorpay_order_id || "").trim();
  const paymentId = String(razorpay_payment_id || "").trim();
  const sig = String(razorpay_signature || "").trim();
  if (!orderId || !paymentId || !sig || !keySecret) return false;

  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  const bufA = Buffer.from(expected, "utf8");
  const bufB = Buffer.from(sig, "utf8");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  getRazorpayConfig,
  createRazorpayOrder,
  verifyRazorpaySignature,
};
