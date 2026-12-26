const express = require("express");
const { CommissionConfig } = require("../models/CommissionConfig");
const { CommissionHistory } = require("../models/CommissionHistory");
const {
  DEFAULT_DOCTOR_BASE_FEE,
  roundMoney,
  clampPercent,
  getCommissionConfig,
  calculateDoctorFeeBreakdown,
  calculateNurseServicePricing,
} = require("../utils/commission");
const { broadcastEvent } = require("../utils/sseHub");

const cutRouter = express.Router();

// GET current Cut configuration (public read-only summary for live pricing too)
cutRouter.get("/config", async (req, res) => {
  try {
    const config = await getCommissionConfig();
    const doctorPreview = calculateDoctorFeeBreakdown(config);
    const nurseSample100 = calculateNurseServicePricing(100, config);
    return res.json({
      ok: true,
      config,
      preview: {
        doctor: doctorPreview,
        nurse100: nurseSample100,
      },
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to load Cut configuration." });
  }
});

// UPDATE Cut configuration (Founder Cut Section)
async function handleUpdateConfig(req, res) {
  try {
    const current = await getCommissionConfig();
    const rawDocPct = req.body?.doctorCutPercent;
    const rawNursePct = req.body?.nurseCutPercent;
    const rawDocBase = req.body?.doctorFixedBaseFee;
    const note = String(req.body?.note || "").trim().slice(0, 240);
    const updatedBy = String(req.body?.updatedBy || "Founder").trim().slice(0, 80) || "Founder";

    const nextDocPct =
      rawDocPct !== undefined && rawDocPct !== null && rawDocPct !== ""
        ? Number(rawDocPct)
        : current.doctorCutPercent;
    const nextNursePct =
      rawNursePct !== undefined && rawNursePct !== null && rawNursePct !== ""
        ? Number(rawNursePct)
        : current.nurseCutPercent;
    const nextDocBase =
      rawDocBase !== undefined && rawDocBase !== null && rawDocBase !== ""
        ? Number(rawDocBase)
        : current.doctorFixedBaseFee || DEFAULT_DOCTOR_BASE_FEE;

    if (!Number.isFinite(nextDocPct) || nextDocPct < 0 || nextDocPct > 100) {
      return res.status(400).json({ ok: false, message: "Doctor Cut % must be between 0 and 100." });
    }
    if (!Number.isFinite(nextNursePct) || nextNursePct < 0 || nextNursePct > 100) {
      return res.status(400).json({ ok: false, message: "Nurse Cut % must be between 0 and 100." });
    }
    if (!Number.isFinite(nextDocBase) || nextDocBase < 1 || nextDocBase > 50000) {
      return res.status(400).json({ ok: false, message: "Doctor fixed base fee must be between ₹1 and ₹50,000." });
    }

    const docPct = clampPercent(nextDocPct);
    const nursePct = clampPercent(nextNursePct);
    const docBase = roundMoney(nextDocBase);

    const historyEntry = {
      doctorCutPercent: docPct,
      nurseCutPercent: nursePct,
      doctorFixedBaseFee: docBase,
      note: note || `Updated Doctor Cut to ${docPct}% & Nurse Cut to ${nursePct}%`,
      changedBy: updatedBy,
      changedAt: new Date(),
    };

    const updated = await CommissionConfig.findOneAndUpdate(
      { key: "global" },
      {
        $set: {
          doctorCutPercent: docPct,
          nurseCutPercent: nursePct,
          doctorFixedBaseFee: docBase,
          updatedBy,
        },
        $push: {
          rateHistory: {
            $each: [historyEntry],
            $position: 0,
            $slice: 40,
          },
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();

    const cleanConfig = {
      doctorCutPercent: updated.doctorCutPercent,
      nurseCutPercent: updated.nurseCutPercent,
      doctorFixedBaseFee: updated.doctorFixedBaseFee,
      updatedBy: updated.updatedBy,
      updatedAt: updated.updatedAt,
      rateHistory: Array.isArray(updated.rateHistory) ? updated.rateHistory : [],
    };

    const preview = {
      doctor: calculateDoctorFeeBreakdown(cleanConfig),
      nurse100: calculateNurseServicePricing(100, cleanConfig),
    };
    broadcastEvent("cut_config_updated", {
      doctorCutPercent: cleanConfig.doctorCutPercent,
      nurseCutPercent: cleanConfig.nurseCutPercent,
      doctorFixedBaseFee: cleanConfig.doctorFixedBaseFee,
      preview,
    });

    return res.json({
      ok: true,
      message: `Cut rates saved! Doctor: ${docPct}% (Platform Fee) • Nurse: ${nursePct}% (Included in Final Price).`,
      config: cleanConfig,
      preview,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to save Cut configuration." });
  }
}

cutRouter.put("/config", handleUpdateConfig);
cutRouter.patch("/config", handleUpdateConfig);
cutRouter.post("/config", handleUpdateConfig);

// GET commission calculation history + summary KPIs
cutRouter.get("/history", async (req, res) => {
  try {
    const typeFilter = String(req.query?.type || "all").trim();
    const search = String(req.query?.search || "").trim().toLowerCase();
    const query = {};
    if (["doctor_booking", "nurse_booking", "nurse_doctor_referral"].includes(typeFilter)) {
      query.entryType = typeFilter;
    }

    const [allEntries, filteredRaw, config] = await Promise.all([
      CommissionHistory.find({}).sort({ createdAt: -1 }).limit(500).lean(),
      CommissionHistory.find(query).sort({ createdAt: -1 }).limit(300).lean(),
      getCommissionConfig(),
    ]);

    const entries = search
      ? filteredRaw.filter((e) => {
          const hay = [
            e.bookingCode,
            e.referralCode,
            e.patientName,
            e.patientCode,
            e.doctorName,
            e.doctorId,
            e.nurseName,
            e.nurseId,
            e.serviceName,
            e.formulaSummary,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          return hay.includes(search);
        })
      : filteredRaw;

    const summary = {
      totalEntries: allEntries.length,
      totalCutProfit: 0,
      totalBasePayout: 0,
      totalPatientVolume: 0,
      doctorCount: 0,
      doctorCutTotal: 0,
      nurseCount: 0,
      nurseCutTotal: 0,
      referralCount: 0,
      referralCutTotal: 0,
      referralNurseCutTotal: 0,
      referralDoctorCutTotal: 0,
    };

    for (const e of allEntries) {
      summary.totalCutProfit += Number(e.totalCutAmount || 0);
      summary.totalBasePayout += Number(e.totalBaseAmount || 0);
      summary.totalPatientVolume += Number(e.totalPatientAmount || 0);
      summary.totalCouponDiscount = (summary.totalCouponDiscount || 0) + Number(e.couponDiscountAmount || 0);
      summary.totalNetProfit = (summary.totalNetProfit || 0) + Number(e.netCutAmount !== undefined && e.couponCode ? e.netCutAmount : (e.totalCutAmount || 0));

      if (e.entryType === "doctor_booking") {
        summary.doctorCount += 1;
        summary.doctorCutTotal += Number(e.doctorCutAmount || e.totalCutAmount || 0);
      } else if (e.entryType === "nurse_booking") {
        summary.nurseCount += 1;
        summary.nurseCutTotal += Number(e.nurseCutAmount || e.totalCutAmount || 0);
      } else if (e.entryType === "nurse_doctor_referral") {
        summary.referralCount += 1;
        summary.referralCutTotal += Number(e.totalCutAmount || 0);
        summary.referralNurseCutTotal += Number(e.nurseCutAmount || 0);
        summary.referralDoctorCutTotal += Number(e.doctorCutAmount || 0);
      }
    }

    Object.keys(summary).forEach((k) => {
      if (typeof summary[k] === "number" && !k.endsWith("Count") && k !== "totalEntries") {
        summary[k] = roundMoney(summary[k]);
      }
    });

    return res.json({
      ok: true,
      config,
      summary,
      history: entries,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: err.message || "Unable to load commission history." });
  }
});

module.exports = { cutRouter };
