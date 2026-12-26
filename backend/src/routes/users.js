const express = require("express");
const { requireAuth } = require("../middleware/requireAuth");
const { patchRegistration, getMe, getStatus, checkUsernameAvailability } = require("../controllers/usersController");
const { sendPatientEmailOtp, verifyPatientEmailOtp } = require("../controllers/patientOtpController");

const usersRouter = express.Router();

usersRouter.get("/check-username", requireAuth, checkUsernameAvailability);
usersRouter.get("/me", requireAuth, getMe);
usersRouter.get("/me/status", requireAuth, getStatus);
usersRouter.patch("/me/registration", requireAuth, patchRegistration);
usersRouter.post("/me/email/send-otp", requireAuth, sendPatientEmailOtp);
usersRouter.post("/me/email/verify-otp", requireAuth, verifyPatientEmailOtp);

module.exports = { usersRouter };
