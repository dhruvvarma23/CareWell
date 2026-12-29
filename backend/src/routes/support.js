const express = require("express");
const crypto = require("crypto");
const { sendMail, OFFICIAL_SENDER_EMAIL } = require("../services/mailService");
const { EmergencyAlert } = require("../models/EmergencyAlert");
const { GlobalSirenAlert } = require("../models/GlobalSirenAlert");
const SupportTicket = require("../models/SupportTicket");
const { ServiceBooking } = require("../models/ServiceBooking");
const { User } = require("../models/User");
const { requireAuth } = require("../middleware/requireAuth");
const { broadcastEvent } = require("../utils/sseHub");

const supportRouter = express.Router();

function escapeHtml(str) {
  return String(str || "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}

supportRouter.post("/report", async (req, res) => {
  try {
    const {
      problem,
      priority,
      reportId,
      senderRole,
      senderName,
      senderId,
      senderEmail,
      clinicName,
    } = req.body;
    const cleanProblem = typeof problem === "string" ? problem.trim() : "";

    if (!cleanProblem) {
      return res.status(400).json({ success: false, message: "Please describe the problem before sending." });
    }

    const rId = reportId || `CW-${Math.floor(1000 + Math.random() * 9000)}`;
    const prioKey = String(priority || "normal").trim().toLowerCase();
    const prioMap = {
      low:      { label: "Low",      tag: "LOW PRIORITY",      bg: "#dcfce7", fg: "#166534", border: "#86efac" },
      normal:   { label: "Normal",   tag: "NORMAL PRIORITY",   bg: "#e0f2fe", fg: "#075985", border: "#7dd3fc" },
      high:     { label: "High",     tag: "HIGH PRIORITY",     bg: "#fef3c7", fg: "#92400e", border: "#fcd34d" },
      critical: { label: "Critical", tag: "CRITICAL PRIORITY", bg: "#fee2e2", fg: "#991b1b", border: "#fca5a5" },
    };
    const pInfo = prioMap[prioKey] || prioMap.normal;
    const timestamp = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
    const targetEmail = "pixelforgemumbai@gmail.com";

    const senderRoleLower = String(senderRole || "").toLowerCase();
    const isDoctorSender = senderRoleLower === "doctor";
    const isNurseSender = senderRoleLower === "nurse";
    const cleanSenderName = typeof senderName === "string" ? senderName.trim() : "";
    const cleanSenderId = typeof senderId === "string" ? senderId.trim() : "";
    const cleanSenderEmail = typeof senderEmail === "string" ? senderEmail.trim() : "";
    const cleanClinicName = typeof clinicName === "string" ? clinicName.trim() : "";

    const sourceLabel = isDoctorSender
      ? `CareWell Doctor Portal${cleanSenderName ? " — " + cleanSenderName : ""}${cleanSenderId ? " (" + cleanSenderId + ")" : ""}`
      : isNurseSender
      ? `CareWell Nurse Portal${cleanSenderName ? " — " + cleanSenderName : ""}${cleanSenderId ? " (" + cleanSenderId + ")" : ""}`
      : "CareWell Head Admin Panel";

    const senderHtmlBlock = isDoctorSender
      ? `<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:12px 14px;margin-bottom:16px;font-size:13px;color:#1e3a8a;line-height:1.55;">
          <div><strong>Sent By Doctor:</strong> ${escapeHtml(cleanSenderName || "Doctor")}${cleanSenderId ? ` (ID: <strong>${escapeHtml(cleanSenderId)}</strong>)` : ""}</div>
          ${cleanClinicName ? `<div><strong>Clinic:</strong> ${escapeHtml(cleanClinicName)}</div>` : ""}
          ${cleanSenderEmail ? `<div><strong>Doctor Email:</strong> ${escapeHtml(cleanSenderEmail)}</div>` : ""}
        </div>`
      : isNurseSender
      ? `<div style="background:#fdf2f8;border:1px solid #fbcfe8;border-radius:8px;padding:12px 14px;margin-bottom:16px;font-size:13px;color:#831843;line-height:1.55;">
          <div><strong>Sent By Nurse:</strong> ${escapeHtml(cleanSenderName || "Nurse")}${cleanSenderId ? ` (ID: <strong>${escapeHtml(cleanSenderId)}</strong>)` : ""}</div>
          ${cleanClinicName ? `<div><strong>Service Area:</strong> ${escapeHtml(cleanClinicName)}</div>` : ""}
          ${cleanSenderEmail ? `<div><strong>Nurse Email:</strong> ${escapeHtml(cleanSenderEmail)}</div>` : ""}
        </div>`
      : "";

    const emailSubject = isDoctorSender
      ? `CareWell Doctor Support (${pInfo.label} Priority) - ${cleanSenderName || "Doctor"}${cleanSenderId ? " [" + cleanSenderId + "]" : ""} - #${rId}`
      : isNurseSender
      ? `CareWell Nurse Support (${pInfo.label} Priority) - ${cleanSenderName || "Nurse"}${cleanSenderId ? " [" + cleanSenderId + "]" : ""} - #${rId}`
      : `CareWell Report (${pInfo.label} Priority) - #${rId}`;

    // Clean, single-document transactional email layout designed for Gmail Primary Inbox delivery
    const htmlDocument = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f8fafc;font-family:Segoe UI,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:24px 28px;">
      <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #e2e8f0;padding-bottom:14px;margin-bottom:18px;">
        <div style="font-size:15px;font-weight:700;color:#0f172a;">${isDoctorSender ? "CareWell Doctor Support Message" : isNurseSender ? "CareWell Nurse Support Message" : "CareWell Admin Issue Report"} (#${escapeHtml(rId)})</div>
      </div>
      <div style="margin-bottom:16px;">
        <span style="display:inline-block;padding:5px 12px;border-radius:999px;font-size:12px;font-weight:700;background:${pInfo.bg};color:${pInfo.fg};border:1px solid ${pInfo.border};">${pInfo.tag}</span>
        <span style="margin-left:10px;font-size:13px;color:#64748b;">Reported at ${escapeHtml(timestamp)} IST</span>
      </div>
      ${senderHtmlBlock}
      <div style="font-size:13px;font-weight:700;color:#334155;margin-bottom:8px;">Message / Problem Description:</div>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px;font-size:15px;line-height:1.6;color:#0f172a;white-space:pre-wrap;">${escapeHtml(cleanProblem)}</div>
      <p style="margin:18px 0 0;font-size:12px;color:#64748b;">Submitted from ${escapeHtml(sourceLabel)}</p>
    </div>
  </body>
</html>`;

    const plainText = [
      `${isDoctorSender ? "CareWell Doctor Support" : isNurseSender ? "CareWell Nurse Support" : "CareWell Admin Report"} (#${rId})`,
      `Priority Tag: ${pInfo.tag}`,
      isDoctorSender ? `Doctor: ${cleanSenderName || "Doctor"} (${cleanSenderId || "N/A"})` : null,
      isDoctorSender && cleanClinicName ? `Clinic: ${cleanClinicName}` : null,
      isDoctorSender && cleanSenderEmail ? `Doctor Email: ${cleanSenderEmail}` : null,
      isNurseSender ? `Nurse: ${cleanSenderName || "Nurse"} (${cleanSenderId || "N/A"})` : null,
      isNurseSender && cleanClinicName ? `Service Area: ${cleanClinicName}` : null,
      isNurseSender && cleanSenderEmail ? `Nurse Email: ${cleanSenderEmail}` : null,
      `Time (IST): ${timestamp}`,
      ``,
      `Problem Description:`,
      cleanProblem,
      ``,
      `Sent via ${sourceLabel}.`,
    ].filter(Boolean).join("\n");

    const mailResult = await sendMail({
      to: targetEmail,
      replyTo: {
        email: cleanSenderEmail || OFFICIAL_SENDER_EMAIL,
        name: cleanSenderName || (isDoctorSender ? "CareWell Doctor" : "CareWell Head Admin"),
      },
      subject: emailSubject,
      html: htmlDocument,
      text: plainText,
    });

    if (mailResult && mailResult.fallback) {
      return res.status(502).json({
        success: false,
        message: "Email relay not reachable at the moment. Please check Brevo/SMTP credentials.",
      });
    }

    return res.status(200).json({
      success: true,
      reportId: rId,
      provider: mailResult?.provider || "brevo",
      messageId: mailResult?.messageId || null,
      message: `Report #${rId} delivered to ${targetEmail} inbox!`,
    });
  } catch (error) {
    console.error("Report delivery error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to send report email.",
    });
  }
});

supportRouter.post("/ticket", async (req, res) => {
  try {
    const { subject, module: featureModule, priority, description, ticketId } = req.body;

    if (!subject || !description) {
      return res.status(400).json({ success: false, message: "Subject and description are required." });
    }

    const tId = ticketId || `CW-${Math.floor(1000 + Math.random() * 9000)}`;
    const formattedPriority = (priority || "normal").toUpperCase();
    const formattedModule = (featureModule || "General").toUpperCase();
    const timestamp = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

    const priorityBadgeColor = formattedPriority === "CRITICAL" ? "#ef4444" : formattedPriority === "HIGH" ? "#f59e0b" : "#10b981";

    const htmlMessage = `
      <div style="font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif; max-width:640px; margin:0 auto; background:#ffffff; border-radius:12px; border:1px solid #e2e8f0; overflow:hidden; box-shadow:0 4px 14px rgba(0,0,0,0.06);">
        <div style="background:linear-gradient(135deg,#5c1a2e,#7a2040); padding:24px 28px; color:#ffffff;">
          <div style="font-size:12px; letter-spacing:1px; text-transform:uppercase; color:#fca5a5; font-weight:700;">CareWell Head Admin Panel &bull; Engineering Support Desk</div>
          <h2 style="margin:8px 0 0; font-size:22px; font-weight:700; color:#ffffff;">Technical Bug / Incident Ticket</h2>
          <div style="margin-top:6px; font-size:14px; color:rgba(255,255,255,0.85); font-weight:600;">Ticket ID: <span style="background:rgba(255,255,255,0.2); padding:2px 8px; border-radius:6px;">#${tId}</span></div>
        </div>

        <div style="padding:28px;">
          <!-- Metadata Table -->
          <table style="width:100%; border-collapse:collapse; margin-bottom:24px; font-size:14px;">
            <tr>
              <td style="padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; width:35%; font-weight:600; color:#475569;">Issue Subject:</td>
              <td style="padding:10px 12px; border:1px solid #e2e8f0; font-weight:700; color:#0f172a;">${subject}</td>
            </tr>
            <tr>
              <td style="padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; font-weight:600; color:#475569;">Module / Area:</td>
              <td style="padding:10px 12px; border:1px solid #e2e8f0; color:#1e293b; font-weight:600;">${formattedModule}</td>
            </tr>
            <tr>
              <td style="padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; font-weight:600; color:#475569;">Urgency Priority:</td>
              <td style="padding:10px 12px; border:1px solid #e2e8f0;">
                <span style="display:inline-block; padding:4px 10px; border-radius:6px; font-size:12px; font-weight:800; color:#ffffff; background:${priorityBadgeColor};">${formattedPriority}</span>
              </td>
            </tr>
            <tr>
              <td style="padding:10px 12px; background:#f8fafc; border:1px solid #e2e8f0; font-weight:600; color:#475569;">Logged At:</td>
              <td style="padding:10px 12px; border:1px solid #e2e8f0; color:#64748b;">${timestamp} (IST)</td>
            </tr>
          </table>

          <!-- Description Box -->
          <div style="font-size:14px; font-weight:700; color:#334155; margin-bottom:8px;">Detailed Reproduction Steps &amp; Technical Logs:</div>
          <div style="background:#f1f5f9; border:1px solid #cbd5e1; border-radius:8px; padding:16px; font-family:Consolas,monospace,sans-serif; font-size:13px; line-height:1.6; color:#0f172a; white-space:pre-wrap;">${description}</div>

          <div style="margin-top:28px; padding-top:16px; border-top:1px solid #f1f5f9; font-size:12px; color:#94a3b8; text-align:center;">
            This automated dispatch was submitted from the CareWell Head Admin Panel (Contact Developer desk).
          </div>
        </div>
      </div>
    `;

    const plainText = `
[CareWell Engineering Ticket #${tId}]
Subject: ${subject}
Module: ${formattedModule}
Priority: ${formattedPriority}
Time: ${timestamp}

Reproduction Steps / Logs:
${description}
    `.trim();

    await sendMail({
      to: "pixelforgemumbai@gmail.com",
      subject: `CareWell Report (${formattedPriority}) - #${tId}: ${subject}`,
      html: htmlMessage,
      text: plainText,
    });

    return res.status(200).json({
      success: true,
      ticketId: tId,
      message: `Ticket #${tId} has been successfully sent to pixelforgemumbai@gmail.com!`,
    });
  } catch (error) {
    console.error("Support ticket error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to deliver support ticket email.",
    });
  }
});

// GET /api/support/patients - List registered patients from DB
supportRouter.get("/patients", async (req, res) => {
  try {
    const { User } = require("../models/User");
    const users = await User.find({}).lean();
    const patients = (users || []).map((u, i) => {
      const pInfo = u.personalInformation || {};
      const cInfo = u.contactInformation || {};
      const bInfo = u.biologicalInformation || {};
      const auth = u.authentication || {};
      const fullName = pInfo.fullName || auth.fullName || `Patient #${i + 1}`;
      const email = cInfo.email || auth.email || "";
      const phone = cInfo.primaryPhone || auth.phoneNumber || "";
      return {
        id: `PT-${u._id.toString().slice(-6).toUpperCase()}`,
        name: fullName,
        email: email,
        phone: phone,
        age: bInfo.age || 42,
        gender: bInfo.gender || "Other",
        blood: bInfo.bloodGroup || "O+",
        status: u.registrationCompleted ? "Active" : "Stable",
        condition: (u.healthcarePreferences && u.healthcarePreferences.condition) || "General Care",
      };
    }).filter(p => !!p.email);
    return res.json({ success: true, patients });
  } catch (err) {
    console.warn("Could not fetch DB patients (fallback to local):", err.message);
    return res.json({ success: true, patients: [] });
  }
});

// POST /api/support/send-promo-email - Broadcast promotional emails with optional photo attachment
supportRouter.post("/send-promo-email", async (req, res) => {
  try {
    const { recipients, subject, message, heading, ctaLabel, ctaUrl, imageData, imageName } = req.body;

    if (!recipients || (!Array.isArray(recipients) && typeof recipients !== "string")) {
      return res.status(400).json({ success: false, message: "Recipient list is required." });
    }

    let targetEmails = [];
    if (Array.isArray(recipients)) {
      targetEmails = recipients.map(r => (typeof r === "object" ? r.email : r)).filter(Boolean);
    } else {
      targetEmails = String(recipients).split(/[,;]/).map(e => e.trim()).filter(Boolean);
    }

    // Deduplicate
    targetEmails = Array.from(new Set(targetEmails.map(e => e.trim().toLowerCase())));

    if (targetEmails.length === 0) {
      return res.status(400).json({ success: false, message: "Please select at least one valid recipient email." });
    }

    if (!message && !imageData) {
      return res.status(400).json({ success: false, message: "Message body or promotion image is required." });
    }

    const emailSubject = subject || "CareWell Special Health Announcement";
    const emailHeading = heading || emailSubject;
    const safeMsg = String(message || "").trim();

    // Prepare attachments if image is provided
    let attachments = [];
    let imageHtml = "";
    if (imageData && typeof imageData === "string" && imageData.startsWith("data:image")) {
      const match = imageData.match(/^data:image\/([a-zA-Z0-9]+);base64,(.+)$/);
      if (match) {
        const ext = match[1];
        const base64Data = match[2];
        const filename = imageName || `promo-image.${ext}`;
        attachments.push({
          filename: filename,
          content: Buffer.from(base64Data, "base64"),
          cid: "promo_banner_cid",
        });
        imageHtml = `
          <div style="margin:24px 0; text-align:center;">
            <img src="cid:promo_banner_cid" alt="CareWell Promotion" style="max-width:100%; max-height:360px; height:auto; border-radius:12px; box-shadow:0 8px 24px rgba(0,0,0,0.12); display:inline-block;" />
          </div>
        `;
      }
    }

    const formattedBodyHtml = safeMsg
      ? safeMsg.split(/\n+/).map(p => `<p style="margin:0 0 16px 0; line-height:1.75; font-size:16px; color:#334155;">${p}</p>`).join("")
      : "";

    const fullHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
    <title>${emailSubject}</title>
  </head>
  <body style="margin:0; padding:0; background:#0f0710; font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif; color:#1e293b;">
    <div style="max-width:680px; margin:30px auto; background:#ffffff; border-radius:20px; overflow:hidden; box-shadow:0 12px 40px rgba(0,0,0,0.25);">
      
      <!-- Brand Top Header -->
      <div style="background:linear-gradient(135deg, #7a2040 0%, #4a1228 100%); padding:32px 28px; text-align:center; color:#ffffff;">
        <div style="display:inline-block; font-size:11px; letter-spacing:2px; font-weight:800; text-transform:uppercase; color:#f9a8b8; margin-bottom:8px; background:rgba(255,255,255,0.12); padding:4px 14px; border-radius:999px;">CareWell Healthcare Announcement</div>
        <h1 style="margin:8px 0 4px; font-size:26px; font-weight:800; color:#ffffff; letter-spacing:-0.5px;">${emailHeading}</h1>
        <p style="margin:0; font-size:13px; color:rgba(255,255,255,0.75);">Care in Minutes &bull; Dedicated Home &amp; Clinical Nursing</p>
      </div>

      <!-- Main Body -->
      <div style="padding:32px 28px;">
        ${imageHtml}
        <div style="font-size:16px; line-height:1.75; color:#334155;">
          ${formattedBodyHtml}
        </div>

        ${ctaLabel && ctaUrl ? `
        <div style="margin-top:32px; text-align:center;">
          <a href="${ctaUrl}" style="display:inline-block; background:linear-gradient(135deg, #7a2040, #5c1a2e); color:#ffffff; font-weight:700; font-size:15px; text-decoration:none; padding:14px 32px; border-radius:12px; box-shadow:0 6px 20px rgba(122,32,64,0.35);">${ctaLabel}</a>
        </div>
        ` : ''}

        <!-- Footer Info -->
        <div style="margin-top:40px; padding-top:24px; border-top:1px solid #f1f5f9; text-align:center; font-size:12px; color:#94a3b8; line-height:1.6;">
          <p style="margin:0 0 4px 0; font-weight:600; color:#64748b;">CareWell Healthcare Services &bull; Patient Relations Hub</p>
          <p style="margin:0;">You are receiving this communication as a registered patient of CareWell Healthcare. For emergency care or 24/7 nursing assistance, contact your CareWell coordinator.</p>
        </div>
      </div>
    </div>
  </body>
</html>`;

    const results = [];
    for (const recipient of targetEmails) {
      try {
        const resMail = await sendMail({
          to: recipient,
          subject: emailSubject,
          html: fullHtml,
          text: safeMsg,
          attachments: attachments.length ? attachments : undefined,
        });
        results.push({ email: recipient, success: true, messageId: resMail.messageId, provider: resMail.provider });
      } catch (err) {
        console.error(`Failed to send promo email to ${recipient}:`, err.message);
        results.push({ email: recipient, success: false, error: err.message });
      }
    }

    const successCount = results.filter(r => r.success).length;
    return res.status(200).json({
      success: successCount > 0,
      total: targetEmails.length,
      sentCount: successCount,
      results,
      message: successCount > 0
        ? `Promotional email sent successfully to ${successCount} of ${targetEmails.length} recipient(s)!`
        : `Failed to deliver promotional email to recipients. Check email service credentials.`,
    });
  } catch (error) {
    console.error("send-promo-email error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to process promotional email.",
    });
  }
});

// Trigger Doctor Emergency Alert to Head Nurse / Head Admin
supportRouter.post("/emergency", async (req, res) => {
  try {
    const { doctorId, doctorName, clinicName, clinicAddress, phone, message } = req.body || {};
    const cleanName = typeof doctorName === "string" && doctorName.trim() ? doctorName.trim() : "Clinic Doctor";
    const cleanId = typeof doctorId === "string" ? doctorId.trim() : "";
    const msg =
      typeof message === "string" && message.trim()
        ? message.trim()
        : `${cleanName}${cleanId ? ` (${cleanId})` : ""} has triggered an Emergency Alert!`;

    const alert = await EmergencyAlert.create({
      doctorId: cleanId,
      doctorName: cleanName,
      clinicName: typeof clinicName === "string" ? clinicName.trim() : "",
      clinicAddress: typeof clinicAddress === "string" ? clinicAddress.trim() : "",
      phone: typeof phone === "string" ? phone.trim() : "",
      message: msg,
      isRead: false,
    });

    return res.status(201).json({
      success: true,
      alert,
      message: "Emergency alert sent to Head Nurse/Admin!",
    });
  } catch (error) {
    console.error("Emergency alert create error:", error);
    return res.status(500).json({ success: false, message: "Failed to send emergency alert." });
  }
});

// Get Doctor Emergency Alerts for Head Nurse / Head Admin
supportRouter.get("/emergency", async (req, res) => {
  try {
    const alerts = await EmergencyAlert.find().sort({ createdAt: -1 }).limit(40);
    return res.json({ success: true, alerts });
  } catch (error) {
    console.error("Emergency alerts fetch error:", error);
    return res.status(500).json({ success: false, message: "Failed to fetch emergency alerts." });
  }
});

// Mark all Emergency Alerts read
supportRouter.patch("/emergency/read-all", async (req, res) => {
  try {
    await EmergencyAlert.updateMany({ isRead: false }, { isRead: true, acknowledgedAt: new Date() });
    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to acknowledge alerts." });
  }
});

// Mark single Emergency Alert read
supportRouter.patch("/emergency/:id/read", async (req, res) => {
  try {
    const updated = await EmergencyAlert.findByIdAndUpdate(
      req.params.id,
      { isRead: true, acknowledgedAt: new Date() },
      { new: true }
    );
    if (!updated) return res.status(404).json({ success: false, message: "Alert not found." });
    return res.json({ success: true, alert: updated });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to mark alert read." });
  }
});

// Patient escalation: "Service Not Ended Now?" -> Emails CareWell support & raises SupportTicket
supportRouter.post("/service-not-ended", requireAuth, async (req, res) => {
  try {
    const { bookingId, note } = req.body || {};
    if (!bookingId) {
      return res.status(400).json({ ok: false, message: "Booking ID is required." });
    }

    const booking = await ServiceBooking.findOne({
      _id: bookingId,
      patientUserId: String(req.user._id),
    });
    if (!booking) {
      return res.status(404).json({ ok: false, message: "Booking not found." });
    }
    if (booking.status === "completed" || booking.status === "cancelled") {
      return res.status(400).json({ ok: false, message: `Booking is already ${booking.status}.` });
    }

    const patientUser = await User.findById(req.user._id).lean().catch(() => null);
    const pName = patientUser?.name || booking.patientName || "CareWell Patient";
    const pCode = patientUser?.patientCode || booking.patientCode || "";
    const pPhone = patientUser?.phone || booking.patientPhone || "";
    const pEmail = patientUser?.email || booking.patientEmail || "";

    const isDoctor = booking.bookingType === "doctor";
    const staffRole = isDoctor ? "doctor" : "nurse";
    const staffId = isDoctor ? (booking.doctorId || "") : (booking.nurseId || "");
    const staffName = isDoctor ? (booking.doctorName || "Assigned Doctor") : (booking.nurseName || "Assigned Nurse");
    const staffPhone = isDoctor ? (booking.doctorPhone || "") : (booking.nursePhone || "");
    const serviceAddress = booking.address || booking.addressText || "";
    const bookedTime = booking.preferredTime || booking.bookedTimeText || "";

    const ticketCode = `CW-TKT-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const cleanNote = typeof note === "string" ? note.trim().slice(0, 600) : "";
    const helpMessage = cleanNote
      ? `Patient reported Service Not Ended Now. Note: ${cleanNote}`
      : `Patient ${pName} (${pCode || "N/A"}) tapped "Service Not Ended Now?" while ${isDoctor ? "Doctor" : "Nurse"} requested visit completion.`;

    if (booking.status === "awaiting_completion_code") {
      booking.status = "treatment_started";
    }
    booking.completionCode = null;
    booking.completionRequestedAt = null;
    booking.helpTicketRaised = true;
    booking.helpTicketCode = ticketCode;
    await booking.save();

    let emailSent = false;
    const supportInbox = "pixelforgemumbai@gmail.com";
    const nowTime = new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

    try {
      await sendMail({
        to: supportInbox,
        subject: `[URGENT HELP TICKET #${ticketCode}] Service Not Ended Now — ${pName}`,
        html: `
          <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 640px; margin: 0 auto; background: #0f172a; color: #f8fafc; border-radius: 16px; overflow: hidden; border: 1px solid #1e293b;">
            <div style="background: linear-gradient(135deg, #dc2626, #b91c1c); padding: 22px 26px;">
              <h2 style="margin: 0; font-size: 19px; color: #ffffff;">🚨 Patient Help Request — Service Not Ended Now</h2>
              <p style="margin: 6px 0 0; font-size: 13px; color: #fee2e2;">Ticket #${escapeHtml(ticketCode)} &bull; Booking ${escapeHtml(booking.bookingCode || String(booking._id))} &bull; ${escapeHtml(nowTime)}</p>
            </div>
            <div style="padding: 24px 26px; font-size: 14px; line-height: 1.65;">
              <p style="margin: 0 0 14px; color: #fecaca; font-weight: 600;">
                This user wants help because their service has NOT ended yet, even though completion was triggered.
              </p>
              <table style="width: 100%; border-collapse: collapse; background: #1e293b; border-radius: 10px; overflow: hidden;">
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Patient Name</td><td style="padding: 8px 12px; font-weight: 700;">${escapeHtml(pName)}</td></tr>
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Patient Unique ID</td><td style="padding: 8px 12px; font-weight: 700; color: #93c5fd;">${escapeHtml(pCode || "—")}</td></tr>
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Patient Phone / Email</td><td style="padding: 8px 12px;">${escapeHtml(pPhone || "—")} / ${escapeHtml(pEmail || "—")}</td></tr>
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Service Booked</td><td style="padding: 8px 12px; font-weight: 700;">${escapeHtml(booking.serviceName || "Healthcare Service")} (&#8377;${Number(booking.price || 0)})</td></tr>
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Booking Type & Code</td><td style="padding: 8px 12px;">${escapeHtml(isDoctor ? "Doctor Home Visit" : "Nurse Home Service")} &bull; ${escapeHtml(booking.bookingCode || "—")}</td></tr>
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Assigned ${isDoctor ? "Doctor" : "Nurse"}</td><td style="padding: 8px 12px; font-weight: 700;">${escapeHtml(staffName)} (${escapeHtml(staffId || "—")}) &bull; ${escapeHtml(staffPhone || "—")}</td></tr>
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Service Address</td><td style="padding: 8px 12px;">${escapeHtml(serviceAddress || "—")}</td></tr>
                <tr><td style="padding: 8px 12px; color: #94a3b8;">Booked Time</td><td style="padding: 8px 12px;">${escapeHtml(bookedTime || "—")}</td></tr>
                ${cleanNote ? `<tr><td style="padding: 8px 12px; color: #94a3b8;">Patient Note</td><td style="padding: 8px 12px; color: #fde68a;">${escapeHtml(cleanNote)}</td></tr>` : ""}
              </table>
            </div>
          </div>
        `,
        text: `URGENT HELP TICKET ${ticketCode}\nUser ${pName} (${pCode}) wants help: Service Not Ended Now.\nBooking: ${booking.bookingCode} (${booking.serviceName}, Rs.${booking.price})\nStaff (${staffRole}): ${staffName} (${staffId}) ${staffPhone}\nPhone: ${pPhone} | Email: ${pEmail}\nAddress: ${serviceAddress}`,
      });
      emailSent = true;
    } catch (mailErr) {
      console.error("Service-not-ended support email failed:", mailErr);
    }

    const ticket = await SupportTicket.create({
      ticketCode,
      issueType: "SERVICE_NOT_ENDED",
      status: "Open",
      bookingId: booking._id,
      bookingCode: booking.bookingCode || "",
      bookingType: staffRole,
      patientUserId: req.user._id,
      patientCode: pCode,
      patientName: pName,
      patientPhone: pPhone,
      patientEmail: pEmail,
      serviceName: booking.serviceName || "",
      servicePrice: Number(booking.price || 0),
      serviceAddress,
      bookedTime,
      staffRole,
      staffId,
      staffName,
      staffPhone,
      subject: "Service Not Ended Now — Patient Help Request",
      message: helpMessage,
      emailSent,
    });

    try {
      const bookingsMod = require("./bookings");
      if (typeof bookingsMod.broadcastBookingEvent === "function") {
        const bookingObj = typeof bookingsMod.formatPatientBooking === "function"
          ? bookingsMod.formatPatientBooking(booking)
          : booking.toObject();
        bookingsMod.broadcastBookingEvent("support_ticket_raised", { ticket, booking: bookingObj });
        bookingsMod.broadcastBookingEvent("booking_update", { booking: bookingObj });
      }
    } catch (_) {}

    return res.json({
      ok: true,
      message: `Help ticket #${ticketCode} raised and CareWell support has been notified.`,
      ticket,
      booking,
    });
  } catch (error) {
    console.error("Service-not-ended ticket error:", error);
    return res.status(500).json({ ok: false, message: "Could not raise support ticket right now." });
  }
});

// Get all Support Tickets (Head Nurse / Head Admin portal)
supportRouter.get("/tickets", async (req, res) => {
  try {
    const statusFilter = String(req.query.status || "").trim();
    const query = {};
    if (statusFilter && statusFilter !== "all" && ["Open", "In Review", "Resolved"].includes(statusFilter)) {
      query.status = statusFilter;
    }
    const [tickets, openCount, reviewCount, resolvedCount] = await Promise.all([
      SupportTicket.find(query).sort({ createdAt: -1 }).limit(150).lean(),
      SupportTicket.countDocuments({ status: "Open" }),
      SupportTicket.countDocuments({ status: "In Review" }),
      SupportTicket.countDocuments({ status: "Resolved" }),
    ]);
    return res.json({
      ok: true,
      tickets,
      counts: {
        open: openCount,
        inReview: reviewCount,
        resolved: resolvedCount,
        total: openCount + reviewCount + resolvedCount,
      },
    });
  } catch (error) {
    console.error("Fetch support tickets error:", error);
    return res.status(500).json({ ok: false, message: "Failed to load support tickets." });
  }
});

// Update Support Ticket status / admin note
supportRouter.patch("/tickets/:id", async (req, res) => {
  try {
    const { status, adminNote } = req.body || {};
    const update = {};
    if (status && ["Open", "In Review", "Resolved"].includes(status)) {
      update.status = status;
      update.resolvedAt = status === "Resolved" ? new Date() : null;
    }
    if (typeof adminNote === "string") {
      update.adminNote = adminNote.trim().slice(0, 600);
    }
    const ticket = await SupportTicket.findByIdAndUpdate(req.params.id, { $set: update }, { new: true });
    if (!ticket) {
      return res.status(404).json({ ok: false, message: "Support ticket not found." });
    }
    return res.json({ ok: true, ticket });
  } catch (error) {
    console.error("Update support ticket error:", error);
    return res.status(500).json({ ok: false, message: "Failed to update ticket." });
  }
});

// ── PROPRIETOR HOSPITAL-WIDE EMERGENCY SIREN BROADCAST (ALL DOCTORS & NURSES) ──
supportRouter.get("/siren/active", async (req, res) => {
  try {
    const active = await GlobalSirenAlert.findOne({ active: true }).sort({ triggeredAt: -1 }).lean();
    return res.json({
      ok: true,
      active: Boolean(active),
      alert: active
        ? {
            alertId: active.alertId,
            active: true,
            codeLabel: active.codeLabel || "CODE RED",
            note: active.note || "",
            language: active.language || "en",
            triggeredBy: active.triggeredBy || "Proprietor — Seema Prajapati",
            triggeredAt: active.triggeredAt || active.createdAt,
          }
        : null,
    });
  } catch (error) {
    console.error("Siren active fetch error:", error);
    return res.status(500).json({ ok: false, message: "Failed to check emergency siren status." });
  }
});

supportRouter.post("/siren/trigger", async (req, res) => {
  try {
    const rawNote = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 2000) : "";
    const note =
      rawNote ||
      "Attention All Clinical Staff: High Alert Emergency Protocol has been initiated. All registered doctors and nurses must report to active standby immediately.";
    const codeLabel = typeof req.body?.codeLabel === "string" && req.body.codeLabel.trim()
      ? req.body.codeLabel.trim().slice(0, 60)
      : "CODE RED";
    const lang = ["en", "hi", "mr"].includes(req.body?.language) ? req.body.language : "en";
    const reuseActive = Boolean(req.body?.updateNoteOnly);

    let alertDoc = null;
    if (reuseActive) {
      alertDoc = await GlobalSirenAlert.findOne({ active: true }).sort({ triggeredAt: -1 });
    }

    if (alertDoc) {
      alertDoc.note = note;
      alertDoc.codeLabel = codeLabel;
      alertDoc.language = lang;
      alertDoc.alertId = `SRN-${Date.now()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      alertDoc.triggeredAt = new Date();
      await alertDoc.save();
    } else {
      await GlobalSirenAlert.updateMany({ active: true }, { $set: { active: false, stoppedAt: new Date() } });
      const alertId = `SRN-${Date.now()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      alertDoc = await GlobalSirenAlert.create({
        alertId,
        active: true,
        codeLabel,
        note,
        language: lang,
        triggeredBy: "Proprietor — Seema Prajapati",
        triggeredAt: new Date(),
      });
    }

    const payload = {
      active: true,
      alert: {
        alertId: alertDoc.alertId,
        active: true,
        codeLabel: alertDoc.codeLabel,
        note: alertDoc.note,
        language: alertDoc.language,
        triggeredBy: alertDoc.triggeredBy,
        triggeredAt: alertDoc.triggeredAt,
      },
    };

    // Broadcast live to ALL doctors and nurses (and any connected dashboard)
    broadcastEvent("emergency_siren_updated", payload, (c) => c.role === "doctor" || c.role === "nurse");

    return res.status(201).json({
      ok: true,
      ...payload,
      message: "Emergency siren broadcast sent to all doctors and nurses!",
    });
  } catch (error) {
    console.error("Siren trigger error:", error);
    return res.status(500).json({ ok: false, message: "Failed to trigger emergency siren." });
  }
});

supportRouter.post("/siren/stop", async (req, res) => {
  try {
    await GlobalSirenAlert.updateMany(
      { active: true },
      { $set: { active: false, stoppedAt: new Date() } }
    );
    const payload = { active: false, alert: null, stoppedAt: new Date().toISOString() };
    broadcastEvent("emergency_siren_updated", payload, (c) => c.role === "doctor" || c.role === "nurse");
    return res.json({
      ok: true,
      ...payload,
      message: "Emergency siren deactivated across all doctor and nurse portals.",
    });
  } catch (error) {
    console.error("Siren stop error:", error);
    return res.status(500).json({ ok: false, message: "Failed to stop emergency siren." });
  }
});

module.exports = { supportRouter };
