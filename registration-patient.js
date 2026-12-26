(() => {
  const TOTAL_STEPS = 6;
  const ALLOWED_DOC_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);
  const MAX_DOC_BYTES = 5 * 1024 * 1024;
  const MAX_DOCS = 5;

  const state = {
    currentStep: 1,
    highestReachedStep: 1,
    isSubmitting: false,
    profile: {},
    usernameCheckTimer: null,
    usernameAvailable: null,
    authLock: {
      phoneLocked: false,
      lockedPhone: "",
      emailLocked: false,
      lockedEmail: "",
      emailVerified: false,
      verifiedEmail: "",
    },
    form: {
      accountCredentials: {
        username: "",
        password: "",
        confirmPassword: "",
      },
      personalInformation: {
        fullName: "",
        dateOfBirth: "",
        gender: "",
        preferredLanguage: "",
        profilePhoto: "",
      },
      contactInformation: {
        phoneNumber: "",
        email: "",
        alternateContactNumber: "",
        emailVerified: false,
        phoneVerified: false,
      },
      addressInformation: {
        selectionMethod: "",
        houseNo: "",
        buildingName: "",
        streetArea: "",
        landmark: "",
        city: "",
        state: "",
        pinCode: "",
        formattedAddress: "",
        addressType: "Home",
        deliveryInstructions: "",
        latitude: "",
        longitude: "",
      },
      emergencyContact: {
        name: "",
        relationship: "",
        phoneNumber: "",
        alternatePhoneNumber: "",
      },
      healthcarePreferences: {
        conditions: [],
        otherConditionDetail: "",
        allergies: [],
        allergyDetails: "",
        medications: [],
        mobilityStatus: "",
        medicalNotes: "",
        documents: [],
      },
    },
    otpCooldownSeconds: 0,
    otpTimerId: null,
    map: {
      instance: null,
      marker: null,
      lat: 18.5204,
      lon: 73.8567,
      searchTimer: null,
    },
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function sanitizeDigits(val, maxLen) {
    return String(val || "").replace(/\D/g, "").slice(0, maxLen || 10);
  }

  function isValidEmail(val) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val || "").trim());
  }

  function isValidPhone(val) {
    return /^\d{10}$/.test(String(val || "").trim());
  }

  function isValidPin(val) {
    return /^\d{6}$/.test(String(val || "").trim());
  }

  function getTodayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function getApiHosts() {
    if (Array.isArray(window.CAREWELL_API_BASE_URLS) && window.CAREWELL_API_BASE_URLS.length) {
      return window.CAREWELL_API_BASE_URLS;
    }
    return [window.CAREWELL_API_BASE_URL || "http://127.0.0.1:3000", "http://localhost:3000"];
  }

  function getSessionToken() {
    return sessionStorage.getItem("carewellSessionToken") || localStorage.getItem("carewellSessionToken") || "";
  }

  function clearStoredSession() {
    sessionStorage.removeItem("carewellSessionToken");
    sessionStorage.removeItem("userProfile");
    localStorage.removeItem("carewellSessionToken");
    localStorage.removeItem("userProfile");
  }

  function handleUnauthenticatedSession() {
    clearStoredSession();
    showGlobalAlert("Your session expired or was reset. Redirecting to CareWell sign-in...", "error");
    setTimeout(() => {
      window.location.replace("onboarding-screen-7.html");
    }, 1100);
  }

  async function apiRequest(path, options = {}) {
    const token = getSessionToken();
    const headers = Object.assign(
      { Accept: "application/json" },
      options.body ? { "Content-Type": "application/json" } : {},
      token ? { "x-carewell-session": token } : {},
      options.headers || {}
    );

    const hosts = getApiHosts();
    let lastError = null;

    for (const base of hosts) {
      try {
        const res = await fetch(`${String(base).replace(/\/$/, "")}${path}`, {
          method: options.method || "GET",
          credentials: "include",
          headers,
          body: options.body ? JSON.stringify(options.body) : undefined,
          cache: "no-store",
        });

        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(payload.message || `Request failed (${res.status})`);
          err.status = res.status;
          err.code = payload.code || "";
          err.payload = payload;
          if (res.status === 401) {
            handleUnauthenticatedSession();
            throw err;
          }
          if ([404, 502, 503, 504].includes(res.status) && base !== hosts[hosts.length - 1]) {
            lastError = err;
            continue;
          }
          throw err;
        }
        return payload;
      } catch (err) {
        if (err && typeof err.status === "number" && ![404, 502, 503, 504].includes(err.status)) {
          throw err;
        }
        lastError = err;
      }
    }

    throw lastError || new Error("Unable to reach CareWell server. Please check your connection.");
  }

  function showGlobalAlert(message, type = "info") {
    const el = byId("globalAlert");
    if (!el) return;
    if (!message) {
      el.className = "global-alert";
      el.textContent = "";
      return;
    }
    el.className = `global-alert show ${type}`;
    el.textContent = message;
  }

  function clearFieldErrors(rootSelector) {
    const root = rootSelector ? document.querySelector(rootSelector) : document;
    if (!root) return;
    root.querySelectorAll(".field.has-error").forEach((f) => f.classList.remove("has-error"));
    root.querySelectorAll(".field-error").forEach((e) => {
      if (e.closest("#stepCard" + state.currentStep) || !rootSelector) {
        e.textContent = "";
      }
    });
  }

  function setFieldError(fieldId, errorId, message) {
    const field = fieldId ? byId(fieldId) : null;
    const err = errorId ? byId(errorId) : null;
    if (field) {
      if (message) field.classList.add("has-error");
      else field.classList.remove("has-error");
    }
    if (err) {
      err.textContent = message || "";
      if (!field && message) {
        err.style.display = "block";
      } else if (!field) {
        err.style.display = "";
      }
    }
  }

  function setCurrentStep(step, shouldScroll = true) {
    const nextStep = Math.min(TOTAL_STEPS, Math.max(1, Number(step) || 1));
    state.currentStep = nextStep;
    if (nextStep > state.highestReachedStep) {
      state.highestReachedStep = nextStep;
    }

    document.querySelectorAll(".step-card").forEach((card) => {
      const cardStep = Number(card.getAttribute("data-step-card"));
      card.classList.toggle("active", cardStep === nextStep);
    });

    document.querySelectorAll("#stepperTrack .step-pill").forEach((pill) => {
      const s = Number(pill.getAttribute("data-step"));
      pill.classList.remove("active", "done", "clickable");
      if (s === nextStep) {
        pill.classList.add("active");
      } else if (s < nextStep || s <= state.highestReachedStep) {
        pill.classList.add(s < nextStep ? "done" : "clickable", "clickable");
      }
      const numEl = pill.querySelector(".step-num");
      if (numEl) {
        numEl.textContent = s < nextStep ? "\u2713" : String(s);
      }
    });

    byId("stepCounterBadge").textContent = `Step ${nextStep} of ${TOTAL_STEPS}`;
    byId("prevStepBtn").classList.toggle("hidden", nextStep === 1);
    byId("nextBtnLabel").textContent = nextStep === TOTAL_STEPS ? "Complete Registration" : "Continue";

    if (nextStep === 4 && state.form.addressInformation.selectionMethod === "map") {
      setTimeout(() => ensureLeafletMap(), 80);
    }

    if (shouldScroll) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  /* ── STEP 1: ACCOUNT CREDENTIALS (USERNAME & PASSWORD) ───────────────── */
  function checkUsernameSyntax(val) {
    if (!val || val.length < 4 || val.length > 24) return false;
    if (!/^[a-z0-9][a-z0-9._]{2,22}[a-z0-9]$/.test(val)) return false;
    if (val.includes("..") || val.includes("__") || val.includes("._") || val.includes("_.")) return false;
    return true;
  }

  function setUsernameStatus(msg, cls) {
    const el = byId("usernameStatusPill");
    if (!el) return;
    el.className = `username-status-pill ${cls || ""}`;
    el.textContent = msg || "";
  }

  function scheduleUsernameCheck() {
    clearTimeout(state.usernameCheckTimer);
    const val = byId("accountUsername").value.trim().toLowerCase().replace(/[^a-z0-9._]/g, "");
    byId("accountUsername").value = val;
    setFieldError("fieldUsername", "usernameError", "");

    if (!val) {
      state.usernameAvailable = null;
      setUsernameStatus("", "");
      return;
    }
    if (!checkUsernameSyntax(val)) {
      state.usernameAvailable = false;
      setUsernameStatus("4-24 lowercase letters, numbers, dots or underscores (no consecutive separators).", "bad");
      return;
    }
    if (state.profile.username && val === String(state.profile.username).toLowerCase()) {
      state.usernameAvailable = true;
      setUsernameStatus(`@${val} is verified as your username \u2713`, "ok");
      return;
    }

    state.usernameAvailable = null;
    setUsernameStatus("Checking username availability...", "checking");
    state.usernameCheckTimer = setTimeout(async () => {
      try {
        const res = await apiRequest(`/api/users/check-username?username=${encodeURIComponent(val)}`);
        if (byId("accountUsername").value.trim().toLowerCase() !== val) return;
        state.usernameAvailable = Boolean(res.available);
        setUsernameStatus(res.message || (res.available ? `@${val} is available \u2713` : "Username unavailable"), res.available ? "ok" : "bad");
      } catch {
        setUsernameStatus("Will verify username when continuing.", "checking");
      }
    }, 320);
  }

  function evaluatePasswordRules(pw) {
    const checks = {
      len: pw.length >= 8 && pw.length <= 64 && !/\s/.test(pw),
      upper: /[A-Z]/.test(pw),
      lower: /[a-z]/.test(pw),
      num: /[0-9]/.test(pw),
      special: /[^A-Za-z0-9\s]/.test(pw),
    };
    const score = Object.values(checks).filter(Boolean).length;

    const map = [
      ["ruleLen", checks.len],
      ["ruleUpper", checks.upper],
      ["ruleLower", checks.lower],
      ["ruleNum", checks.num],
      ["ruleSpecial", checks.special],
    ];
    map.forEach(([id, met]) => {
      const item = byId(id);
      if (!item) return;
      item.classList.toggle("met", met);
      const dot = item.querySelector(".pw-rule-dot");
      if (dot) dot.textContent = met ? "\u2713" : "\u2022";
    });

    const level = score <= 1 ? 1 : score <= 3 ? 2 : score === 4 ? 3 : 4;
    for (let i = 1; i <= 4; i++) {
      const seg = byId(`pwSeg${i}`);
      if (!seg) continue;
      seg.className = "strength-seg";
      if (pw.length > 0 && i <= level) seg.classList.add(`active-${level}`);
    }

    const lbl = byId("passwordStrengthLabel");
    if (lbl) {
      if (!pw) {
        lbl.textContent = state.profile.hasPassword ? "Password already set (leave blank to keep)" : "Enter a strong password";
      } else {
        lbl.textContent = level === 4 ? "Strong password \u2713" : level === 3 ? "Good — add 1 more requirement" : level === 2 ? "Fair password" : "Weak password";
      }
    }
    return { checks, allMet: score === 5 };
  }

  function updateConfirmMatchLabel() {
    const pw = byId("accountPassword").value;
    const cf = byId("accountConfirmPassword").value;
    const el = byId("confirmMatchLabel");
    if (!el) return;
    if (!cf) {
      el.textContent = "";
      return;
    }
    if (pw === cf) {
      el.textContent = "Passwords match \u2713";
      el.style.color = "#15803d";
    } else {
      el.textContent = "Does not match";
      el.style.color = "#dc2626";
    }
  }

  function syncAccountStepFromDom() {
    const username = byId("accountUsername").value.trim().toLowerCase();
    byId("accountUsername").value = username;
    state.form.accountCredentials.username = username;
    state.form.accountCredentials.password = byId("accountPassword").value;
    state.form.accountCredentials.confirmPassword = byId("accountConfirmPassword").value;
    return state.form.accountCredentials;
  }

  function validateAccountStep() {
    clearFieldErrors("#stepCard1");
    const creds = syncAccountStepFromDom();
    let valid = true;

    if (!checkUsernameSyntax(creds.username)) {
      setFieldError("fieldUsername", "usernameError", "Username must be 4-24 lowercase characters (letters, numbers, dots, underscores).");
      valid = false;
    } else if (state.usernameAvailable === false) {
      setFieldError("fieldUsername", "usernameError", "This username is already taken. Please choose another.");
      valid = false;
    }

    const mustProvidePassword = !state.profile.hasPassword || Boolean(creds.password) || Boolean(creds.confirmPassword);
    if (mustProvidePassword) {
      const { allMet } = evaluatePasswordRules(creds.password);
      if (!creds.password) {
        setFieldError("fieldPassword", "passwordError", "Please create a strong password.");
        valid = false;
      } else if (!allMet) {
        setFieldError("fieldPassword", "passwordError", "Password must satisfy all security constraints above.");
        valid = false;
      }
      if (creds.confirmPassword !== creds.password) {
        setFieldError("fieldConfirmPassword", "confirmPasswordError", "Confirm password does not match.");
        valid = false;
      }
    }

    return valid;
  }

  /* ── STEP 2: PERSONAL DETAILS ────────────────────────────────────────── */
  function updateAgePreview() {
    const val = byId("dateOfBirth").value;
    const tag = byId("agePreviewTag");
    if (!val) {
      tag.textContent = "";
      return;
    }
    const dob = new Date(val);
    const today = new Date();
    if (Number.isNaN(dob.getTime()) || dob > today) {
      tag.textContent = "";
      return;
    }
    let age = today.getFullYear() - dob.getFullYear();
    const mDiff = today.getMonth() - dob.getMonth();
    if (mDiff < 0 || (mDiff === 0 && today.getDate() < dob.getDate())) {
      age -= 1;
    }
    tag.textContent = age >= 0 && age <= 125 ? `${age} yrs` : "";
  }

  function renderProfilePhotoPreview() {
    const photo = state.form.personalInformation.profilePhoto;
    const wrap = byId("avatarPreview");
    const removeBtn = byId("removePhotoBtn");
    if (photo) {
      wrap.innerHTML = `<img src="${photo}" alt="Profile preview" />`;
      removeBtn.classList.remove("hidden");
    } else {
      wrap.innerHTML = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
      removeBtn.classList.add("hidden");
    }
  }

  function compressImageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 480;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.onerror = () => reject(new Error("Could not read selected image."));
        img.src = reader.result;
      };
      reader.onerror = () => reject(new Error("Could not load selected image."));
      reader.readAsDataURL(file);
    });
  }

  function syncStep1FromDom() {
    state.form.personalInformation.fullName = byId("fullName").value.trim();
    state.form.personalInformation.dateOfBirth = byId("dateOfBirth").value;
    return state.form.personalInformation;
  }

  function validateStep1() {
    clearFieldErrors("#stepCard2");
    const data = syncStep1FromDom();
    let valid = true;

    if (!data.fullName || data.fullName.length < 2) {
      setFieldError("fieldFullName", "fullNameError", "Please enter your full name.");
      valid = false;
    }

    const todayStr = getTodayIso();
    if (!data.dateOfBirth) {
      setFieldError("fieldDob", "dateOfBirthError", "Please select your date of birth.");
      valid = false;
    } else {
      const parsed = new Date(data.dateOfBirth);
      if (Number.isNaN(parsed.getTime()) || data.dateOfBirth > todayStr || parsed.getFullYear() < 1900) {
        setFieldError("fieldDob", "dateOfBirthError", "Date of birth must be a valid past or present date.");
        valid = false;
      }
    }

    if (!data.gender) {
      setFieldError("fieldGender", "genderError", "Please select your gender.");
      valid = false;
    }

    if (!data.preferredLanguage) {
      setFieldError("fieldLanguage", "languageError", "Please choose your preferred language.");
      valid = false;
    }

    return valid;
  }

  /* ── STEP 2: CONTACT DETAILS & REAL EMAIL OTP ────────────────────────── */
  function renderContactLocksAndBadges() {
    const mobileEl = byId("mobileNumber");
    const emailEl = byId("emailAddress");
    const sendBtn = byId("sendEmailOtpBtn");
    const otpPanel = byId("emailOtpPanel");

    const { phoneLocked, lockedPhone, emailLocked, lockedEmail, emailVerified, verifiedEmail } = state.authLock;

    if (phoneLocked && lockedPhone) {
      mobileEl.value = lockedPhone;
      mobileEl.readOnly = true;
      mobileEl.classList.add("locked-input");
      byId("mobileVerifiedBadge").classList.remove("hidden");
      byId("mobileLockPill").classList.remove("hidden");
      byId("mobileLockedHint").classList.remove("hidden");
      state.form.contactInformation.phoneNumber = lockedPhone;
      state.form.contactInformation.phoneVerified = true;
    } else {
      mobileEl.readOnly = false;
      mobileEl.classList.remove("locked-input");
      byId("mobileVerifiedBadge").classList.add("hidden");
      byId("mobileLockPill").classList.add("hidden");
      byId("mobileLockedHint").classList.add("hidden");
    }

    const currentEmail = (emailEl.value || state.form.contactInformation.email || "").trim().toLowerCase();

    if (emailLocked && lockedEmail) {
      emailEl.value = lockedEmail;
      emailEl.readOnly = true;
      emailEl.classList.add("locked-input");
      byId("emailVerifiedBadge").classList.remove("hidden");
      byId("emailLockPill").classList.remove("hidden");
      byId("emailLockedHint").classList.remove("hidden");
      sendBtn.classList.add("hidden");
      otpPanel.classList.remove("show");
      state.form.contactInformation.email = lockedEmail;
      state.form.contactInformation.emailVerified = true;
    } else {
      emailEl.readOnly = false;
      emailEl.classList.remove("locked-input");
      byId("emailLockedHint").classList.add("hidden");
      byId("emailLockPill").classList.add("hidden");

      const matchesVerified = Boolean(emailVerified && verifiedEmail && currentEmail === verifiedEmail);
      state.form.contactInformation.emailVerified = matchesVerified;
      byId("emailVerifiedBadge").classList.toggle("hidden", !matchesVerified);
      sendBtn.classList.toggle("hidden", matchesVerified);
      if (matchesVerified) {
        otpPanel.classList.remove("show");
      }
    }
  }

  function setOtpFeedback(message, type = "info") {
    const el = byId("otpFeedback");
    if (!message) {
      el.className = "otp-feedback";
      el.textContent = "";
      return;
    }
    el.className = `otp-feedback show ${type}`;
    el.textContent = message;
  }

  function startOtpCooldown(seconds) {
    if (state.otpTimerId) {
      clearInterval(state.otpTimerId);
      state.otpTimerId = null;
    }
    state.otpCooldownSeconds = Math.max(0, Number(seconds) || 0);
    const resendBtn = byId("resendOtpBtn");
    const label = byId("otpCooldownLabel");

    const tick = () => {
      if (state.otpCooldownSeconds <= 0) {
        clearInterval(state.otpTimerId);
        state.otpTimerId = null;
        resendBtn.disabled = false;
        resendBtn.textContent = "Resend Code";
        label.textContent = "";
        return;
      }
      resendBtn.disabled = true;
      resendBtn.textContent = `Resend in ${state.otpCooldownSeconds}s`;
      label.textContent = "Wait before resending";
      state.otpCooldownSeconds -= 1;
    };

    tick();
    if (state.otpCooldownSeconds > 0) {
      state.otpTimerId = setInterval(tick, 1000);
    }
  }

  async function handleSendEmailOtp() {
    clearFieldErrors("#stepCard3");
    setOtpFeedback("");
    const email = byId("emailAddress").value.trim().toLowerCase();
    if (!isValidEmail(email)) {
      setFieldError("fieldEmail", "emailAddressError", "Please enter a valid email address before verifying.");
      return;
    }

    const sendBtn = byId("sendEmailOtpBtn");
    const resendBtn = byId("resendOtpBtn");
    sendBtn.disabled = true;
    sendBtn.textContent = "Sending...";
    resendBtn.disabled = true;

    try {
      const res = await apiRequest("/api/users/me/email/send-otp", {
        method: "POST",
        body: { email },
      });

      if (res.alreadyVerified) {
        state.authLock.emailVerified = true;
        state.authLock.verifiedEmail = email;
        state.form.contactInformation.email = email;
        renderContactLocksAndBadges();
        showGlobalAlert("Your email address is verified.", "success");
        return;
      }

      byId("emailOtpPanel").classList.add("show");
      byId("otpSentToText").textContent = `Enter the 6-digit code sent to ${email}`;
      byId("emailOtpInput").value = "";
      byId("emailOtpInput").focus();
      setOtpFeedback("Verification code sent to your inbox.", "info");
      startOtpCooldown(res.cooldownSeconds || 45);
    } catch (err) {
      if (err.code === "OTP_COOLDOWN" && err.payload?.retryAfterSeconds) {
        byId("emailOtpPanel").classList.add("show");
        startOtpCooldown(err.payload.retryAfterSeconds);
        setOtpFeedback(err.message, "error");
      } else {
        setFieldError("fieldEmail", "emailAddressError", err.message || "Unable to send OTP.");
      }
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = "Verify Email";
      if (state.otpCooldownSeconds <= 0) {
        resendBtn.disabled = false;
      }
    }
  }

  async function handleVerifyEmailOtp() {
    setOtpFeedback("");
    const email = byId("emailAddress").value.trim().toLowerCase();
    const otp = sanitizeDigits(byId("emailOtpInput").value, 6);
    byId("emailOtpInput").value = otp;

    if (!isValidEmail(email)) {
      setFieldError("fieldEmail", "emailAddressError", "Please enter a valid email address.");
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      setOtpFeedback("Please enter the 6-digit verification code.", "error");
      return;
    }

    const btn = byId("verifyEmailOtpBtn");
    btn.disabled = true;
    btn.textContent = "Verifying...";

    try {
      const res = await apiRequest("/api/users/me/email/verify-otp", {
        method: "POST",
        body: { email, otp },
      });

      state.authLock.emailVerified = true;
      state.authLock.verifiedEmail = email;
      state.form.contactInformation.email = email;
      state.form.contactInformation.emailVerified = true;
      if (res.profile) {
        state.profile = res.profile;
      }
      if (state.otpTimerId) {
        clearInterval(state.otpTimerId);
        state.otpTimerId = null;
      }
      renderContactLocksAndBadges();
      showGlobalAlert("Email address verified successfully!", "success");
    } catch (err) {
      setOtpFeedback(err.message || "Invalid or expired verification code.", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Verify Code";
    }
  }

  function syncStep2FromDom() {
    const mobile = state.authLock.phoneLocked
      ? state.authLock.lockedPhone
      : sanitizeDigits(byId("mobileNumber").value, 10);
    const email = (state.authLock.emailLocked
      ? state.authLock.lockedEmail
      : byId("emailAddress").value
    ).trim().toLowerCase();
    const alt = sanitizeDigits(byId("alternateContactNumber").value, 10);

    byId("mobileNumber").value = mobile;
    byId("alternateContactNumber").value = alt;

    state.form.contactInformation.phoneNumber = mobile;
    state.form.contactInformation.email = email;
    state.form.contactInformation.alternateContactNumber = alt;
    state.form.contactInformation.emailVerified = Boolean(
      state.authLock.emailLocked ||
      (state.authLock.emailVerified && state.authLock.verifiedEmail === email)
    );
    return state.form.contactInformation;
  }

  function validateStep2() {
    clearFieldErrors("#stepCard3");
    const data = syncStep2FromDom();
    let valid = true;

    if (!isValidPhone(data.phoneNumber)) {
      setFieldError("fieldMobile", "mobileNumberError", "Please enter a valid 10-digit mobile number.");
      valid = false;
    }

    if (!isValidEmail(data.email)) {
      setFieldError("fieldEmail", "emailAddressError", "Please enter a valid email address.");
      valid = false;
    } else if (!data.emailVerified) {
      setFieldError("fieldEmail", "emailAddressError", "Please verify your email address via OTP before continuing.");
      valid = false;
    }

    if (data.alternateContactNumber && !isValidPhone(data.alternateContactNumber)) {
      setFieldError("fieldAltContact", "alternateContactNumberError", "Alternate contact number must be 10 digits.");
      valid = false;
    } else if (data.alternateContactNumber && data.alternateContactNumber === data.phoneNumber) {
      setFieldError("fieldAltContact", "alternateContactNumberError", "Alternate number should differ from primary mobile number.");
      valid = false;
    }

    return valid;
  }

  /* ── STEP 3: ADDRESS DETAILS (MAP / MANUAL / GPS) ─────────────────────── */
  function setAddressMode(mode, triggerAction = true) {
    state.form.addressInformation.selectionMethod = mode;
    setFieldError(null, "addressModeError", "");

    document.querySelectorAll("#addressModeGrid .address-mode-card").forEach((card) => {
      card.classList.toggle("active", card.getAttribute("data-address-mode") === mode);
    });

    byId("mapWorkspace").classList.toggle("show", mode === "map");
    byId("gpsWorkspace").classList.toggle("show", mode === "gps");

    if (mode === "manual") {
      byId("addressFieldsPanel").classList.remove("hidden");
    } else if (state.form.addressInformation.city || state.form.addressInformation.formattedAddress) {
      byId("addressFieldsPanel").classList.remove("hidden");
    }

    if (mode === "map") {
      setTimeout(() => ensureLeafletMap(), 60);
    } else if (mode === "gps" && triggerAction) {
      triggerGetMyLocation();
    }
  }

  function updateAddressReviewCard(sourceLabel) {
    const house = byId("houseNo").value.trim();
    const building = byId("buildingName").value.trim();
    const street = byId("streetArea").value.trim();
    const landmark = byId("landmark").value.trim();
    const city = byId("city").value.trim();
    const stateName = byId("stateName").value.trim();
    const pin = byId("pinCode").value.trim();

    const parts = [house, building, street, landmark ? `Near ${landmark}` : "", city, stateName, pin]
      .filter(Boolean);
    const composed = parts.join(", ") || state.form.addressInformation.formattedAddress;
    state.form.addressInformation.formattedAddress = composed;

    const card = byId("addressConfirmCard");
    if (composed) {
      card.classList.add("show");
      byId("addressReviewText").textContent = composed;
      if (sourceLabel) {
        byId("addressSourceLabel").textContent = sourceLabel;
      }
      byId("addressResolvedBadge").classList.toggle("hidden", !city || !pin);
    } else {
      card.classList.remove("show");
    }
  }

  function applyNominatimResult(payload, methodLabel) {
    const addr = payload.address || {};
    const house = byId("houseNo").value.trim() || addr.house_number || "";
    const building = byId("buildingName").value.trim() || addr.building || addr.residential || addr.amenity || "";
    const street = [addr.road, addr.suburb, addr.neighbourhood, addr.quarter, addr.village]
      .filter(Boolean)
      .slice(0, 2)
      .join(", ");
    const city = addr.city || addr.town || addr.municipality || addr.state_district || addr.county || "";
    const st = addr.state || "";
    const pin = String(addr.postcode || "").replace(/\D/g, "").slice(0, 6);

    if (house && !byId("houseNo").value.trim()) byId("houseNo").value = house;
    if (building && !byId("buildingName").value.trim()) byId("buildingName").value = building;
    if (street) byId("streetArea").value = street;
    else if (payload.displayName) byId("streetArea").value = payload.displayName.split(",").slice(0, 2).join(", ").trim();
    if (city) byId("city").value = city;
    if (st) byId("stateName").value = st;
    if (pin) byId("pinCode").value = pin;

    state.form.addressInformation.latitude = String(payload.latitude || "");
    state.form.addressInformation.longitude = String(payload.longitude || "");
    state.form.addressInformation.formattedAddress = payload.displayName || "";

    byId("addressFieldsPanel").classList.remove("hidden");
    updateAddressReviewCard(methodLabel);
  }

  function ensureLeafletMap() {
    if (typeof window.L === "undefined") {
      byId("mapCoordHint").textContent = "Map library could not load offline. You can search above or use Enter Manually.";
      return;
    }

    const lat = Number(state.form.addressInformation.latitude) || state.map.lat;
    const lon = Number(state.form.addressInformation.longitude) || state.map.lon;

    if (!state.map.instance) {
      const map = window.L.map("mapCanvas").setView([lat, lon], 14);
      window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);

      const marker = window.L.marker([lat, lon], { draggable: true }).addTo(map);

      const onPinMove = (nextLat, nextLon) => {
        state.map.lat = Number(nextLat);
        state.map.lon = Number(nextLon);
        byId("mapCoordHint").textContent = `Pin placed (${state.map.lat.toFixed(5)}, ${state.map.lon.toFixed(5)}). Tap Confirm Location.`;
      };

      map.on("click", (ev) => {
        marker.setLatLng(ev.latlng);
        onPinMove(ev.latlng.lat, ev.latlng.lng);
      });

      marker.on("dragend", () => {
        const pos = marker.getLatLng();
        onPinMove(pos.lat, pos.lng);
      });

      state.map.instance = map;
      state.map.marker = marker;
    }

    setTimeout(() => {
      state.map.instance.invalidateSize();
    }, 120);
  }

  async function handleMapSearch() {
    const q = byId("mapSearchInput").value.trim();
    const list = byId("mapSearchResults");
    if (q.length < 2) {
      list.classList.remove("show");
      return;
    }

    const btn = byId("mapSearchBtn");
    btn.disabled = true;
    btn.textContent = "...";

    try {
      const res = await apiRequest(`/api/location/search?q=${encodeURIComponent(q)}`);
      const results = Array.isArray(res.results) ? res.results : [];
      list.innerHTML = "";
      if (results.length === 0) {
        const empty = document.createElement("div");
        empty.className = "map-result-item";
        empty.textContent = "No matching places found. Try a broader locality name.";
        list.appendChild(empty);
      } else {
        results.forEach((item) => {
          const opt = document.createElement("button");
          opt.type = "button";
          opt.className = "map-result-item";
          opt.textContent = item.displayName;
          opt.addEventListener("click", () => {
            list.classList.remove("show");
            const lat = Number(item.latitude);
            const lon = Number(item.longitude);
            if (Number.isFinite(lat) && Number.isFinite(lon)) {
              state.map.lat = lat;
              state.map.lon = lon;
              if (state.map.instance && state.map.marker) {
                state.map.instance.setView([lat, lon], 16);
                state.map.marker.setLatLng([lat, lon]);
              }
            }
            applyNominatimResult(item, "Selected Map Location");
          });
          list.appendChild(opt);
        });
      }
      list.classList.add("show");
    } catch (err) {
      showGlobalAlert(err.message || "Unable to search addresses right now.", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Search";
    }
  }

  async function confirmMapLocation() {
    const btn = byId("confirmMapPinBtn");
    btn.disabled = true;
    btn.textContent = "Resolving...";
    try {
      const res = await apiRequest(`/api/location/reverse?lat=${encodeURIComponent(state.map.lat)}&lon=${encodeURIComponent(state.map.lon)}`);
      applyNominatimResult(res, "Confirmed Map Pin Address");
      byId("mapCoordHint").textContent = "Location confirmed! Review your house/flat number & fields below.";
    } catch (err) {
      showGlobalAlert(err.message || "Could not resolve map pin address. Please complete fields manually.", "error");
      byId("addressFieldsPanel").classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Confirm Location";
    }
  }

  function setGpsVisualState(mode, title, subtitle, showFallbacks = false) {
    const wrap = byId("gpsRadarWrap");
    wrap.className = `gps-radar-wrap ${mode}`;
    byId("gpsStatusTitle").textContent = title;
    byId("gpsStatusSub").textContent = subtitle;
    byId("gpsFallbackMapBtn").classList.toggle("hidden", !showFallbacks);
    byId("gpsFallbackManualBtn").classList.toggle("hidden", !showFallbacks);
  }

  function triggerGetMyLocation() {
    if (!navigator.geolocation) {
      setGpsVisualState(
        "error",
        "Location Services Unavailable",
        "Your device or browser does not support GPS location. Choose on Map or Enter Manually instead.",
        true
      );
      return;
    }

    setGpsVisualState(
      "searching",
      "Finding your location...",
      "Please allow location permission when prompted.",
      false
    );

    const retryBtn = byId("retryGpsBtn");
    retryBtn.disabled = true;

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = pos.coords.latitude;
          const lon = pos.coords.longitude;
          const res = await apiRequest(`/api/location/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
          applyNominatimResult(res, "Detected Current Location");
          setGpsVisualState(
            "success",
            "Location Detected",
            "Your address has been populated below. Please review and add House/Flat No. if needed.",
            false
          );
        } catch (err) {
          setGpsVisualState(
            "error",
            "Unable to fetch street address",
            err.message || "Could not reverse-geocode your coordinates. Try Choose on Map or Enter Manually.",
            true
          );
        } finally {
          retryBtn.disabled = false;
          retryBtn.textContent = "Detect Again";
        }
      },
      (geoErr) => {
        retryBtn.disabled = false;
        retryBtn.textContent = "Try Again";
        let title = "Location detection failed";
        let detail = "We could not access your location. You can pick on the map or enter manually.";
        if (geoErr && geoErr.code === 1) {
          title = "Location Permission Denied";
          detail = "Permission was declined. Please allow browser location access or choose another option below.";
        } else if (geoErr && geoErr.code === 2) {
          title = "GPS Unavailable";
          detail = "Location signal is unavailable right now. Please use Choose on Map or Enter Manually.";
        } else if (geoErr && geoErr.code === 3) {
          title = "Location Request Timed Out";
          detail = "Taking too long to get a GPS lock. Please try again or pick your address on the map.";
        }
        setGpsVisualState("error", title, detail, true);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }

  function syncStep3FromDom() {
    const info = state.form.addressInformation;
    info.houseNo = byId("houseNo").value.trim();
    info.buildingName = byId("buildingName").value.trim();
    info.streetArea = byId("streetArea").value.trim();
    info.landmark = byId("landmark").value.trim();
    info.city = byId("city").value.trim();
    info.state = byId("stateName").value.trim();
    info.pinCode = sanitizeDigits(byId("pinCode").value, 6);
    byId("pinCode").value = info.pinCode;
    info.deliveryInstructions = byId("deliveryInstructions").value.trim();
    updateAddressReviewCard();
    return info;
  }

  function validateStep3() {
    clearFieldErrors("#stepCard4");
    const info = syncStep3FromDom();

    if (!info.selectionMethod) {
      setFieldError(null, "addressModeError", "Please select Choose on Map, Enter Manually, or Get My Location.");
      return false;
    }

    byId("addressFieldsPanel").classList.remove("hidden");
    let valid = true;

    if (!info.houseNo && info.selectionMethod === "manual") {
      setFieldError("fieldHouseNo", "houseNoError", "House / Flat Number is required.");
      valid = false;
    } else if (!info.houseNo && !info.formattedAddress) {
      setFieldError("fieldHouseNo", "houseNoError", "Please enter House / Flat Number.");
      valid = false;
    }

    if (!info.streetArea && !info.formattedAddress) {
      setFieldError("fieldStreet", "streetAreaError", "Street / Area is required.");
      valid = false;
    }

    if (!info.city) {
      setFieldError("fieldCity", "cityError", "City is required.");
      valid = false;
    }

    if (!info.state) {
      setFieldError("fieldState", "stateNameError", "State is required.");
      valid = false;
    }

    if (!isValidPin(info.pinCode)) {
      setFieldError("fieldPinCode", "pinCodeError", "Please enter a valid 6-digit PIN code.");
      valid = false;
    }

    if (!info.addressType) {
      setFieldError("fieldAddressType", "addressTypeError", "Please choose Home, Work, or Other.");
      valid = false;
    }

    return valid;
  }

  /* ── STEP 4: EMERGENCY CONTACT ───────────────────────────────────────── */
  function syncStep4FromDom() {
    const ec = state.form.emergencyContact;
    ec.name = byId("emergencyName").value.trim();
    ec.relationship = byId("emergencyRelationship").value;
    ec.phoneNumber = sanitizeDigits(byId("emergencyPhone").value, 10);
    ec.alternatePhoneNumber = sanitizeDigits(byId("emergencyAltPhone").value, 10);
    byId("emergencyPhone").value = ec.phoneNumber;
    byId("emergencyAltPhone").value = ec.alternatePhoneNumber;
    return ec;
  }

  function validateStep4() {
    clearFieldErrors("#stepCard5");
    const ec = syncStep4FromDom();
    let valid = true;

    if (!ec.name) {
      setFieldError("fieldEmergencyName", "emergencyNameError", "Emergency contact person name is required.");
      valid = false;
    }
    if (!ec.relationship) {
      setFieldError("fieldEmergencyRelation", "emergencyRelationshipError", "Please select relationship with patient.");
      valid = false;
    }
    if (!isValidPhone(ec.phoneNumber)) {
      setFieldError("fieldEmergencyPhone", "emergencyPhoneError", "Please enter a valid 10-digit emergency mobile number.");
      valid = false;
    }
    if (ec.alternatePhoneNumber && !isValidPhone(ec.alternatePhoneNumber)) {
      setFieldError("fieldEmergencyAltPhone", "emergencyAltPhoneError", "Alternate emergency number must be 10 digits.");
      valid = false;
    } else if (ec.alternatePhoneNumber && ec.alternatePhoneNumber === ec.phoneNumber) {
      setFieldError("fieldEmergencyAltPhone", "emergencyAltPhoneError", "Alternate number should be different from primary emergency number.");
      valid = false;
    }

    return valid;
  }

  /* ── STEP 5: MEDICAL INFORMATION ─────────────────────────────────────── */
  function renderConditionsAndAllergies() {
    const med = state.form.healthcarePreferences;

    document.querySelectorAll("#conditionsGroup .select-chip").forEach((btn) => {
      const val = btn.getAttribute("data-condition");
      btn.classList.toggle("selected", med.conditions.includes(val));
    });
    byId("otherConditionWrap").classList.toggle("hidden", !med.conditions.includes("Other"));

    document.querySelectorAll("#allergiesGroup .select-chip").forEach((btn) => {
      const val = btn.getAttribute("data-allergy");
      btn.classList.toggle("selected", med.allergies.includes(val));
    });
    const hasRealAllergy = med.allergies.some((a) => a !== "No Known Allergies");
    byId("allergyDetailsWrap").classList.toggle("hidden", !hasRealAllergy);

    document.querySelectorAll("#mobilityGroup .choice-card").forEach((btn) => {
      btn.classList.toggle("selected", btn.getAttribute("data-mobility") === med.mobilityStatus);
    });
  }

  function renderMedications() {
    const listEl = byId("medicationList");
    listEl.innerHTML = "";
    const meds = state.form.healthcarePreferences.medications;

    meds.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "med-row";

      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.className = "form-input";
      nameInput.placeholder = "Medication name (e.g. Metformin 500mg)";
      nameInput.value = item.name || "";
      nameInput.addEventListener("input", () => {
        state.form.healthcarePreferences.medications[index].name = nameInput.value;
      });

      const noteInput = document.createElement("input");
      noteInput.type = "text";
      noteInput.className = "form-input";
      noteInput.placeholder = "Dosage / notes (optional)";
      noteInput.value = item.notes || "";
      noteInput.addEventListener("input", () => {
        state.form.healthcarePreferences.medications[index].notes = noteInput.value;
      });

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "icon-remove-btn";
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", () => {
        state.form.healthcarePreferences.medications.splice(index, 1);
        renderMedications();
      });

      row.append(nameInput, noteInput, removeBtn);
      listEl.appendChild(row);
    });
  }

  function renderDocuments() {
    const listEl = byId("documentList");
    listEl.innerHTML = "";
    const docs = state.form.healthcarePreferences.documents;

    docs.forEach((doc, index) => {
      const row = document.createElement("div");
      row.className = "doc-item";

      const meta = document.createElement("div");
      meta.className = "doc-meta";
      const nameEl = document.createElement("span");
      nameEl.className = "doc-name";
      nameEl.textContent = doc.name;
      const sizeEl = document.createElement("span");
      sizeEl.className = "doc-size";
      sizeEl.textContent = `${Math.max(1, Math.round((doc.sizeBytes || 1024) / 1024))} KB`;
      meta.append(nameEl, sizeEl);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "icon-remove-btn";
      removeBtn.textContent = "Remove";
      removeBtn.addEventListener("click", () => {
        state.form.healthcarePreferences.documents.splice(index, 1);
        renderDocuments();
      });

      row.append(meta, removeBtn);
      listEl.appendChild(row);
    });
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error(`Unable to read ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function handleDocumentFiles(fileList) {
    setFieldError("fieldDocuments", "documentsError", "");
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const current = state.form.healthcarePreferences.documents;
    if (current.length + files.length > MAX_DOCS) {
      setFieldError("fieldDocuments", "documentsError", `You can attach up to ${MAX_DOCS} documents.`);
      return;
    }

    for (const file of files) {
      const mime = String(file.type || "").toLowerCase();
      if (!ALLOWED_DOC_TYPES.has(mime)) {
        setFieldError("fieldDocuments", "documentsError", `"${file.name}" is not supported. Upload PDF, JPG, or PNG only.`);
        return;
      }
      if (file.size > MAX_DOC_BYTES || file.size <= 0) {
        setFieldError("fieldDocuments", "documentsError", `"${file.name}" exceeds the 5 MB limit.`);
        return;
      }
    }

    try {
      for (const file of files) {
        const dataUrl = await readFileAsDataUrl(file);
        current.push({
          name: file.name,
          mimeType: file.type.toLowerCase(),
          sizeBytes: file.size,
          dataUrl,
          uploadedAt: new Date().toISOString(),
        });
      }
      renderDocuments();
    } catch (err) {
      setFieldError("fieldDocuments", "documentsError", err.message || "Failed to read selected file.");
    }
  }

  function syncStep5FromDom() {
    const med = state.form.healthcarePreferences;
    med.otherConditionDetail = byId("otherConditionDetail").value.trim();
    med.allergyDetails = byId("allergyDetails").value.trim();
    med.medicalNotes = byId("medicalNotes").value.trim();
    med.medications = (med.medications || [])
      .map((m) => ({ name: String(m.name || "").trim(), notes: String(m.notes || "").trim() }))
      .filter((m) => m.name || m.notes);
    return med;
  }

  function validateStep5() {
    clearFieldErrors("#stepCard6");
    const med = syncStep5FromDom();
    let valid = true;

    if (med.conditions.includes("Other") && !med.otherConditionDetail) {
      setFieldError("otherConditionWrap", "otherConditionError", "Please specify your other medical condition.");
      valid = false;
    }

    const hasRealAllergy = med.allergies.some((a) => a !== "No Known Allergies");
    if (hasRealAllergy && !med.allergyDetails) {
      setFieldError("allergyDetailsWrap", "allergyDetailsError", "Please describe your known allergy details.");
      valid = false;
    }

    if (!med.mobilityStatus) {
      setFieldError("fieldMobility", "mobilityError", "Please select your mobility status.");
      valid = false;
    }

    return valid;
  }

  /* ── PERSISTENCE & NAVIGATION ────────────────────────────────────────── */
  function buildStepPayload(step, options = {}) {
    syncAccountStepFromDom();
    syncStep1FromDom();
    syncStep2FromDom();
    syncStep3FromDom();
    syncStep4FromDom();
    syncStep5FromDom();

    const accountPayload = Object.assign({ username: state.form.accountCredentials.username },
      state.form.accountCredentials.password
        ? { password: state.form.accountCredentials.password, confirmPassword: state.form.accountCredentials.confirmPassword }
        : {}
    );

    const sectionByStep = {
      1: { accountCredentials: accountPayload },
      2: { personalInformation: state.form.personalInformation },
      3: { contactInformation: state.form.contactInformation },
      4: { addressInformation: state.form.addressInformation },
      5: { emergencyContact: state.form.emergencyContact },
      6: { healthcarePreferences: state.form.healthcarePreferences },
    };

    if (options.complete) {
      return {
        registrationStep: 6,
        registrationCompleted: true,
        accountCredentials: accountPayload,
        personalInformation: state.form.personalInformation,
        contactInformation: state.form.contactInformation,
        addressInformation: state.form.addressInformation,
        emergencyContact: state.form.emergencyContact,
        healthcarePreferences: state.form.healthcarePreferences,
      };
    }

    if (options.saveOnly) {
      return {
        registrationStep: step,
        saveOnly: true,
        accountCredentials: accountPayload,
        personalInformation: state.form.personalInformation,
        contactInformation: state.form.contactInformation,
        addressInformation: state.form.addressInformation,
        emergencyContact: state.form.emergencyContact,
        healthcarePreferences: state.form.healthcarePreferences,
      };
    }

    return Object.assign(
      {
        registrationStep: step,
        targetStep: Math.min(TOTAL_STEPS, step + 1),
      },
      sectionByStep[step] || {}
    );
  }

  async function persistCurrentStep(options = {}) {
    if (state.isSubmitting) return;
    state.isSubmitting = true;
    showGlobalAlert("");

    const nextBtn = byId("nextStepBtn");
    const prevLabel = byId("nextBtnLabel").textContent;
    nextBtn.disabled = true;
    byId("nextBtnLabel").textContent = options.complete ? "Completing..." : "Saving...";

    try {
      const payload = buildStepPayload(state.currentStep, options);
      const res = await apiRequest("/api/users/me/registration", {
        method: "PATCH",
        body: payload,
      });

      if (res.profile) {
        state.profile = res.profile;
        sessionStorage.setItem("userProfile", JSON.stringify(res.profile));
        if (window.CareWellRegistration?.hydrateFromProfile) {
          window.CareWellRegistration.hydrateFromProfile(res.profile);
        }
      }

      if (options.complete && res.registrationCompleted) {
        showGlobalAlert("Registration complete! Redirecting to your CareWell dashboard...", "success");
        setTimeout(() => {
          window.location.replace("dashboard.html");
        }, 650);
        return;
      }

      setCurrentStep(state.currentStep + 1);
    } catch (err) {
      showGlobalAlert(err.message || "Unable to save your information. Please try again.", "error");
    } finally {
      state.isSubmitting = false;
      nextBtn.disabled = false;
      byId("nextBtnLabel").textContent = state.currentStep === TOTAL_STEPS ? "Complete Registration" : prevLabel === "Saving..." ? "Continue" : prevLabel;
    }
  }

  function hydrateUiFromProfile(profile) {
    state.profile = profile || {};
    const auth = profile.authentication || {};
    const p1 = profile.personalInformation || {};
    const p2 = profile.contactInformation || {};
    const p3 = profile.addressInformation || {};
    const p4 = profile.emergencyContact || {};
    const p5 = profile.healthcarePreferences || {};

    const provider = String(auth.provider || "").trim();
    const authEmail = String(auth.email || p2.email || "").trim().toLowerCase();
    const authEmailVerified = Boolean(auth.emailVerified || p2.emailVerified);
    const authPhone = String(auth.phoneNumber || "").trim();
    const authPhoneVerified = Boolean(auth.phoneVerified);

    const loggedInWithEmail = provider === "Google" || (authEmailVerified && authEmail && provider !== "Phone");
    const loggedInWithPhone = provider === "Phone" || (authPhoneVerified && authPhone);

    state.authLock.phoneLocked = Boolean(loggedInWithPhone && authPhone);
    state.authLock.lockedPhone = authPhone;
    state.authLock.emailLocked = Boolean(loggedInWithEmail && authEmail);
    state.authLock.lockedEmail = authEmail;
    state.authLock.emailVerified = Boolean(authEmailVerified && authEmail);
    state.authLock.verifiedEmail = authEmailVerified ? authEmail : "";

    // Step 1: Account Credentials
    state.form.accountCredentials.username = profile.username || "";
    byId("accountUsername").value = state.form.accountCredentials.username;
    if (state.form.accountCredentials.username) {
      state.usernameAvailable = true;
      setUsernameStatus(`@${state.form.accountCredentials.username} is saved \u2713`, "ok");
    }
    evaluatePasswordRules("");

    // Step 2: Personal Information
    state.form.personalInformation.fullName = p1.fullName || auth.fullName || "";
    state.form.personalInformation.dateOfBirth = p1.dateOfBirth || "";
    state.form.personalInformation.gender = p1.gender || "";
    state.form.personalInformation.preferredLanguage = p1.preferredLanguage || "";
    state.form.personalInformation.profilePhoto = p1.profilePhoto || auth.profilePicture || "";

    byId("fullName").value = state.form.personalInformation.fullName;
    byId("dateOfBirth").value = state.form.personalInformation.dateOfBirth;
    updateAgePreview();
    renderProfilePhotoPreview();
    document.querySelectorAll("#genderGroup .choice-card").forEach((c) => {
      c.classList.toggle("selected", c.getAttribute("data-gender") === state.form.personalInformation.gender);
    });
    document.querySelectorAll("#languageGroup .choice-card").forEach((c) => {
      c.classList.toggle("selected", c.getAttribute("data-language") === state.form.personalInformation.preferredLanguage);
    });

    // Step 2
    state.form.contactInformation.phoneNumber = state.authLock.phoneLocked ? state.authLock.lockedPhone : (p2.phoneNumber || "");
    state.form.contactInformation.email = state.authLock.emailLocked ? state.authLock.lockedEmail : (p2.email || authEmail || "");
    state.form.contactInformation.alternateContactNumber = p2.alternateContactNumber || "";

    byId("mobileNumber").value = state.form.contactInformation.phoneNumber;
    byId("emailAddress").value = state.form.contactInformation.email;
    byId("alternateContactNumber").value = state.form.contactInformation.alternateContactNumber;
    renderContactLocksAndBadges();

    // Step 3
    Object.assign(state.form.addressInformation, {
      selectionMethod: p3.selectionMethod || (p3.city ? "manual" : ""),
      houseNo: p3.houseNo || "",
      buildingName: p3.buildingName || "",
      streetArea: p3.streetArea || "",
      landmark: p3.landmark || "",
      city: p3.city || "",
      state: p3.state || "",
      pinCode: p3.pinCode || "",
      formattedAddress: p3.formattedAddress || "",
      addressType: p3.addressType || "Home",
      deliveryInstructions: p3.deliveryInstructions || "",
      latitude: p3.latitude || "",
      longitude: p3.longitude || "",
    });

    byId("houseNo").value = state.form.addressInformation.houseNo;
    byId("buildingName").value = state.form.addressInformation.buildingName;
    byId("streetArea").value = state.form.addressInformation.streetArea;
    byId("landmark").value = state.form.addressInformation.landmark;
    byId("city").value = state.form.addressInformation.city;
    byId("stateName").value = state.form.addressInformation.state;
    byId("pinCode").value = state.form.addressInformation.pinCode;
    byId("deliveryInstructions").value = state.form.addressInformation.deliveryInstructions;
    document.querySelectorAll("#addressTypeGroup .choice-card").forEach((c) => {
      c.classList.toggle("selected", c.getAttribute("data-address-type") === state.form.addressInformation.addressType);
    });
    if (state.form.addressInformation.selectionMethod) {
      setAddressMode(state.form.addressInformation.selectionMethod, false);
      byId("addressFieldsPanel").classList.remove("hidden");
      updateAddressReviewCard("Saved Address");
    }

    // Step 4
    Object.assign(state.form.emergencyContact, {
      name: p4.name || "",
      relationship: p4.relationship || "",
      phoneNumber: p4.phoneNumber || "",
      alternatePhoneNumber: p4.alternatePhoneNumber || "",
    });
    byId("emergencyName").value = state.form.emergencyContact.name;
    byId("emergencyRelationship").value = state.form.emergencyContact.relationship;
    byId("emergencyPhone").value = state.form.emergencyContact.phoneNumber;
    byId("emergencyAltPhone").value = state.form.emergencyContact.alternatePhoneNumber;

    // Step 5
    Object.assign(state.form.healthcarePreferences, {
      conditions: Array.isArray(p5.conditions) ? [...p5.conditions] : [],
      otherConditionDetail: p5.otherConditionDetail || "",
      allergies: Array.isArray(p5.allergies) ? [...p5.allergies] : [],
      allergyDetails: p5.allergyDetails || "",
      medications: Array.isArray(p5.medications) ? p5.medications.map((m) => ({ ...m })) : [],
      mobilityStatus: p5.mobilityStatus || "",
      medicalNotes: p5.medicalNotes || "",
      documents: Array.isArray(p5.documents) ? [...p5.documents] : [],
    });
    byId("otherConditionDetail").value = state.form.healthcarePreferences.otherConditionDetail;
    byId("allergyDetails").value = state.form.healthcarePreferences.allergyDetails;
    byId("medicalNotes").value = state.form.healthcarePreferences.medicalNotes;
    renderConditionsAndAllergies();
    renderMedications();
    renderDocuments();

    const resumeStep = Math.min(TOTAL_STEPS, Math.max(1, Number(profile.registrationStep) || 1));
    state.highestReachedStep = resumeStep;
    setCurrentStep(resumeStep, false);
  }

  function bindEvents() {
    byId("dateOfBirth").setAttribute("max", getTodayIso());

    // Stepper pill back-navigation
    document.querySelectorAll("#stepperTrack .step-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        const target = Number(pill.getAttribute("data-step"));
        if (target < state.currentStep || target <= state.highestReachedStep) {
          setCurrentStep(target);
        }
      });
    });

    // Step 1: Account credentials listeners
    byId("accountUsername").addEventListener("input", scheduleUsernameCheck);
    byId("accountPassword").addEventListener("input", () => {
      evaluatePasswordRules(byId("accountPassword").value);
      updateConfirmMatchLabel();
    });
    byId("accountConfirmPassword").addEventListener("input", updateConfirmMatchLabel);
    byId("togglePasswordBtn").addEventListener("click", () => {
      const inp = byId("accountPassword");
      inp.type = inp.type === "password" ? "text" : "password";
    });
    byId("toggleConfirmPasswordBtn").addEventListener("click", () => {
      const inp = byId("accountConfirmPassword");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    // Step 2 listeners (Personal)
    byId("dateOfBirth").addEventListener("change", updateAgePreview);

    byId("genderGroup").addEventListener("click", (ev) => {
      const card = ev.target.closest(".choice-card");
      if (!card) return;
      state.form.personalInformation.gender = card.getAttribute("data-gender");
      document.querySelectorAll("#genderGroup .choice-card").forEach((c) => c.classList.toggle("selected", c === card));
      setFieldError("fieldGender", "genderError", "");
    });

    byId("languageGroup").addEventListener("click", (ev) => {
      const card = ev.target.closest(".choice-card");
      if (!card) return;
      state.form.personalInformation.preferredLanguage = card.getAttribute("data-language");
      document.querySelectorAll("#languageGroup .choice-card").forEach((c) => c.classList.toggle("selected", c === card));
      setFieldError("fieldLanguage", "languageError", "");
    });

    byId("choosePhotoBtn").addEventListener("click", () => byId("profilePhotoInput").click());
    byId("removePhotoBtn").addEventListener("click", () => {
      state.form.personalInformation.profilePhoto = "";
      byId("profilePhotoInput").value = "";
      renderProfilePhotoPreview();
    });

    byId("profilePhotoInput").addEventListener("change", async (ev) => {
      setFieldError(null, "profilePhotoError", "");
      const file = ev.target.files?.[0];
      if (!file) return;
      if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
        setFieldError(null, "profilePhotoError", "Please upload a JPG, PNG, or WebP photo.");
        return;
      }
      if (file.size > MAX_DOC_BYTES) {
        setFieldError(null, "profilePhotoError", "Profile photo must be 5 MB or smaller.");
        return;
      }
      try {
        state.form.personalInformation.profilePhoto = await compressImageToDataUrl(file);
        renderProfilePhotoPreview();
      } catch (err) {
        setFieldError(null, "profilePhotoError", err.message || "Unable to preview photo.");
      }
    });

    // Step 2 listeners
    byId("mobileNumber").addEventListener("input", () => {
      if (!state.authLock.phoneLocked) {
        byId("mobileNumber").value = sanitizeDigits(byId("mobileNumber").value, 10);
      }
    });
    byId("alternateContactNumber").addEventListener("input", () => {
      byId("alternateContactNumber").value = sanitizeDigits(byId("alternateContactNumber").value, 10);
    });
    byId("emailAddress").addEventListener("input", () => {
      if (!state.authLock.emailLocked) {
        renderContactLocksAndBadges();
      }
    });
    byId("emailOtpInput").addEventListener("input", () => {
      byId("emailOtpInput").value = sanitizeDigits(byId("emailOtpInput").value, 6);
    });
    byId("sendEmailOtpBtn").addEventListener("click", handleSendEmailOtp);
    byId("resendOtpBtn").addEventListener("click", handleSendEmailOtp);
    byId("verifyEmailOtpBtn").addEventListener("click", handleVerifyEmailOtp);

    // Step 3 listeners
    document.querySelectorAll("#addressModeGrid .address-mode-card").forEach((card) => {
      card.addEventListener("click", () => setAddressMode(card.getAttribute("data-address-mode"), true));
    });
    byId("mapSearchBtn").addEventListener("click", handleMapSearch);
    byId("mapSearchInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        handleMapSearch();
      }
    });
    byId("confirmMapPinBtn").addEventListener("click", confirmMapLocation);
    byId("retryGpsBtn").addEventListener("click", triggerGetMyLocation);
    byId("gpsFallbackMapBtn").addEventListener("click", () => setAddressMode("map", true));
    byId("gpsFallbackManualBtn").addEventListener("click", () => setAddressMode("manual", true));

    byId("addressTypeGroup").addEventListener("click", (ev) => {
      const card = ev.target.closest(".choice-card");
      if (!card) return;
      state.form.addressInformation.addressType = card.getAttribute("data-address-type");
      document.querySelectorAll("#addressTypeGroup .choice-card").forEach((c) => c.classList.toggle("selected", c === card));
    });

    ["houseNo", "buildingName", "streetArea", "landmark", "city", "stateName", "pinCode"].forEach((id) => {
      byId(id).addEventListener("input", () => {
        if (id === "pinCode") byId(id).value = sanitizeDigits(byId(id).value, 6);
        updateAddressReviewCard();
      });
    });

    // Step 4 listeners
    byId("emergencyPhone").addEventListener("input", () => {
      byId("emergencyPhone").value = sanitizeDigits(byId("emergencyPhone").value, 10);
    });
    byId("emergencyAltPhone").addEventListener("input", () => {
      byId("emergencyAltPhone").value = sanitizeDigits(byId("emergencyAltPhone").value, 10);
    });

    // Step 5 listeners
    byId("conditionsGroup").addEventListener("click", (ev) => {
      const chip = ev.target.closest(".select-chip");
      if (!chip) return;
      const val = chip.getAttribute("data-condition");
      let list = state.form.healthcarePreferences.conditions;

      if (val === "None") {
        list = list.includes("None") ? [] : ["None"];
      } else {
        list = list.filter((x) => x !== "None");
        if (list.includes(val)) list = list.filter((x) => x !== val);
        else list.push(val);
      }

      state.form.healthcarePreferences.conditions = list;
      renderConditionsAndAllergies();
    });

    byId("allergiesGroup").addEventListener("click", (ev) => {
      const chip = ev.target.closest(".select-chip");
      if (!chip) return;
      const val = chip.getAttribute("data-allergy");
      let list = state.form.healthcarePreferences.allergies;

      if (val === "No Known Allergies") {
        list = list.includes(val) ? [] : [val];
      } else {
        list = list.filter((x) => x !== "No Known Allergies");
        if (list.includes(val)) list = list.filter((x) => x !== val);
        else list.push(val);
      }

      state.form.healthcarePreferences.allergies = list;
      renderConditionsAndAllergies();
    });

    byId("mobilityGroup").addEventListener("click", (ev) => {
      const card = ev.target.closest(".choice-card");
      if (!card) return;
      state.form.healthcarePreferences.mobilityStatus = card.getAttribute("data-mobility");
      setFieldError("fieldMobility", "mobilityError", "");
      renderConditionsAndAllergies();
    });

    byId("addMedicationBtn").addEventListener("click", () => {
      state.form.healthcarePreferences.medications.push({ name: "", notes: "" });
      renderMedications();
    });

    byId("docDropzone").addEventListener("click", () => byId("medicalDocsInput").click());
    byId("docDropzone").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        byId("medicalDocsInput").click();
      }
    });
    byId("medicalDocsInput").addEventListener("change", (ev) => {
      handleDocumentFiles(ev.target.files);
      ev.target.value = "";
    });

    // Global navigation buttons
    byId("prevStepBtn").addEventListener("click", () => {
      showGlobalAlert("");
      if (state.currentStep > 1) {
        setCurrentStep(state.currentStep - 1);
      }
    });

    byId("nextStepBtn").addEventListener("click", () => {
      showGlobalAlert("");
      if (state.currentStep === 1) {
        if (!validateAccountStep()) return;
        persistCurrentStep();
      } else if (state.currentStep === 2) {
        if (!validateStep1()) return;
        persistCurrentStep();
      } else if (state.currentStep === 3) {
        if (!validateStep2()) return;
        persistCurrentStep();
      } else if (state.currentStep === 4) {
        if (!validateStep3()) return;
        persistCurrentStep();
      } else if (state.currentStep === 5) {
        if (!validateStep4()) return;
        persistCurrentStep();
      } else if (state.currentStep === 6) {
        if (!validateStep5()) return;
        persistCurrentStep({ complete: true });
      }
    });
  }

  async function bootstrap() {
    bindEvents();

    const token = getSessionToken();
    try {
      const res = await apiRequest("/api/users/me");
      const profile = res.profile || {};
      if (profile.registrationCompleted) {
        window.location.replace("dashboard.html");
        return;
      }
      if (profile.sessionToken) {
        sessionStorage.setItem("carewellSessionToken", profile.sessionToken);
        localStorage.setItem("carewellSessionToken", profile.sessionToken);
      }
      sessionStorage.setItem("userProfile", JSON.stringify(profile));
      localStorage.setItem("userProfile", JSON.stringify(profile));
      hydrateUiFromProfile(profile);
    } catch (err) {
      if (err.status === 401 || !token) {
        window.location.replace("onboarding-screen-7.html");
        return;
      }
      try {
        const cached = JSON.parse(sessionStorage.getItem("userProfile") || "{}");
        hydrateUiFromProfile(cached);
        showGlobalAlert("Loaded cached profile details. Ensure connection is active before submitting.", "info");
      } catch {
        window.location.replace("onboarding-screen-7.html");
      }
    }
  }

  bootstrap();
})();
