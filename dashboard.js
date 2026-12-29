(() => {
  const CATEGORY_GROUPS = {
    All: null,
    Nursing: new Set(["Basic Nursing", "Injection & IV", "Catheter & Tube"]),
    "Medical Care": new Set(["Wound Care", "Diagnostics", "Post-Operative"]),
    "Elderly Care": new Set(["Elderly Care"]),
    Physiotherapy: new Set(["Physiotherapy"]),
    More: new Set(["Mother & Baby"]),
  };

  const state = {
    profile: {},
    services: [],
    doctors: [],
    coupons: [],
    bookings: [],
    wallet: { balance: 0, transactions: [] },
    activeNav: "home",
    activeCategory: "All",
    activeDoctorSpecialty: "All",
    only24x7: false,
    searchQuery: "",
    doctorSearchQuery: "",
    bookingMode: "nurse",
    selectedService: null,
    selectedDoctor: null,
    activeBookingId: "",
    payContext: null,
    selectedPayMethod: "CareWell Wallet",
    eventSource: null,
    pollTimer: null,
    map: { instance: null, marker: null, lat: 19.076, lon: 72.8777 },
  };

  const $ = (id) => document.getElementById(id);

  function getHosts() {
    return Array.isArray(window.CAREWELL_API_BASE_URLS) && window.CAREWELL_API_BASE_URLS.length
      ? window.CAREWELL_API_BASE_URLS
      : [window.CAREWELL_API_BASE_URL || "http://localhost:3000"];
  }

  function getToken() {
    return sessionStorage.getItem("carewellSessionToken") || localStorage.getItem("carewellSessionToken") || "";
  }

  async function api(path, opts = {}) {
    const token = getToken();
    const headers = Object.assign(
      { Accept: "application/json" },
      opts.body ? { "Content-Type": "application/json" } : {},
      token ? { "x-carewell-session": token } : {},
      opts.headers || {}
    );
    let lastErr = null;
    for (const base of getHosts()) {
      try {
        const res = await fetch(`${String(base).replace(/\/$/, "")}${path}`, {
          method: opts.method || "GET",
          credentials: "include",
          headers,
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.message || `Request failed (${res.status})`);
          err.status = res.status;
          if ([404, 405, 502, 503, 504].includes(res.status)) {
            lastErr = err;
            continue;
          }
          throw err;
        }
        return data;
      } catch (e) {
        if (e && typeof e.status === "number" && ![404, 405, 502, 503, 504].includes(e.status)) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error("Network error. Please try again.");
  }

  function showToast(msg, tone = "info") {
    const el = $("toastBanner");
    el.classList.remove("is-success", "is-searching");
    if (tone === "success") el.classList.add("is-success");
    if (tone === "searching") el.classList.add("is-searching");
    el.innerHTML = `<span class="toast-status-dot" aria-hidden="true"></span><span>${escapeHtml(msg)}</span>`;
    el.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove("show"), 3200);
  }

  function formatCurrentBookingDateTime(dateInput = new Date()) {
    return new Date(dateInput).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  }

  function formatShortAddress(addr = {}) {
    const parts = [addr.streetArea || addr.houseNo, addr.city, addr.state].filter(Boolean);
    if (parts.length) return parts.join(", ");
    if (addr.formattedAddress) return addr.formattedAddress;
    return "Set service address";
  }

  function formatFullAddress(addr = {}) {
    return [addr.houseNo, addr.buildingName, addr.streetArea, addr.landmark, addr.city, addr.state, addr.pinCode]
      .filter(Boolean)
      .join(", ") || addr.formattedAddress || "Address not set";
  }

  function updateHeaderAddress() {
    const shortText = formatShortAddress(state.profile.addressInformation || {});
    $("mobLocationText").textContent = shortText;
    $("deskLocationText").textContent = shortText;
    $("bookAddressPreview").value = formatFullAddress(state.profile.addressInformation || {});
  }

  function escapeHtml(v) {
    return String(v || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  /* ── NAVIGATION & CATEGORIES ─────────────────────────────────────────── */
  function switchView(nav) {
    state.activeNav = nav;
    document.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-nav") === nav);
    });
    $("viewHome").classList.toggle("hidden", nav !== "home");
    $("viewServices").classList.toggle("hidden", nav !== "services");
    $("viewDoctors")?.classList.toggle("hidden", nav !== "doctors");
    $("viewBookings").classList.toggle("hidden", nav !== "bookings");
    $("viewProfile").classList.toggle("hidden", nav !== "profile");
    document.querySelector(".desk-utility-wrap")?.classList.remove("open");

    if (nav === "services") renderServicesGrid($("allServicesGrid"), $("allServicesHeading"));
    if (nav === "doctors") {
      if (!state.doctors.length) loadHomeVisitDoctors().then(renderHomeVisitDoctors).catch(() => renderHomeVisitDoctors());
      else renderHomeVisitDoctors();
    }
    if (nav === "bookings") renderBookings();
    if (nav === "profile") renderProfile();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function filterServices() {
    const q = state.searchQuery.trim().toLowerCase();
    const catSet = CATEGORY_GROUPS[state.activeCategory] || null;
    return state.services.filter((s) => {
      if (s.isActive === false) return false;
      if (state.only24x7 && !s.isAvailable24x7) return false;
      if (state.activeCategory !== "All") {
        if (catSet ? !catSet.has(s.category) : s.category !== state.activeCategory) return false;
      }
      if (q) {
        const hay = `${s.serviceName || ""} ${s.category || ""} ${s.categoryLabel || ""} ${s.description || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function getServiceCardImage(s = {}) {
    const name = `${s.serviceName || ""} ${s.description || ""}`.toLowerCase();
    const cat = s.category || "";

    if (/dressing|wound|suture|ulcer|pressure sore|staple/.test(name) || cat === "Wound Care") {
      return "card_bandage_transparent.png";
    }
    if (/injection|iv |intravenous|cannula|saline|infusion/.test(name) || cat === "Injection & IV") {
      return "card_syringe_iv_transparent.png";
    }
    if (/ecg|oximetry|glucose|blood pressure|blood sample|urine sample|vitals|vital signs/.test(name) || cat === "Diagnostics") {
      return "card_diagnostics_transparent.png";
    }
    if (/physiotherapy|rehab|stroke|orthopaedic|geriatric|pain|walking support|mobility/.test(name) || cat === "Physiotherapy") {
      return "card_physio_transparent.png";
    }
    if (/catheter|ryles|ng tube|urinary/.test(name) || cat === "Catheter & Tube") {
      return "card_emergency_shield_transparent.png";
    }
    if (/elderly|attendant|overnight|bed bath|feeding|diaper|hygiene|grooming/.test(name) || cat === "Elderly Care") {
      return "card_elderly_transparent.png";
    }
    if (/post-op|post-surgery|recovery|discharge|newborn|mother|postnatal|breastfeeding/.test(name) || cat === "Post-Operative" || cat === "Mother & Baby") {
      return "card_house_check_transparent.png";
    }
    return "card_nurse_cap_transparent.png";
  }

  function renderServiceCategoryPills() {
    const wrap = $("servicesCategoryPills");
    if (!wrap) return;
    const activeServices = state.services.filter((s) => s.isActive !== false);
    const counts = new Map();
    activeServices.forEach((s) => counts.set(s.category || "General", (counts.get(s.category || "General") || 0) + 1));

    const items = [["All", activeServices.length], ...counts.entries()];
    wrap.innerHTML = items.map(([cat, count]) => `
      <button type="button" class="svc-cat-pill ${state.activeCategory === cat ? "active" : ""}" data-svc-cat="${escapeHtml(cat)}">
        ${escapeHtml(cat)}<span>(${count})</span>
      </button>
    `).join("");

    wrap.querySelectorAll("[data-svc-cat]").forEach((btn) => {
      btn.addEventListener("click", () => setCategory(btn.getAttribute("data-svc-cat")));
    });
  }

  function renderServicesGrid(container, headingEl) {
    renderServiceCategoryPills();
    const list = filterServices();
    if (headingEl) {
      headingEl.textContent = state.searchQuery
        ? `Results for "${state.searchQuery}"`
        : state.activeCategory === "All"
          ? "All CareWell Home Services"
          : `${state.activeCategory} Services`;
    }
    if ($("servicesCountBadge")) $("servicesCountBadge").textContent = `${list.length} services`;

    if (!list.length) {
      container.innerHTML = `<div style="grid-column:1/-1;background:rgba(255,255,255,0.85);border-radius:18px;text-align:center;padding:34px 20px;color:#475569;font-size:14px;">No matching healthcare services found. Clear filters or try another category.</div>`;
      return;
    }

    container.innerHTML = list.map((s) => `
      <article class="svc-card">
        <div>
          <div class="svc-top">
            <div class="svc-top-left">
              <div class="svc-card-media" aria-hidden="true">
                <img src="${getServiceCardImage(s)}" class="svc-card-img" loading="lazy" alt="" />
              </div>
              <span class="svc-cat">${escapeHtml(s.categoryLabel || s.category)}</span>
            </div>
            ${s.isAvailable24x7 ? '<span class="svc-247">&#9679; 24/7</span>' : ""}
          </div>
          <div class="svc-body" style="margin-top:12px;">
            <h3 class="svc-name">${escapeHtml(s.serviceName)}</h3>
            <p class="svc-desc">${escapeHtml(s.description)}</p>
          </div>
        </div>
        <div class="svc-bottom">
          <div class="svc-price">&#8377;${Number(s.finalPrice ?? s.price ?? 0)} <small>/ ${escapeHtml(s.priceUnit || "Visit")}</small></div>
          <button type="button" class="btn-blue book-svc-btn" data-svc-id="${escapeHtml(s._id || s.serviceName)}">Book Now</button>
        </div>
      </article>
    `).join("");

    container.querySelectorAll(".book-svc-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-svc-id");
        const svc = state.services.find((x) => (x._id || x.serviceName) === key);
        if (svc) openServiceBookingModal(svc);
      });
    });
  }

  function setCategory(cat) {
    state.activeCategory = cat;
    document.querySelectorAll("[data-category]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-category") === cat);
    });
    const showFiltered = cat !== "All" || state.searchQuery.trim().length > 0;
    if (showFiltered && state.activeNav !== "services") {
      switchView("services");
      return;
    }
    if (state.activeNav === "services") renderServicesGrid($("allServicesGrid"), $("allServicesHeading"));
  }

  function applySearch(val) {
    state.searchQuery = val;
    $("mobSearchInput").value = val;
    $("deskSearchInput").value = val;
    if ($("svcSectionSearchInput")) $("svcSectionSearchInput").value = val;
    $("mobClearSearchBtn").classList.toggle("show", Boolean(val));
    $("deskClearSearchBtn").classList.toggle("show", Boolean(val));
    $("svcSectionClearBtn")?.classList.toggle("show", Boolean(val));

    const showFiltered = Boolean(val.trim()) || state.activeCategory !== "All";
    if (showFiltered && state.activeNav !== "services") {
      switchView("services");
      return;
    }
    if (state.activeNav === "services") renderServicesGrid($("allServicesGrid"), $("allServicesHeading"));
  }

  function hydratePromosWithRealCatalog() {
    if (!state.services.length) return;
    const minPrice = (catNames) => {
      const prices = state.services
        .filter((s) => catNames.includes(s.category) && Number(s.finalPrice ?? s.price) > 0)
        .map((s) => Number(s.finalPrice ?? s.price));
      return prices.length ? Math.min(...prices) : null;
    };

    const p1 = minPrice(["Basic Nursing"]);
    const p2 = minPrice(["Diagnostics", "Basic Nursing"]);
    const p3 = minPrice(["Injection & IV"]);
    const p4 = minPrice(["Wound Care"]);
    if (p1) $("promoPrice1").innerHTML = `From <b>&#8377;${p1}</b>`;
    if (p2) $("promoPrice2").innerHTML = `From <b>&#8377;${p2}</b>`;
    if (p3) $("promoPrice3").innerHTML = `From <b>&#8377;${p3}</b>`;
    if (p4) $("promoPrice4").innerHTML = `From <b>&#8377;${p4}</b>`;

    const activeCoupon = state.coupons[0];
    if (activeCoupon) {
      const cVal = Number(activeCoupon.discountAmount ?? activeCoupon.discountValue ?? 0);
      $("offerTopBadge").textContent = activeCoupon.code || "CAREWELL OFFERS";
      const valText = activeCoupon.discountType === "percent"
        ? `${cVal}% OFF`
        : `&#8377;${cVal} OFF`;
      $("offerMainTitle").innerHTML = valText;
      $("offerSubNote").textContent = activeCoupon.name || activeCoupon.title || "SPECIAL OFFER";
    } else {
      const globalMin = minPrice(state.services.map((s) => s.category));
      if (globalMin) $("offerMainTitle").textContent = `₹${globalMin}`;
    }
  }

  /* ── BOOKINGS, DOCTORS, WALLET, RAZORPAY & LIVE VERIFICATION PASS ───── */
  async function loadHomeVisitDoctors() {
    try {
      const res = await api("/api/bookings/doctors/home-visit");
      if (res?.ok && Array.isArray(res.doctors)) {
        state.doctors = res.doctors;
      }
    } catch {}
  }

  function renderDoctorSpecialtyPills() {
    const pillsHost = $("doctorSpecialtyPills");
    if (!pillsHost) return;
    const specs = ["All", ...Array.from(new Set(state.doctors.map((d) => d.specialty || "General Physician").filter(Boolean)))];
    pillsHost.innerHTML = specs.map((sp) => `
      <button type="button" class="svc-cat-pill ${state.activeDoctorSpecialty === sp ? "active" : ""}" data-doc-spec="${escapeHtml(sp)}">${escapeHtml(sp)}</button>
    `).join("");
    pillsHost.querySelectorAll("[data-doc-spec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeDoctorSpecialty = btn.getAttribute("data-doc-spec") || "All";
        renderHomeVisitDoctors();
      });
    });
  }

  function renderHomeVisitDoctors() {
    const grid = $("homeVisitDoctorsGrid");
    const heading = $("allDoctorsHeading");
    const badge = $("doctorsCountBadge");
    if (!grid) return;

    renderDoctorSpecialtyPills();
    const q = state.doctorSearchQuery.trim().toLowerCase();
    const filtered = state.doctors.filter((doc) => {
      if (doc.homeVisit !== true) return false;
      const spec = doc.specialty || "General Physician";
      if (state.activeDoctorSpecialty !== "All" && spec !== state.activeDoctorSpecialty) return false;
      if (q) {
        const hay = `${doc.name || ""} ${doc.doctorId || ""} ${spec} ${doc.clinicName || ""} ${doc.clinicAddress || ""} ${doc.nearestStation || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (heading) {
      heading.textContent = state.activeDoctorSpecialty === "All"
        ? "CareWell Home-Visit Doctors"
        : `${state.activeDoctorSpecialty} — Home Visits`;
    }
    if (badge) badge.textContent = `${filtered.length} Available`;

    if (!filtered.length) {
      grid.innerHTML = `
        <div class="svc-card" style="grid-column:1/-1;text-align:center;padding:34px 20px;">
          <strong>No matching Home-Visit CareWell Doctors found.</strong>
          <p style="margin:6px 0 0;font-size:13px;color:#475569;">Only doctors who enabled Home Visits during registration appear here. Try clearing your filter or broadcast to the nearest doctor.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = filtered.map((doc) => {
      const initials = escapeHtml((doc.name || "D").trim().charAt(0).toUpperCase());
      const avatarInner = doc.photo
        ? `<img src="${escapeHtml(doc.photo)}" alt="${escapeHtml(doc.name)}" />`
        : initials;
      const baseFee = Number(doc.baseFee || 300);
      const platformFee = Number(doc.platformFee || 0);
      const platformFeePct = Number(doc.platformFeePercent || 0);
      const totalFee = Number(doc.consultationFee || (baseFee + platformFee));
      return `
        <article class="doc-visit-card">
          <div>
            <div class="doc-card-head">
              <div class="doc-avatar-wrap">${avatarInner}</div>
              <div style="flex:1;min-width:0;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <span class="doc-hv-badge">&#10003; Home Visit</span>
                  <span class="svc-cat">${escapeHtml(doc.doctorId || "CareWell MD")}</span>
                </div>
                <h3 class="svc-name" style="margin-top:6px;">Dr. ${escapeHtml(doc.name)}</h3>
                <div style="font-size:12.5px;font-weight:700;color:#0b4f8c;margin-top:2px;">${escapeHtml(doc.specialty || "General Physician")}</div>
              </div>
            </div>

            <div class="doc-meta-row" style="margin-top:12px;">
              ${doc.experience ? `<span class="doc-meta-chip">${escapeHtml(doc.experience)} yrs exp</span>` : ""}
              ${doc.clinicName ? `<span class="doc-meta-chip">${escapeHtml(doc.clinicName)}</span>` : ""}
              ${doc.nearestStation ? `<span class="doc-meta-chip">Near ${escapeHtml(doc.nearestStation)}</span>` : ""}
              ${doc.workingTime ? `<span class="doc-meta-chip">${escapeHtml(doc.workingTime)}</span>` : ""}
            </div>
          </div>

          <div class="svc-bottom">
            <div style="display:flex;flex-direction:column;gap:2px;">
              <span class="svc-price">&#8377;${totalFee} <small>/ Home Visit</small></span>
              ${platformFee > 0 ? `<span style="font-size:11px;font-weight:700;color:#475569;">&#8377;${baseFee} + &#8377;${platformFee} Platform Fee (${platformFeePct}%)</span>` : ""}
            </div>
            <button type="button" class="btn-blue book-doctor-card-btn" data-doctor-id="${escapeHtml(doc.doctorId)}">Book Doctor &rarr;</button>
          </div>
        </article>
      `;
    }).join("");

    grid.querySelectorAll(".book-doctor-card-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const docId = btn.getAttribute("data-doctor-id");
        const doc = state.doctors.find((d) => String(d.doctorId) === String(docId)) || null;
        openDoctorBookingModal(doc);
      });
    });
  }

  function openDoctorBookingModal(doctorOrNull) {
    if (!doctorOrNull || !doctorOrNull.doctorId) {
      showToast("Please select a Home-Visit CareWell Doctor card first.");
      return;
    }
    state.bookingMode = "doctor";
    state.selectedDoctor = doctorOrNull;
    const baseFee = Number(doctorOrNull.baseFee || 300);
    const platformFee = Number(doctorOrNull.platformFee || 0);
    const platformFeePct = Number(doctorOrNull.platformFeePercent || 0);
    const totalFee = Number(doctorOrNull.consultationFee || (baseFee + platformFee));
    state.selectedService = {
      _id: "",
      serviceName: `Doctor Home Consultation — ${doctorOrNull.name.startsWith("Dr") ? doctorOrNull.name : "Dr. " + doctorOrNull.name}`,
      category: doctorOrNull.specialty || "General Physician",
      baseFee,
      platformFee,
      platformFeePercent: platformFeePct,
      price: totalFee,
      priceUnit: "Home Visit",
    };

    $("svcModalTitle").textContent = "Send Request to Home-Visit Doctor";
    const avatar = doctorOrNull.photo
      ? `<img src="${escapeHtml(doctorOrNull.photo)}" style="width:100%;height:100%;object-fit:cover;border-radius:14px;" alt="" />`
      : `<span style="font-weight:800;font-size:18px;color:#fff;">${escapeHtml(doctorOrNull.name.charAt(0).toUpperCase())}</span>`;
    const docTitle = doctorOrNull.name.toLowerCase().startsWith("dr") ? doctorOrNull.name : `Dr. ${doctorOrNull.name}`;
    const subTitle = `${escapeHtml(docTitle)} (${escapeHtml(doctorOrNull.specialty || "General Physician")}) &bull; ${escapeHtml(doctorOrNull.clinicName || "CareWell Home Visit")}`;

    $("svcModalBody").innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">
        <div class="doc-avatar-wrap" style="width:54px;height:54px;">${avatar}</div>
        <div>
          <p style="margin:0 0 6px;font-weight:600;color:var(--navy-950);">${subTitle}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span class="doc-hv-badge">&#10003; Home Visit</span>
            <strong style="color:#0b4f8c;font-size:15px;">Total: &#8377;${totalFee} / Home Visit</strong>
          </div>
          ${platformFee > 0 ? `
            <div style="margin-top:8px;background:#f0f7ff;border:1px solid #bfdbfe;border-radius:10px;padding:8px 11px;font-size:12px;color:#1e3a8a;display:flex;flex-direction:column;gap:3px;">
              <div style="display:flex;justify-content:space-between;gap:16px;"><span>Doctor Consultation Fee</span><strong>&#8377;${baseFee}</strong></div>
              <div style="display:flex;justify-content:space-between;gap:16px;"><span>Platform Fee (${platformFeePct}%)</span><strong>+&#8377;${platformFee}</strong></div>
              <div style="display:flex;justify-content:space-between;gap:16px;border-top:1px dashed #93c5fd;padding-top:4px;font-weight:800;"><span>Total Payable</span><span>&#8377;${totalFee}</span></div>
            </div>
          ` : ""}
        </div>
      </div>
    `;
    $("bookAddressPreview").value = formatFullAddress(state.profile.addressInformation || {});
    if ($("bookAutoTimePreview")) $("bookAutoTimePreview").textContent = formatCurrentBookingDateTime();
    $("bookConfirmPromptBox").classList.add("hidden");
    $("confirmBookBtn").textContent = `Send Request to This Doctor (₹${totalFee})`;
    $("confirmBookBtn").classList.remove("hidden");
    $("serviceModal").classList.add("open");
  }

  function openServiceBookingModal(svc) {
    state.bookingMode = "nurse";
    state.selectedDoctor = null;
    state.selectedService = svc;
    $("svcModalTitle").textContent = svc.serviceName;
    $("svcModalBody").innerHTML = `
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px;">
        <div class="svc-card-media" style="width:54px;height:54px;">
          <img src="${getServiceCardImage(svc)}" class="svc-card-img" style="width:42px;height:42px;" alt="" />
        </div>
        <div>
          <p style="margin:0 0 6px;">${escapeHtml(svc.description)}</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <span class="svc-cat">${escapeHtml(svc.categoryLabel || svc.category)}</span>
            <strong style="color:#0b4f8c;font-size:15px;">&#8377;${Number(svc.finalPrice ?? svc.price ?? 0)} / ${escapeHtml(svc.priceUnit || "Visit")}</strong>
          </div>
        </div>
      </div>
    `;
    $("bookAddressPreview").value = formatFullAddress(state.profile.addressInformation || {});
    if ($("bookAutoTimePreview")) $("bookAutoTimePreview").textContent = formatCurrentBookingDateTime();
    $("bookConfirmPromptBox").classList.add("hidden");
    $("confirmBookBtn").textContent = "Confirm Booking";
    $("confirmBookBtn").classList.remove("hidden");
    $("serviceModal").classList.add("open");
  }

  function bookingStatusMeta(b) {
    const isDoc = b.bookingType === "doctor";
    const map = {
      searching_nurse: { label: "Finding CareWell Nurse...", cls: "searching" },
      searching_doctor: { label: "Awaiting Doctor Response...", cls: "searching" },
      nurse_accepted: { label: "Nurse Assigned — Pay to Confirm", cls: "accepted" },
      doctor_accepted: { label: `Doctor Confirmed — Pay ₹${Number(b.price || 300)}`, cls: "accepted" },
      doctor_rejected: { label: "Doctor Unavailable", cls: "cancelled" },
      no_provider_found: { label: "No Clinician Available", cls: "cancelled" },
      paid_awaiting_arrival: { label: isDoc ? "Upcoming Treatment — Doctor En Route" : "Prepaid — Nurse En Route", cls: "prepaid" },
      treatment_started: { label: "Treatment In Progress", cls: "started" },
      awaiting_completion_code: { label: "End? — Share 3-Char Code", cls: "started" },
      completed: { label: "Completed", cls: "completed" },
      cancelled: { label: "Cancelled", cls: "cancelled" },
    };
    return map[b.status] || { label: b.status || "Active", cls: "searching" };
  }

  function buildEndVerificationBlockHtml(b) {
    const staffRole = b.bookingType === "doctor" ? "Doctor" : "Nurse";
    if (b.status === "awaiting_completion_code" && b.completionCode) {
      return `
        <div class="cw-end-prompt-card" style="margin-top:12px;border-radius:16px;padding:14px 16px;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;border:1.5px solid #60a5fa;box-shadow:0 10px 26px rgba(15,23,42,0.22);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span style="display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:999px;background:#fef08a;color:#713f12;font-size:11.5px;font-weight:900;letter-spacing:0.04em;">
              &#128276; End? &bull; Action Required
            </span>
            <span style="font-size:11.5px;color:#bfdbfe;font-weight:700;">${staffRole} requested visit completion</span>
          </div>
          <p style="margin:9px 0 10px;font-size:12.5px;line-height:1.45;color:#e2e8f0;">
            Has your CareWell ${staffRole.toLowerCase()} completed your treatment? Give this <strong>3-character code</strong> to the ${staffRole.toLowerCase()} to end the visit:
          </p>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;background:rgba(255,255,255,0.1);border:1px solid rgba(147,197,253,0.4);border-radius:12px;padding:10px 14px;">
            <div>
              <div style="font-size:10px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:#93c5fd;">3-Char Completion Code</div>
              <div style="font-size:28px;font-weight:900;letter-spacing:0.26em;color:#ffffff;font-family:'Courier New',monospace;line-height:1.15;">${escapeHtml(b.completionCode)}</div>
            </div>
            <button type="button" class="copy-end-code-btn" data-code="${escapeHtml(b.completionCode)}" style="border:none;border-radius:10px;padding:8px 14px;background:#ffffff;color:#0f172a;font-size:12px;font-weight:800;cursor:pointer;">
              Copy Code
            </button>
          </div>
          <div style="margin-top:11px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <span style="font-size:11px;color:#cbd5e1;">Treatment still ongoing? Do NOT share the code.</span>
            <button type="button" class="service-not-ended-btn" data-booking-id="${escapeHtml(b._id)}" style="border:1.5px solid #fca5a5;border-radius:10px;padding:8px 14px;background:#dc2626;color:#ffffff;font-size:12px;font-weight:800;cursor:pointer;box-shadow:0 4px 12px rgba(220,38,38,0.35);">
              Service Not Ended Now?
            </button>
          </div>
        </div>
      `;
    }
    if (b.helpTicketRaised && b.helpTicketCode) {
      return `
        <div style="margin-top:10px;border-radius:12px;padding:10px 13px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12px;font-weight:700;">
          &#128680; Help Ticket Raised (#${escapeHtml(b.helpTicketCode)}) &bull; CareWell Support & Head Nurse notified that service has not ended yet.
        </div>
      `;
    }
    return "";
  }

  function buildPassCardHtml(b) {
    if (b.paymentStatus !== "Prepaid" || !b.verificationCode) return "";
    const qrSrc = b.qrDataUrl || "";
    const isStarted = ["treatment_started", "awaiting_completion_code", "completed"].includes(b.status);
    const isDoc = b.bookingType === "doctor";
    const staffRole = isDoc ? "Doctor" : "Nurse";
    const bookedDt = b.preferredTime || (b.createdAt ? formatCurrentBookingDateTime(b.createdAt) : "Live");
    const paidDt = b.paidAt ? formatCurrentBookingDateTime(b.paidAt) : bookedDt;
    return `
      <div class="carewell-pass-card">
        <div class="pass-brand-bar">
          <div class="pass-brand-left">
            <img src="carewell_brand_transparent.png" alt="CareWell Logo" />
            <div>
              <div style="font-size:14px;font-weight:800;">CareWell Verified Treatment Pass</div>
              <div style="font-size:11px;opacity:0.88;">${escapeHtml(b.bookingCode || "")} &bull; Booked: ${escapeHtml(bookedDt)}</div>
            </div>
          </div>
          <span class="prepaid-pill">&#10003; PREPAID</span>
        </div>

        <div class="pass-ticket-divider" aria-hidden="true"></div>

        <div class="pass-ticket-body">
          <div class="pass-split-grid">
            <div class="pass-qr-wrap">
              ${qrSrc
                ? `<img src="${qrSrc}" alt="CareWell Verification QR Code" />`
                : `<span style="font-size:12px;color:#64748b;">QR Loading...</span>`}
              <span style="font-size:10.5px;font-weight:700;color:#0b4f8c;">${staffRole} QR Scan</span>
            </div>
            <div class="pass-code-panel">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-size:11px;font-weight:800;color:#0b4f8c;text-transform:uppercase;letter-spacing:0.05em;">Alpha-Numeric Code</span>
                <span style="font-size:11px;font-weight:700;color:#15803d;">Paid: ${escapeHtml(paidDt)}</span>
              </div>
              <div class="pass-alpha-code">${escapeHtml(b.verificationCode)}</div>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="font-size:12px;color:#334155;">${escapeHtml(b.serviceName)} &bull; <strong>&#8377;${Number(b.price || 0)} Prepaid</strong></span>
                <button type="button" class="btn-blue copy-pass-code-btn" data-code="${escapeHtml(b.verificationCode)}" style="padding:7px 14px;font-size:11.5px;">Copy Code</button>
              </div>
            </div>
          </div>

          <div class="pass-active-banner ${isStarted ? "verified" : "awaiting"}">
            ${isStarted ? "" : '<span class="pass-live-dot" aria-hidden="true"></span>'}
            <span>
              ${isStarted
                ? `&#10003; Code Verified by ${staffRole} — Treatment Started!`
                : `ACTIVE PASS: Share this QR Code or Alpha-Numeric Code with your CareWell ${staffRole} on arrival to begin consultation/treatment.`}
            </span>
          </div>
          ${buildEndVerificationBlockHtml(b)}
        </div>
      </div>
    `;
  }

  function renderBookingCardHtml(b) {
    const meta = bookingStatusMeta(b);
    const id = String(b._id || "");
    const isDoc = b.bookingType === "doctor";
    const bookingCoupons = state.appliedCoupons || (state.appliedCoupons = {});
    const appliedCpn = bookingCoupons[id] || null;
    const grossPrice = Number(b.price || 0);
    const payableNow = appliedCpn ? Number(appliedCpn.payableAmount ?? grossPrice) : grossPrice;
    const appliedTagHtml = appliedCpn
      ? `<span style="font-size:11px;font-weight:800;color:#059669;background:#ecfdf5;border:1px solid #a7f3d0;padding:3px 9px;border-radius:999px;">&#127991; ${escapeHtml(appliedCpn.code)} (&minus;&#8377;${Number(appliedCpn.discountApplied || 0)})</span>`
      : "";
    const prepaidCouponBadge = (b.status !== "doctor_accepted" && b.status !== "nurse_accepted" && b.couponCode)
      ? `<div style="margin-top:8px;display:inline-flex;align-items:center;gap:6px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;font-size:11.5px;font-weight:800;padding:4px 10px;border-radius:999px;">&#127991; Coupon ${escapeHtml(b.couponCode)} saved &#8377;${Number(b.couponDiscountAmount || 0)} &bull; Paid &#8377;${Number(b.finalPaidAmount || b.price || 0)}</div>`
      : "";

    const assignedHtml = isDoc
      ? (b.doctorName && b.status !== "doctor_rejected" ? `
        <div class="nurse-assigned-box">
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,#0b4f8c,#1896f2);color:#fff;display:grid;place-items:center;font-weight:800;font-size:15px;">
              ${escapeHtml((b.doctorName || "D").charAt(0).toUpperCase())}
            </div>
            <div>
              <div style="font-size:13.5px;font-weight:800;color:var(--navy-950);">${escapeHtml(b.doctorName.startsWith("Dr") ? b.doctorName : "Dr. " + b.doctorName)} <span style="font-size:11px;font-weight:700;color:#0369a1;">(${escapeHtml(b.doctorId || "Verified Doctor")})</span></div>
              <div style="font-size:12px;color:#475569;">${escapeHtml(b.doctorSpecialty || "General Physician")}${b.doctorClinicName ? ` &bull; ${escapeHtml(b.doctorClinicName)}` : ""} &bull; Exp: ${escapeHtml(b.doctorExperience || "Verified")} yrs</div>
            </div>
          </div>
          ${b.status === "doctor_accepted"
            ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                 ${appliedTagHtml}
                 <button type="button" class="btn-blue open-billing-btn" data-booking-id="${escapeHtml(id)}" style="background:linear-gradient(135deg,#072654,#3395ff);">Proceed to Pay &#8377;${payableNow} &rarr;</button>
               </div>`
            : `<span style="font-size:11.5px;font-weight:700;color:#15803d;">Confirmed Home-Visit Doctor</span>`}
        </div>
        ${prepaidCouponBadge}
      ` : "")
      : (b.nurseName ? `
        <div class="nurse-assigned-box">
          <div style="display:flex;align-items:center;gap:10px;">
            <div style="width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,#0b4f8c,#1896f2);color:#fff;display:grid;place-items:center;font-weight:800;font-size:15px;">
              ${escapeHtml((b.nurseName || "N").charAt(0).toUpperCase())}
            </div>
            <div>
              <div style="font-size:13.5px;font-weight:800;color:var(--navy-950);">${escapeHtml(b.nurseName)} <span style="font-size:11px;font-weight:700;color:#0369a1;">(${escapeHtml(b.nurseId || "Verified Nurse")})</span></div>
              <div style="font-size:12px;color:#475569;">${escapeHtml(b.nurseSpecialty || "CareWell Home Care Nurse")} &bull; Exp: ${escapeHtml(b.nurseExperience || "Verified")} yrs</div>
            </div>
          </div>
          ${b.status === "nurse_accepted"
            ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                 ${appliedTagHtml}
                 <button type="button" class="btn-blue open-billing-btn" data-booking-id="${escapeHtml(id)}" style="background:linear-gradient(135deg,#072654,#3395ff);">Proceed to Pay &#8377;${payableNow} &rarr;</button>
               </div>`
            : `<span style="font-size:11.5px;font-weight:700;color:#15803d;">Assigned CareWell Nurse</span>`}
        </div>
        ${prepaidCouponBadge}
      ` : "");

    const isSearching = b.status === "searching_nurse" || b.status === "searching_doctor";
    const searchingHtml = b.status === "searching_doctor"
      ? `
      <div class="wait-doc-inline-banner">
        <div style="display:flex;align-items:center;gap:12px;">
          <div style="position:relative;width:44px;height:44px;display:grid;place-items:center;flex-shrink:0;">
            <span class="wait-halo-ring" style="border-color:rgba(147,197,253,0.7);"></span>
            <div style="width:32px;height:32px;border-radius:50%;background:#ffffff;color:#0b4f8c;display:grid;place-items:center;z-index:2;box-shadow:0 0 12px rgba(59,130,246,0.5);">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
            </div>
          </div>
          <div>
            <div style="font-size:13.5px;font-weight:800;color:#ffffff;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span>Waiting for Doctor Confirmation</span>
              <span class="wait-pulse-dots" style="padding:3px 9px;"><i></i><i></i><i></i></span>
            </div>
            <div style="font-size:11.5px;color:#bae6fd;margin-top:2px;">Broadcasted to all on-duty Doctors &bull; First to accept wins &bull; &#8377;${Number(b.price || 300)}${Number(b.cutAmount || 0) > 0 ? ` (₹${Number(b.basePrice || 300)} + ₹${Number(b.cutAmount)} Platform Fee)` : ""}</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-blue open-tracker-btn" data-booking-id="${escapeHtml(id)}" style="background:#ffffff;color:#061c3d;padding:7px 14px;font-size:12px;">Waiting Status &rarr;</button>
          <button type="button" class="modal-close cancel-booking-btn" data-booking-id="${escapeHtml(id)}" style="width:auto;padding:7px 13px;border-radius:999px;font-size:12px;font-weight:700;background:rgba(255,255,255,0.14);color:#fecaca;">Cancel</button>
        </div>
      </div>
    `
      : b.status === "searching_nurse"
        ? `
      <div class="find-inline-banner">
        <div style="display:flex;align-items:center;gap:12px;">
          <div style="position:relative;width:44px;height:44px;display:grid;place-items:center;flex-shrink:0;">
            <span class="find-radar-ring" style="border-color:rgba(125,211,252,0.75);"></span>
            <div style="width:32px;height:32px;border-radius:50%;background:#ffffff;padding:5px;display:grid;place-items:center;z-index:2;box-shadow:0 0 14px rgba(56,189,248,0.65);">
              <img src="carewell_brand_transparent.png" style="width:100%;height:100%;object-fit:contain;" alt="" />
            </div>
          </div>
          <div>
            <div style="font-size:13.5px;font-weight:800;color:#ffffff;">Finding Verified CareWell Nurse...</div>
            <div style="font-size:11.5px;color:#bae6fd;margin-top:2px;">Broadcasted to nearby CareWell Nurses &bull; Live Alerts Active</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-blue open-tracker-btn" data-booking-id="${escapeHtml(id)}" style="background:#ffffff;color:#061c3d;padding:7px 14px;font-size:12px;">Open Live Radar &rarr;</button>
          <button type="button" class="modal-close cancel-booking-btn" data-booking-id="${escapeHtml(id)}" style="width:auto;padding:7px 13px;border-radius:999px;font-size:12px;font-weight:700;background:rgba(255,255,255,0.14);color:#fecaca;">Cancel</button>
        </div>
      </div>
    `
        : "";

    const rejectedHtml = b.status === "doctor_rejected" ? `
      <div style="background:#fef2f2;border:1.5px solid #fecaca;color:#991b1b;border-radius:14px;padding:12px 14px;font-size:13px;line-height:1.48;font-weight:600;">
        ${escapeHtml(b.rejectionMessage || "It seems like Doctor is not able to take this request at this moment we will request you to check and book in some time")}
      </div>
    ` : b.status === "no_provider_found" ? `
      <div style="background:#fff7ed;border:1.5px solid #fed7aa;color:#9a3412;border-radius:14px;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div style="display:flex;flex-direction:column;gap:3px;max-width:520px;">
          <strong style="font-size:13.5px;color:#7c2d12;">${b.bookingType === "doctor" ? "No CareWell Doctor Found Right Now" : "No CareWell Nurse Found Right Now"}</strong>
          <span style="font-size:12.5px;line-height:1.45;">${escapeHtml(b.rejectionMessage || "We could not find an available on-duty clinician within 70 seconds. Please try booking again shortly.")}</span>
        </div>
        <button type="button" class="btn-blue retry-booking-btn" data-booking-type="${escapeHtml(b.bookingType || "nurse")}" style="background:#ea580c;white-space:nowrap;padding:8px 14px;font-size:12px;">Try Again &rarr;</button>
      </div>
    ` : "";

    const isActiveBooking = ["searching_nurse", "searching_doctor", "nurse_accepted", "doctor_accepted", "paid_awaiting_arrival", "treatment_started", "awaiting_completion_code"].includes(b.status);
    return `
      <article class="booking-live-card ${isActiveBooking ? "" : "is-monochrome"}">
        <div class="bk-head-row">
          <div class="bk-left-info">
            <div class="svc-card-media" style="width:52px;height:52px;">
              <img src="${getServiceCardImage(b)}" class="svc-card-img" style="width:40px;height:40px;" alt="" />
            </div>
            <div>
              <div style="font-size:11.5px;font-weight:700;color:#0b4f8c;">${escapeHtml(b.bookingCode || "CareWell Booking")} &bull; ${escapeHtml(isDoc ? `Doctor Home Visit • ${b.category || "General"}` : (b.category || "Healthcare"))}</div>
              <strong style="font-size:16px;color:var(--navy-950);">${escapeHtml(b.serviceName)}</strong>
              <div style="font-size:12.5px;color:#475569;margin-top:2px;">&#8377;${Number(b.price || 0)} / ${escapeHtml(b.priceUnit || (isDoc ? "Home Visit" : "Visit"))}${isDoc && Number(b.cutAmount || 0) > 0 ? ` <span style="font-size:11px;font-weight:700;color:#0b4f8c;">(&#8377;${Number(b.basePrice || 300)} + &#8377;${Number(b.cutAmount)} Platform Fee)</span>` : ""} &bull; ${escapeHtml(b.preferredTime || "Immediate")}</div>
            </div>
          </div>
          <div class="bk-badges">
            ${b.paymentStatus === "Prepaid" ? '<span class="prepaid-pill">&#10003; PREPAID</span>' : ""}
            <span class="bk-status-pill ${meta.cls}">${escapeHtml(meta.label)}</span>
          </div>
        </div>

        <div style="font-size:12.5px;color:#475569;"><strong>Address:</strong> ${escapeHtml(b.address)}</div>
        ${searchingHtml}
        ${rejectedHtml}
        ${assignedHtml}
        ${buildPassCardHtml(b)}
      </article>
    `;
  }

  function getCouponEligibilityNote(c) {
    const serverStats = state.couponStats;
    const paidCount = serverStats
      ? Number(serverStats.paidBookingsCount || 0)
      : (state.bookings || []).filter((bk) => bk.paymentStatus === "Prepaid").length;
    const usedCodes = new Set(Array.isArray(serverStats?.usedCouponCodes) ? serverStats.usedCouponCodes.map((x) => String(x).toUpperCase()) : []);
    const codeUpper = String(c.code || "").toUpperCase();
    const elig = c.userEligibility || "any";

    if (usedCodes.has(codeUpper)) return { eligible: false, note: "Already used" };
    if (elig === "first" && (paidCount > 0 || serverStats?.alreadyUsedFirstTimeCoupon)) {
      return { eligible: false, note: "First purchase only" };
    }
    if (elig === "second" && paidCount !== 1) return { eligible: false, note: "2nd booking only" };
    if (elig === "third" && paidCount !== 2) return { eligible: false, note: "3rd booking only" };
    return { eligible: true, note: c.eligibilityLabel || "All Users" };
  }

  function renderBillingModalContent(booking, feedbackMsg = "", feedbackTone = "") {
    const body = $("billingModalBody");
    const sub = $("billingModalSub");
    if (!body || !booking) return;

    const id = String(booking._id || "");
    const isDoc = booking.bookingType === "doctor";
    const appliedCpn = state.appliedCoupons?.[id] || null;
    const grossPrice = Number(booking.price || 0);
    const baseFee = isDoc ? Number(booking.basePrice || 300) : grossPrice;
    const platformFee = isDoc ? Number(booking.cutAmount || 0) : 0;
    const platformPct = isDoc ? Number(booking.cutPercent || 0) : 0;
    const discountAmt = appliedCpn ? Number(appliedCpn.discountApplied || 0) : 0;
    const payableAmt = appliedCpn ? Number(appliedCpn.payableAmount ?? grossPrice) : grossPrice;
    const walletBal = Number(state.wallet.balance || 0);

    if (sub) sub.textContent = `${booking.bookingCode || "CareWell Booking"} • ${isDoc ? "Doctor Home Visit" : "Nurse Home Service"}`;

    const activeCoupons = (state.coupons || []).filter((c) => c && c.isActive !== false);
    const ticketsHtml = activeCoupons.length
      ? activeCoupons.map((c, idx) => {
          const isApplied = appliedCpn && appliedCpn.code === c.code;
          const eligInfo = getCouponEligibilityNote(c);
          const themeCls = `theme-${Number(c.colorTheme ?? idx) % 4}`;
          const stubMain = c.discountType === "percent" ? `${Number(c.discountAmount || 0)}%` : `&#8377;${Number(c.discountAmount || 0)}`;
          const validStr = c.durationLabel || (c.isUnlimited ? "No Time Limit" : "");
          return `
            <div class="cw-ticket-card ${themeCls} ${isApplied ? "is-applied" : ""} ${!eligInfo.eligible && !isApplied ? "is-ineligible" : ""}">
              <div class="cw-ticket-stub">
                <strong>${stubMain}</strong>
                <small>OFF</small>
              </div>
              <div class="cw-ticket-body">
                <div style="min-width:0;">
                  <div class="cw-ticket-title">${escapeHtml(c.name || "CareWell Offer")}</div>
                  <span class="cw-ticket-code-pill">${escapeHtml(c.code)}</span>
                  <div class="cw-ticket-meta">${escapeHtml(eligInfo.note)}${validStr ? ` &bull; ${escapeHtml(validStr)}` : ""}</div>
                </div>
                ${isApplied
                  ? `<button type="button" class="cw-ticket-action applied bill-remove-cpn-btn" data-booking-id="${escapeHtml(id)}">APPLIED &#10003;</button>`
                  : `<button type="button" class="cw-ticket-action bill-pick-cpn-btn" data-booking-id="${escapeHtml(id)}" data-coupon-code="${escapeHtml(c.code)}" ${eligInfo.eligible ? "" : "disabled"}>${eligInfo.eligible ? "APPLY" : "LOCKED"}</button>`}
              </div>
            </div>
          `;
        }).join("")
      : `<div style="font-size:12px;color:#64748b;text-align:center;padding:8px 4px;">No active CareWell coupons right now.</div>`;

    body.innerHTML = `
      <div class="bill-svc-summary">
        <div style="min-width:0;">
          <strong>${escapeHtml(booking.serviceName || "CareWell Service")}</strong>
          <span>${escapeHtml(isDoc ? (booking.doctorName || "CareWell Doctor") : (booking.nurseName || "CareWell Nurse"))} &bull; ${escapeHtml(booking.preferredTime || "Immediate")}</span>
        </div>
        <span style="font-size:15px;font-weight:900;color:#0b4f8c;white-space:nowrap;">&#8377;${grossPrice}</span>
      </div>

      <div class="bill-coupon-box">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:13px;color:var(--navy-950);">&#127991; Apply Coupon Code</strong>
          ${appliedCpn ? `<button type="button" class="bill-remove-cpn-btn" data-booking-id="${escapeHtml(id)}" style="border:none;background:none;color:#dc2626;font-size:11.5px;font-weight:800;cursor:pointer;">Remove</button>` : ""}
        </div>
        <div class="bill-coupon-input-row">
          <input type="text" id="billingCouponInput" value="${escapeHtml(appliedCpn?.code || "")}" placeholder="Enter coupon code (e.g. CARE50)" autocomplete="off" />
          <button type="button" class="bill-coupon-apply-btn" id="billingApplyCouponBtn">APPLY</button>
        </div>
        <div id="billingCouponFeedback" class="bill-coupon-feedback ${feedbackTone}">${escapeHtml(feedbackMsg)}</div>
        <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;color:#64748b;margin-top:2px;">Available Offers (${activeCoupons.length})</div>
        <div class="bill-coupons-list">${ticketsHtml}</div>
      </div>

      <div class="bill-breakdown-card">
        <strong style="font-size:13px;color:var(--navy-950);margin-bottom:2px;">Bill Details</strong>
        <div class="bill-row">
          <span>${isDoc ? "Doctor Consultation Fee" : "Service Charge"}</span>
          <strong>&#8377;${baseFee}</strong>
        </div>
        ${isDoc && platformFee > 0 ? `
          <div class="bill-row">
            <span>Platform Fee (${platformPct}%)</span>
            <strong>+&#8377;${platformFee}</strong>
          </div>
        ` : ""}
        ${appliedCpn ? `
          <div class="bill-row discount">
            <span>Coupon (${escapeHtml(appliedCpn.code)})</span>
            <span>&minus;&#8377;${discountAmt}</span>
          </div>
        ` : ""}
        <div class="bill-row total">
          <span>To Pay</span>
          <span>
            ${appliedCpn ? `<small style="font-size:12.5px;font-weight:600;color:#94a3b8;text-decoration:line-through;margin-right:6px;">&#8377;${grossPrice}</small>` : ""}
            &#8377;${payableAmt}
          </span>
        </div>
        ${appliedCpn ? `<div class="bill-savings-banner">&#127881; Yay! You save &#8377;${discountAmt} with ${escapeHtml(appliedCpn.code)}</div>` : ""}
      </div>

      <div class="bill-pay-actions">
        ${walletBal >= payableAmt ? `
          <button type="button" class="btn-blue" id="billingPayWalletBtn" style="background:linear-gradient(135deg,#16a34a,#059669);">
            Pay &#8377;${payableAmt} with CareWell Wallet (Bal: &#8377;${walletBal})
          </button>
        ` : ""}
        <button type="button" class="btn-blue" id="billingPayRazorpayBtn" style="background:linear-gradient(135deg,#072654,#3395ff);">
          Pay &#8377;${payableAmt} via Razorpay &rarr;
        </button>
      </div>
    `;

    $("billingApplyCouponBtn")?.addEventListener("click", () => {
      applyCouponInBilling(booking, $("billingCouponInput")?.value || "", $("billingApplyCouponBtn"));
    });
    $("billingCouponInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyCouponInBilling(booking, $("billingCouponInput")?.value || "", $("billingApplyCouponBtn"));
      }
    });
    body.querySelectorAll(".bill-pick-cpn-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyCouponInBilling(booking, btn.getAttribute("data-coupon-code") || "", btn);
      });
    });
    body.querySelectorAll(".bill-remove-cpn-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.appliedCoupons) delete state.appliedCoupons[id];
        renderBillingModalContent(booking, "", "");
        renderBookings();
      });
    });
    $("billingPayWalletBtn")?.addEventListener("click", async () => {
      const ok = await payBookingWithWallet(booking, $("billingPayWalletBtn"));
      if (ok) $("billingModal")?.classList.remove("open");
    });
    $("billingPayRazorpayBtn")?.addEventListener("click", async () => {
      $("billingModal")?.classList.remove("open");
      await launchRazorpayCheckoutForBooking(booking, null);
    });
  }

  async function applyCouponInBilling(booking, rawCode, btnEl) {
    const id = String(booking._id || "");
    const code = String(rawCode || "").trim().toUpperCase();
    if (!code) {
      renderBillingModalContent(booking, "Please enter a coupon code first.", "err");
      return;
    }
    const prev = btnEl ? btnEl.textContent : "";
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = "..."; }
    try {
      const res = await api("/api/coupons/validate", {
        method: "POST",
        body: { code, bookingId: id },
      });
      if (!res.ok || !res.coupon) throw new Error(res.message || "Invalid coupon code.");
      state.appliedCoupons = state.appliedCoupons || {};
      state.appliedCoupons[id] = {
        code: res.coupon.code,
        discountApplied: Number(res.discountApplied || 0),
        payableAmount: Number(res.payableAmount || 0),
        originalAmount: Number(res.originalAmount || 0),
      };
      showToast(res.message || `Coupon ${res.coupon.code} applied!`, "success");
      renderBillingModalContent(booking, res.message || `Coupon ${res.coupon.code} applied!`, "ok");
      renderBookings();
    } catch (err) {
      renderBillingModalContent(booking, err.message || "Coupon could not be applied.", "err");
    } finally {
      if (btnEl && btnEl.isConnected) { btnEl.disabled = false; btnEl.textContent = prev; }
    }
  }

  async function openBillingModal(booking) {
    if (!booking) return;
    state.activeBillingBookingId = String(booking._id || "");
    // Ensure fresh active coupons & server-verified purchase eligibility whenever user enters billing
    try {
      const [cpnRes, statRes] = await Promise.allSettled([
        api("/api/coupons?activeOnly=true"),
        api("/api/coupons/my-status"),
      ]);
      if (cpnRes.status === "fulfilled" && Array.isArray(cpnRes.value?.coupons)) {
        state.coupons = cpnRes.value.coupons;
      }
      if (statRes.status === "fulfilled" && statRes.value?.ok) {
        state.couponStats = statRes.value;
      }
    } catch {}
    renderBillingModalContent(booking);
    $("billingModal")?.classList.add("open");
  }

  function wireBookingDomActions(rootEl) {
    rootEl.querySelectorAll(".open-billing-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bk = state.bookings.find((x) => String(x._id) === btn.getAttribute("data-booking-id"));
        if (bk) openBillingModal(bk);
      });
    });
    rootEl.querySelectorAll(".pay-booking-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bk = state.bookings.find((x) => String(x._id) === btn.getAttribute("data-booking-id"));
        if (bk) launchRazorpayCheckoutForBooking(bk, btn);
      });
    });
    rootEl.querySelectorAll(".wallet-pay-booking-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bk = state.bookings.find((x) => String(x._id) === btn.getAttribute("data-booking-id"));
        if (bk) payBookingWithWallet(bk, btn);
      });
    });
    rootEl.querySelectorAll(".open-tracker-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bk = state.bookings.find((x) => String(x._id) === btn.getAttribute("data-booking-id"));
        if (bk) openBookingTrackerModal(bk);
      });
    });
    rootEl.querySelectorAll(".cancel-booking-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-booking-id");
        try {
          await api(`/api/bookings/${encodeURIComponent(id)}/cancel`, { method: "POST" });
          showToast("Booking cancelled.");
          await refreshBookingsAndWallet();
        } catch (err) {
          showToast(err.message || "Unable to cancel booking.");
        }
      });
    });
    rootEl.querySelectorAll(".retry-booking-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const type = btn.getAttribute("data-booking-type") || "nurse";
        $("bookingTrackerModal")?.classList.remove("open");
        switchView(type === "doctor" ? "doctors" : "services");
      });
    });
    rootEl.querySelectorAll(".copy-pass-code-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const code = btn.getAttribute("data-code") || "";
        try {
          await navigator.clipboard.writeText(code);
          showToast(`Verification code ${code} copied!`);
        } catch {
          showToast(`Code: ${code}`);
        }
      });
    });
  }

  function renderActivePassBanners() {
    const activePassBooking =
      state.bookings.find((b) => b.status === "awaiting_completion_code" && b.paymentStatus === "Prepaid") ||
      state.bookings.find((b) => b.status === "paid_awaiting_arrival" && b.paymentStatus === "Prepaid") ||
      state.bookings.find((b) => b.status === "treatment_started" && b.helpTicketRaised);
    renderGlobalEndPromptOverlay();
    const homeHost = $("homeActivePassBanner");
    const bkHost = $("bookingsActivePassHost");
    const bannerHtml = activePassBooking ? `
      <div class="active-pass-floating-strip">
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="pass-live-dot" aria-hidden="true"></span>
          <div>
            <div style="font-size:13px;font-weight:800;">Upcoming Treatment Ticket &bull; Code: <span style="font-family:monospace;background:rgba(255,255,255,0.18);padding:2px 8px;border-radius:6px;">${escapeHtml(activePassBooking.verificationCode)}</span></div>
            <div style="font-size:11.5px;opacity:0.9;">${escapeHtml(activePassBooking.serviceName)} &bull; Awaiting ${activePassBooking.bookingType === "doctor" ? "Doctor" : "Nurse"} QR/Code verification</div>
          </div>
        </div>
        <button type="button" class="btn-blue open-tracker-btn" data-booking-id="${escapeHtml(String(activePassBooking._id))}" style="background:#ffffff;color:#061c3d;">Open Treatment Ticket &rarr;</button>
      </div>
    ` : "";
    if (homeHost) {
      homeHost.innerHTML = bannerHtml;
      wireBookingDomActions(homeHost);
    }
    if (bkHost) {
      bkHost.innerHTML = bannerHtml;
      wireBookingDomActions(bkHost);
    }
  }

  function renderBookings() {
    renderActivePassBanners();
    const el = $("bookingsContainer");
    if (!state.bookings.length) {
      el.innerHTML = `<div style="text-align:center;padding:34px 16px;color:#475569;font-size:14px;">No service bookings yet. Select a CareWell home healthcare service to find a nurse immediately.</div>`;
    } else {
      el.innerHTML = state.bookings.map(renderBookingCardHtml).join("");
      wireBookingDomActions(el);
    }

    // Keep open tracker modal synced live if active
    if ($("bookingTrackerModal")?.classList.contains("open") && state.activeBookingId) {
      const activeBk = state.bookings.find((b) => String(b._id) === state.activeBookingId);
      if (activeBk) renderTrackerModalContent(activeBk);
    }
  }

  function formatSearchRemaining(bOrCreatedAt, searchExpiresAt) {
    const SEARCH_MS = 70 * 1000;
    const expiresMs = searchExpiresAt
      ? new Date(searchExpiresAt).getTime()
      : (bOrCreatedAt ? new Date(bOrCreatedAt).getTime() : Date.now()) + SEARCH_MS;
    const remSec = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
    const mm = String(Math.floor(remSec / 60)).padStart(2, "0");
    const ss = String(remSec % 60).padStart(2, "0");
    return { text: `${mm}:${ss}`, remSec };
  }

  function startTrackerElapsedClock(createdAt, searchExpiresAt) {
    if (startTrackerElapsedClock._t) clearInterval(startTrackerElapsedClock._t);
    let triggeredRefresh = false;
    const update = () => {
      const rem = formatSearchRemaining(createdAt, searchExpiresAt);
      const el = $("findNurseElapsedVal");
      if (el) el.textContent = `${rem.text} left`;
      if (rem.remSec === 0 && !triggeredRefresh) {
        triggeredRefresh = true;
        refreshBookingsAndWallet().catch(() => {});
      }
    };
    update();
    startTrackerElapsedClock._t = setInterval(update, 1000);
  }

  function buildWaitingForDoctorModalStageHtml(b) {
    const id = String(b._id || "");
    const bookedDt = b.preferredTime || (b.createdAt ? formatCurrentBookingDateTime(b.createdAt) : "Just Now");
    return `
      <div class="wait-doctor-stage">
        <span class="find-elapsed-pill">
          <span class="pass-live-dot" style="width:8px;height:8px;"></span>
          <span>Time Limit &bull; <strong id="findNurseElapsedVal">${formatSearchRemaining(b.createdAt, b.searchExpiresAt).text} left</strong></span>
        </span>

        <div class="wait-doctor-hub" aria-hidden="true">
          <span class="wait-halo-ring"></span>
          <span class="wait-halo-ring r2"></span>
          <div class="wait-doctor-core">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9"/>
              <polyline points="12 7 12 12 15.5 14"/>
            </svg>
          </div>
        </div>

        <div class="wait-pulse-dots" aria-hidden="true">
          <i></i><i></i><i></i>
          <span style="font-size:11.5px;font-weight:700;color:#e0f2fe;margin-left:4px;">Awaiting Doctor Response</span>
        </div>

        <div style="display:flex;flex-direction:column;gap:4px;">
          <strong style="font-size:18px;font-weight:800;letter-spacing:-0.02em;">Finding Available CareWell Doctor...</strong>
          <span style="font-size:12.5px;color:#bae6fd;max-width:340px;">Live request &amp; email sent to all on-duty Home-Visit doctors simultaneously. The first doctor to accept will be assigned to you.</span>
        </div>

        <div class="wait-progress-shimmer" aria-hidden="true"></div>
      </div>

      <div class="find-steps-card">
        <div class="find-step-row">
          <span class="find-step-icon done">&#10003;</span>
          <div>
            <strong style="color:var(--navy-950);display:block;">Home Visit Request Submitted (${escapeHtml(b.bookingCode || "CareWell")})</strong>
            <span style="font-size:11.5px;color:#475569;">Requested On: ${escapeHtml(bookedDt)}</span>
          </div>
        </div>
        <div class="find-step-row">
          <span class="find-step-icon active">&#8226;</span>
          <div>
            <strong style="color:#0369a1;display:block;">Alerting All On-Duty Home-Visit Doctors</strong>
            <span style="font-size:11.5px;color:#475569;">First doctor to accept gets assigned &bull; ${escapeHtml(b.address)}</span>
          </div>
        </div>
        <div class="find-step-row">
          <span class="find-step-icon pending">3</span>
          <div>
            <strong style="color:#64748b;display:block;">Razorpay &#8377;${Number(b.price || 300)} Payment &amp; Upcoming Treatment Ticket</strong>
            <span style="font-size:11.5px;color:#94a3b8;">Unlocks automatically right after the doctor clicks Confirm...</span>
          </div>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;background:#f8fbff;border:1.5px solid #dbeafe;border-radius:16px;flex-wrap:wrap;">
        <div>
          <strong style="font-size:14px;color:var(--navy-950);">${escapeHtml(b.serviceName)}</strong>
          <div style="font-size:12px;color:#0b4f8c;font-weight:700;">${Number(b.cutAmount || 0) > 0 ? `Fee: &#8377;${Number(b.basePrice || 300)} + &#8377;${Number(b.cutAmount)} Platform Fee (${Number(b.cutPercent || 0)}%) = &#8377;${Number(b.price || 300)} / Home Visit` : `Fixed Consultation Fee: &#8377;${Number(b.price || 300)} / Home Visit`}</div>
        </div>
        <button type="button" class="modal-close cancel-booking-btn" data-booking-id="${escapeHtml(id)}" style="width:auto;padding:8px 14px;border-radius:999px;font-size:12px;font-weight:700;background:#fee2e2;color:#dc2626;">Cancel Request</button>
      </div>
    `;
  }

  function buildFindNurseModalStageHtml(b) {
    const id = String(b._id || "");
    const bookedDt = b.preferredTime || (b.createdAt ? formatCurrentBookingDateTime(b.createdAt) : "Just Now");
    const isDoc = b.bookingType === "doctor";
    const staffLabel = isDoc ? "Doctor" : "Nurse";
    const pluralLabel = isDoc ? "Home-Visit CareWell Doctors" : "CareWell Nurses";
    return `
      <div class="find-nurse-stage">
        <div class="find-nurse-grid-bg" aria-hidden="true"></div>
        <span class="find-elapsed-pill">
          <span class="pass-live-dot" style="width:8px;height:8px;"></span>
          <span>Live Search &bull; <strong id="findNurseElapsedVal">${formatSearchRemaining(b.createdAt, b.searchExpiresAt).text} left</strong></span>
        </span>

        <div class="find-radar-hub" aria-hidden="true">
          <span class="find-radar-ring"></span>
          <span class="find-radar-ring"></span>
          <span class="find-radar-ring"></span>
          <div class="find-radar-sweep"></div>
          <span class="find-beacon-pin" style="top:18px;left:28px;"></span>
          <span class="find-beacon-pin p2" style="bottom:26px;right:20px;"></span>
          <span class="find-beacon-pin p3" style="top:34px;right:18px;"></span>
          <div class="find-radar-core">
            <img src="carewell_brand_transparent.png" alt="CareWell" />
          </div>
        </div>

        <div style="position:relative;z-index:2;display:flex;flex-direction:column;gap:4px;">
          <strong style="font-size:18px;font-weight:800;letter-spacing:-0.02em;">${isDoc ? "Waiting for Selected Doctor Response..." : "Finding Nearby CareWell Nurse..."}</strong>
          <span style="font-size:12.5px;color:#bae6fd;max-width:340px;">${isDoc ? "Live request broadcasted to all on-duty Home-Visit CareWell Doctors simultaneously." : "Real-time alerts sent to all on-duty CareWell Nurses simultaneously."}</span>
        </div>
      </div>

      <div class="find-steps-card">
        <div class="find-step-row">
          <span class="find-step-icon done">&#10003;</span>
          <div>
            <strong style="color:var(--navy-950);display:block;">Booking Request Confirmed (${escapeHtml(b.bookingCode || "CareWell")})</strong>
            <span style="font-size:11.5px;color:#475569;">Booked On: ${escapeHtml(bookedDt)}</span>
          </div>
        </div>
        <div class="find-step-row">
          <span class="find-step-icon active">&#8226;</span>
          <div>
            <strong style="color:#0369a1;display:block;">${isDoc ? "Notified Selected Doctor (Portal + Email)" : "Alerting CareWell Nurses Nearby"}</strong>
            <span style="font-size:11.5px;color:#475569;">${escapeHtml(b.address)}</span>
          </div>
        </div>
        <div class="find-step-row">
          <span class="find-step-icon pending">3</span>
          <div>
            <strong style="color:#64748b;display:block;">${isDoc ? `Doctor Confirmation &amp; Razorpay ₹${Number(b.price || 300)} Checkout` : "Nurse Assigned &amp; Razorpay Checkout"}</strong>
            <span style="font-size:11.5px;color:#94a3b8;">Waiting for ${staffLabel.toLowerCase()} response...</span>
          </div>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;background:#f8fbff;border:1.5px solid #dbeafe;border-radius:16px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:10px;">
          <div class="svc-card-media" style="width:46px;height:46px;">
            <img src="${getServiceCardImage(b)}" class="svc-card-img" style="width:36px;height:36px;" alt="" />
          </div>
          <div>
            <strong style="font-size:14px;color:var(--navy-950);">${escapeHtml(b.serviceName)}</strong>
            <div style="font-size:12px;color:#0b4f8c;font-weight:700;">&#8377;${Number(b.price || 0)} / ${escapeHtml(b.priceUnit || (isDoc ? "Home Visit" : "Visit"))}</div>
          </div>
        </div>
        <button type="button" class="modal-close cancel-booking-btn" data-booking-id="${escapeHtml(id)}" style="width:auto;padding:8px 14px;border-radius:999px;font-size:12px;font-weight:700;background:#fee2e2;color:#dc2626;">Cancel Search</button>
      </div>
    `;
  }

  function renderTrackerModalContent(b) {
    const body = $("trackerModalBody");
    const id = String(b._id || "");
    const status = String(b.status || "");
    const isSearching = status === "searching_nurse" || status === "searching_doctor";
    const isDoc = b.bookingType === "doctor";

    if (!isSearching && startTrackerElapsedClock._t) {
      clearInterval(startTrackerElapsedClock._t);
      startTrackerElapsedClock._t = null;
    }

    // Avoid resetting smooth CSS radar animations during background polling if still searching same booking
    if (isSearching && body.dataset.renderedId === id && body.dataset.renderedStatus === status) {
      return;
    }

    body.dataset.renderedId = id;
    body.dataset.renderedStatus = status;

    $("trackerModalTitle").textContent = status === "searching_doctor"
      ? "Waiting for Selected Doctor"
      : status === "searching_nurse"
        ? "Find CareWell Nurse"
        : status === "doctor_rejected"
          ? "Doctor Unavailable"
          : status === "no_provider_found"
            ? (isDoc ? "No Doctor Available Right Now" : "No Nurse Available Right Now")
            : status === "doctor_accepted"
            ? `Doctor Confirmed! Pay ₹${Number(b.price || 300)}`
            : status === "nurse_accepted"
              ? "Nurse Found! Complete Payment"
              : b.paymentStatus === "Prepaid"
                ? "Upcoming Treatment Ticket (Prepaid)"
                : "CareWell Booking Status";

    if ($("trackerBackHint")) {
      $("trackerBackHint").textContent = `You can safely go back anytime — your pass stays active until verified by ${isDoc ? "Doctor" : "Nurse"}.`;
    }

    if (status === "searching_doctor") {
      body.innerHTML = buildWaitingForDoctorModalStageHtml(b);
      startTrackerElapsedClock(b.createdAt, b.searchExpiresAt);
    } else if (status === "searching_nurse") {
      body.innerHTML = buildFindNurseModalStageHtml(b);
      startTrackerElapsedClock(b.createdAt, b.searchExpiresAt);
    } else {
      body.innerHTML = renderBookingCardHtml(b);
    }
    wireBookingDomActions(body);
  }

  function openBookingTrackerModal(b) {
    const body = $("trackerModalBody");
    if (body) { body.dataset.renderedId = ""; body.dataset.renderedStatus = ""; }
    state.activeBookingId = String(b._id || "");
    renderTrackerModalContent(b);
    $("bookingTrackerModal").classList.add("open");
  }

  async function openRazorpaySdkModal({ orderRes, description, onVerified }) {
    if (typeof window.Razorpay !== "function") {
      showToast("Razorpay Checkout script failed to load. Check internet connection.");
      return;
    }
    const rzp = new window.Razorpay({
      key: orderRes.keyId,
      amount: orderRes.amount,
      currency: orderRes.currency || "INR",
      name: "CareWell Healthcare",
      description: description || "CareWell Home Healthcare",
      image: `${window.location.origin}/carewell_brand_transparent.png`,
      order_id: orderRes.orderId,
      prefill: orderRes.prefill || {},
      notes: { platform: "CareWell" },
      theme: { color: "#0b4f8c" },
      modal: {
        ondismiss: () => showToast("Payment cancelled."),
      },
      handler: async (rzpResponse) => {
        try {
          await onVerified(rzpResponse);
        } catch (err) {
          showToast(err.message || "Payment verification failed.");
        }
      },
    });
    rzp.on("payment.failed", (resp) => {
      showToast(resp?.error?.description || "Razorpay payment failed. Please try again.");
    });
    rzp.open();
  }

  async function launchRazorpayCheckoutForBooking(booking, btnEl) {
    const origText = btnEl ? btnEl.innerHTML : "";
    const appliedCpn = state.appliedCoupons?.[String(booking._id)] || null;
    const couponCode = appliedCpn?.code || "";
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = "Opening Razorpay..."; }
    try {
      const orderRes = await api("/api/payments/razorpay/order", {
        method: "POST",
        body: { mode: "booking", bookingId: String(booking._id), couponCode },
      });
      await openRazorpaySdkModal({
        orderRes,
        description: `${booking.serviceName} (${booking.bookingCode})${couponCode ? ` • ${couponCode}` : ""}`,
        onVerified: async (rzpResponse) => {
          const payRes = await api(`/api/bookings/${encodeURIComponent(String(booking._id))}/pay`, {
            method: "POST",
            body: {
              paymentMethod: "Razorpay",
              couponCode,
              razorpay_payment_id: rzpResponse.razorpay_payment_id,
              razorpay_order_id: rzpResponse.razorpay_order_id,
              razorpay_signature: rzpResponse.razorpay_signature,
            },
          });
          if (state.appliedCoupons) delete state.appliedCoupons[String(booking._id)];
          await refreshBookingsAndWallet();
          showToast("Payment Successful via Razorpay — PREPAID!", "success");
          if (payRes.booking) openBookingTrackerModal(payRes.booking);
        },
      });
    } catch (err) {
      showToast(err.message || "Unable to open Razorpay Checkout.");
    } finally {
      if (btnEl) { btnEl.disabled = false; btnEl.innerHTML = origText; }
    }
  }

  async function payBookingWithWallet(booking, btnEl) {
    const origText = btnEl ? btnEl.innerHTML : "";
    const appliedCpn = state.appliedCoupons?.[String(booking._id)] || null;
    const couponCode = appliedCpn?.code || "";
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = "Processing Wallet..."; }
    try {
      const payRes = await api(`/api/bookings/${encodeURIComponent(String(booking._id))}/pay`, {
        method: "POST",
        body: { paymentMethod: "CareWell Wallet", couponCode },
      });
      if (state.appliedCoupons) delete state.appliedCoupons[String(booking._id)];
      if (typeof payRes.walletBalance === "number") state.wallet.balance = payRes.walletBalance;
      await refreshBookingsAndWallet();
      showToast("Paid via CareWell Wallet — PREPAID!", "success");
      if (payRes.booking) openBookingTrackerModal(payRes.booking);
      return true;
    } catch (err) {
      showToast(err.message || "Wallet payment failed.");
      return false;
    } finally {
      if (btnEl) { btnEl.disabled = false; btnEl.innerHTML = origText; }
    }
  }

  async function openCarewellPayForWalletTopup(amount) {
    try {
      showToast("Initializing Razorpay Checkout...", "searching");
      const orderRes = await api("/api/payments/razorpay/order", {
        method: "POST",
        body: { mode: "wallet_topup", amount: Number(amount || 500) },
      });
      await openRazorpaySdkModal({
        orderRes,
        description: `Add ₹${amount} to CareWell Wallet`,
        onVerified: async (rzpResponse) => {
          const topRes = await api("/api/wallet/topup", {
            method: "POST",
            body: {
              amount: Number(amount || 500),
              razorpay_payment_id: rzpResponse.razorpay_payment_id,
              razorpay_order_id: rzpResponse.razorpay_order_id,
              razorpay_signature: rzpResponse.razorpay_signature,
            },
          });
          state.wallet.balance = Number(topRes.balance || 0);
          state.wallet.transactions = topRes.transactions || [];
          showToast(`₹${amount} added to CareWell Wallet via Razorpay!`, "success");
          openNotifModal();
        },
      });
    } catch (err) {
      showToast(err.message || "Unable to initialize Razorpay checkout.");
    }
  }

  function renderProfile() {
    const p1 = state.profile.personalInformation || {};
    const p2 = state.profile.contactInformation || {};
    const p3 = state.profile.addressInformation || {};
    const p4 = state.profile.emergencyContact || {};
    const p5 = state.profile.healthcarePreferences || {};
    const uniqueCode = state.profile.patientCode || "CWP-PENDING";
    $("profileSummaryContainer").innerHTML = `
      <div style="display:grid;gap:12px;">
        <div class="svc-card" style="background:linear-gradient(135deg,#061c3d 0%,#0b4f8c 65%,#1896f2 100%);color:#ffffff;border:none;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div>
              <div style="font-size:11px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:#bae6fd;">CareWell Patient Identity</div>
              <strong style="font-size:16px;display:block;margin-top:2px;">My Unique Patient Code</strong>
              <span style="font-size:12px;color:#e0f2fe;">Share this code with your CareWell Nurse to link &amp; assign a specialist Doctor.</span>
            </div>
            <button type="button" class="btn-blue" id="showUniqueCodeToggleBtn" style="background:#ffffff;color:#061c3d;font-weight:800;padding:10px 16px;">Show My Unique Code</button>
          </div>
          <div id="uniquePatientCodeRevealBox" class="hidden" style="margin-top:12px;padding:12px 14px;border-radius:14px;background:rgba(255,255,255,0.14);border:1.5px dashed rgba(255,255,255,0.55);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-size:11px;color:#bae6fd;font-weight:700;">UNIQUE PATIENT CODE</div>
              <div id="uniquePatientCodeText" style="font-family:monospace;font-size:22px;font-weight:900;letter-spacing:0.12em;color:#ffffff;">${escapeHtml(uniqueCode)}</div>
            </div>
            <button type="button" class="btn-blue" id="copyUniquePatientCodeBtn" style="background:#ffffff;color:#0b4f8c;padding:8px 14px;font-size:12px;">Copy Code</button>
          </div>
        </div>
        <div class="svc-card"><strong>Personal &amp; Contact</strong><div style="font-size:13px;color:#334155;">${escapeHtml(p1.fullName || "Patient")} (${escapeHtml(p1.gender || "")}) &bull; ${escapeHtml(p1.preferredLanguage || "English")}<br/>Mobile: ${escapeHtml(p2.phoneNumber || "")} &bull; Email: ${escapeHtml(p2.email || "")}</div></div>
        <div class="svc-card"><strong>Service Address (${escapeHtml(p3.addressType || "Home")})</strong><div style="font-size:13px;color:#334155;">${escapeHtml(formatFullAddress(p3))}</div></div>
        <div class="svc-card"><strong>Emergency Contact</strong><div style="font-size:13px;color:#334155;">${escapeHtml(p4.name || "-")} (${escapeHtml(p4.relationship || "-")}) &bull; ${escapeHtml(p4.phoneNumber || "-")}</div></div>
        <div class="svc-card"><strong>Medical Profile</strong><div style="font-size:13px;color:#334155;">Mobility: ${escapeHtml(p5.mobilityStatus || "-")}<br/>Conditions: ${escapeHtml((p5.conditions || []).join(", ") || "None")} &bull; Allergies: ${escapeHtml((p5.allergies || []).join(", ") || "None")}</div></div>
      </div>
    `;
    const toggleBtn = $("showUniqueCodeToggleBtn");
    const box = $("uniquePatientCodeRevealBox");
    if (toggleBtn && box) {
      box.style.display = "none";
      toggleBtn.addEventListener("click", () => {
        const isHidden = box.style.display === "none";
        box.style.display = isHidden ? "flex" : "none";
        box.classList.toggle("hidden", !isHidden);
        toggleBtn.textContent = isHidden ? "Hide My Unique Code" : "Show My Unique Code";
      });
    }
    $("copyUniquePatientCodeBtn")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(uniqueCode);
        showToast(`Patient Code ${uniqueCode} copied!`);
      } catch {
        showToast(`Your Patient Code: ${uniqueCode}`);
      }
    });
  }

  const _patientNotifDedupe = new Set();
  function playPatientNotifOnce(key) {
    const cleanKey = String(key || "");
    if (!cleanKey) {
      window.playCarewellNotifSound?.();
      return;
    }
    if (_patientNotifDedupe.has(cleanKey)) return;
    _patientNotifDedupe.add(cleanKey);
    if (_patientNotifDedupe.size > 300) {
      const first = _patientNotifDedupe.values().next().value;
      _patientNotifDedupe.delete(first);
    }
    window.playCarewellNotifSound?.();
  }

  async function refreshBookingsAndWallet() {
    const [bkRes, walRes] = await Promise.allSettled([api("/api/bookings/me"), api("/api/wallet")]);
    if (bkRes.status === "fulfilled" && Array.isArray(bkRes.value?.bookings)) {
      const prevMap = new Map(state.bookings.map((x) => [String(x._id), x.status]));
      state.bookings = bkRes.value.bookings;
      state.bookings.forEach((b) => {
        const bId = String(b._id);
        const prev = prevMap.get(bId);
        if (prev && prev !== b.status) {
          if (b.status === "nurse_accepted") {
            playPatientNotifOnce(`${bId}:nurse_accepted`);
            showToast(`Nurse ${b.nurseName} accepted! Pay via Razorpay to confirm.`, "success");
          } else if (b.status === "doctor_accepted") {
            playPatientNotifOnce(`${bId}:doctor_accepted`);
            showToast(`${b.doctorName || "Doctor"} confirmed! Pay ₹${Number(b.price || 300)} via Razorpay to receive your Upcoming Treatment Ticket.`, "success");
          } else if (b.status === "doctor_rejected") {
            playPatientNotifOnce(`${bId}:doctor_rejected`);
            showToast(b.rejectionMessage || "It seems like Doctor is not able to take this request at this moment we will request you to check and book in some time");
          } else if (b.status === "no_provider_found") {
            playPatientNotifOnce(`${bId}:no_provider_found`);
            showToast(b.rejectionMessage || "No CareWell clinician was available within 70 seconds. Please try again shortly.");
          } else if (b.status === "treatment_started") {
            playPatientNotifOnce(`${bId}:treatment_started`);
            showToast(`${b.bookingType === "doctor" ? "Doctor" : "Nurse"} verified your Prepaid Pass — treatment started!`, "success");
          } else if (b.status === "awaiting_completion_code") {
            playPatientNotifOnce(`${bId}:awaiting_completion_code`);
            showToast(`End? Check your 3-character code (${b.completionCode || ""}) to confirm completion, or tap Service Not Ended Now?`, "info");
          } else if (b.status === "completed") {
            playPatientNotifOnce(`${bId}:completed`);
            showToast(`Visit ${b.bookingCode || ""} completed!`, "success");
          }
        }
      });
      renderBookings();
      renderGlobalEndPromptOverlay();
    }
    if (walRes.status === "fulfilled" && walRes.value?.ok) {
      state.wallet.balance = Number(walRes.value.balance || 0);
      state.wallet.transactions = walRes.value.transactions || [];
    }
  }

  function renderGlobalEndPromptOverlay() {
    const target = state.bookings.find((b) => b.status === "awaiting_completion_code" && b.completionCode);
    let overlay = document.getElementById("cwFloatingEndPrompt");
    if (!target) {
      if (overlay) overlay.remove();
      return;
    }
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "cwFloatingEndPrompt";
      overlay.style.cssText =
        "position:fixed;right:18px;bottom:84px;z-index:9998;width:min(390px,calc(100vw - 28px));max-height:80vh;overflow:auto;";
      document.body.appendChild(overlay);
    }
    overlay.innerHTML = buildEndVerificationBlockHtml(target);
  }

  document.addEventListener("click", async (evt) => {
    const copyBtn = evt.target.closest(".copy-end-code-btn");
    if (copyBtn) {
      const code = copyBtn.getAttribute("data-code") || "";
      try {
        await navigator.clipboard.writeText(code);
        showToast(`3-char End code ${code} copied!`, "success");
      } catch {
        showToast(`End code: ${code}`);
      }
      return;
    }
    const helpBtn = evt.target.closest(".service-not-ended-btn");
    if (helpBtn) {
      const bookingId = helpBtn.getAttribute("data-booking-id");
      if (!bookingId || helpBtn.disabled) return;
      helpBtn.disabled = true;
      const prevLabel = helpBtn.textContent;
      helpBtn.textContent = "Notifying Support...";
      try {
        const res = await apiJson("/api/support/service-not-ended", {
          method: "POST",
          body: JSON.stringify({ bookingId }),
        });
        window.playCarewellNotifSound?.();
        showToast(res.message || "Help ticket raised & emailed to CareWell Support!", "success");
        await refreshBookingsAndWallet();
      } catch (err) {
        showToast(err.message || "Could not raise support ticket.", "error");
        helpBtn.disabled = false;
        helpBtn.textContent = prevLabel;
      }
    }
  });

  function startLiveBookingUpdates() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => {
      const hasLive = state.bookings.some((b) =>
        ["searching_nurse", "searching_doctor", "nurse_accepted", "doctor_accepted", "paid_awaiting_arrival", "treatment_started", "awaiting_completion_code"].includes(b.status)
      );
      if (hasLive || state.activeNav === "bookings") {
        refreshBookingsAndWallet().catch(() => {});
      }
    }, 3000);

    try {
      const token = getToken();
      const base = String(getHosts()[0] || "http://localhost:3000").replace(/\/$/, "");
      if (token && typeof EventSource !== "undefined") {
        if (state.eventSource) state.eventSource.close();
        const es = new EventSource(`${base}/api/bookings/stream?role=patient&token=${encodeURIComponent(token)}`);
        ["booking_accepted", "booking_rejected", "booking_search_expired", "booking_paid", "treatment_started", "completion_code_requested", "support_ticket_raised", "treatment_completed", "booking_cancelled"].forEach((evt) => {
          es.addEventListener(evt, (msg) => {
            if (["booking_accepted", "booking_rejected", "booking_search_expired", "treatment_started", "completion_code_requested", "treatment_completed", "support_ticket_raised"].includes(evt)) {
              try {
                const payload = JSON.parse(msg?.data || "{}");
                const bid = payload.bookingId || payload.booking?._id || "";
                const statusMap = {
                  booking_accepted: payload.booking?.status || "nurse_accepted",
                  booking_rejected: "doctor_rejected",
                  booking_search_expired: "no_provider_found",
                  treatment_started: "treatment_started",
                  completion_code_requested: "awaiting_completion_code",
                  treatment_completed: "completed",
                  support_ticket_raised: "support_ticket_raised",
                };
                playPatientNotifOnce(bid ? `${bid}:${statusMap[evt] || evt}` : "");
              } catch {
                window.playCarewellNotifSound?.();
              }
            }
            refreshBookingsAndWallet().catch(() => {});
          });
        });
        es.addEventListener("cut_config_updated", async () => {
          try {
            const [svcRes, docRes] = await Promise.allSettled([
              api("/api/services"),
              api("/api/bookings/doctors/home-visit"),
            ]);
            if (svcRes.status === "fulfilled" && Array.isArray(svcRes.value?.services)) {
              state.services = svcRes.value.services;
            }
            if (docRes.status === "fulfilled" && Array.isArray(docRes.value?.doctors)) {
              state.doctors = docRes.value.doctors;
            }
            hydratePromosWithRealCatalog();
            if (state.activeNav === "services") renderServicesGrid($("allServicesGrid"), $("allServicesHeading"));
            if (state.activeNav === "doctors") renderHomeVisitDoctors();
          } catch {}
        });
        es.addEventListener("coupons_updated", async () => {
          try {
            const cpnRes = await api("/api/coupons?activeOnly=true");
            if (Array.isArray(cpnRes?.coupons)) {
              state.coupons = cpnRes.coupons;
              hydratePromosWithRealCatalog();
              if (state.activeNav === "bookings") renderBookings();
              if ($("billingModal")?.classList.contains("open") && state.activeBillingBookingId) {
                const bk = state.bookings.find((x) => String(x._id) === state.activeBillingBookingId);
                if (bk) renderBillingModalContent(bk);
              }
            }
          } catch {}
        });
        state.eventSource = es;
      }
    } catch {}
  }

  async function openNotifModal() {
    await refreshBookingsAndWallet().catch(() => {});
    const body = $("notifListBody");
    const bal = Number(state.wallet.balance || 0);
    const txns = Array.isArray(state.wallet.transactions) ? state.wallet.transactions : [];

    const walletSummary = `
      <div class="wallet-hero-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:12px;font-weight:700;opacity:0.9;">CareWell Wallet</span>
          <span style="font-size:11px;font-weight:700;background:rgba(255,255,255,0.2);padding:3px 10px;border-radius:999px;">Verified Active</span>
        </div>
        <strong style="font-size:28px;line-height:1.1;">&#8377;${bal.toLocaleString("en-IN")}</strong>
        <span style="font-size:12px;opacity:0.9;">Instant 1-tap payments for all CareWell home nursing visits.</span>
      </div>

      <div class="svc-card" style="padding:14px;gap:10px;">
        <strong style="font-size:13.5px;color:var(--navy-950);">Add Money via Razorpay</strong>
        <div class="wallet-chips-row">
          <button type="button" class="wallet-amt-chip" data-topup="500">+ &#8377;500</button>
          <button type="button" class="wallet-amt-chip" data-topup="1000">+ &#8377;1,000</button>
          <button type="button" class="wallet-amt-chip" data-topup="2000">+ &#8377;2,000</button>
        </div>
        <div style="display:flex;gap:8px;">
          <input type="number" class="form-control" id="walletCustomAmtInput" min="10" max="100000" value="500" placeholder="Enter amount (&#8377;)" />
          <button type="button" class="btn-blue" id="walletTopupGoBtn" style="white-space:nowrap;">Add Money &rarr;</button>
        </div>
      </div>
    `;

    const txnHtml = txns.length
      ? `<div style="display:flex;flex-direction:column;gap:8px;"><strong style="font-size:13px;color:var(--navy-950);">Recent Transactions</strong>${txns.slice(0, 6).map((t) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:#f8fbff;border:1px solid #dbeafe;border-radius:12px;font-size:12.5px;">
            <div>
              <strong style="color:var(--navy-950);">${escapeHtml(t.title || t.method || "CareWell Transaction")}</strong>
              <div style="font-size:11px;color:#64748b;">${escapeHtml(t.txnId || "")}</div>
            </div>
            <strong style="color:${t.type === "credit" ? "#16a34a" : "#0b4f8c"};">${t.type === "credit" ? "+" : "-"}&#8377;${Number(t.amount || 0)}</strong>
          </div>
        `).join("")}</div>`
      : `<div style="font-size:12.5px;color:#64748b;text-align:center;padding:8px;">No wallet transactions yet. Add money above for quick 1-tap checkout!</div>`;

    const offersHtml = state.coupons.length
      ? `<div style="display:flex;flex-direction:column;gap:8px;"><strong style="font-size:13px;color:var(--navy-950);">Live CareWell Coupons</strong>` +
        state.coupons.filter((c) => c.isActive !== false).map((c) => {
          const valLabel = c.discountType === "percent" ? `${Number(c.discountAmount ?? c.discountValue ?? 0)}% OFF` : `₹${Number(c.discountAmount ?? c.discountValue ?? 0)} OFF`;
          return `<div class="svc-card" style="padding:12px;display:flex;flex-direction:column;gap:4px;"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><strong>${escapeHtml(c.name || c.title || "CareWell Offer")}</strong><span style="font-family:monospace;font-size:11.5px;font-weight:800;background:#dbeafe;color:#1e40af;padding:3px 9px;border-radius:999px;">${escapeHtml(c.code)}</span></div><span style="font-size:12px;color:#059669;font-weight:700;">${escapeHtml(valLabel)} &bull; ${escapeHtml(c.eligibilityLabel || "All Users")}${c.durationLabel ? ` &bull; ${escapeHtml(c.durationLabel)}` : ""}</span></div>`;
        }).join("") + `</div>`
      : "";

    body.innerHTML = walletSummary + txnHtml + offersHtml;
    body.querySelectorAll("[data-topup]").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("walletCustomAmtInput").value = chip.getAttribute("data-topup");
      });
    });
    $("walletTopupGoBtn")?.addEventListener("click", () => {
      const amt = Number($("walletCustomAmtInput")?.value || 0);
      if (!Number.isFinite(amt) || amt < 10) {
        showToast("Enter at least ₹10 to add to CareWell Wallet.");
        return;
      }
      $("notifModal").classList.remove("open");
      openCarewellPayForWalletTopup(Math.round(amt));
    });

    $("notifModal").classList.add("open");
  }

  async function triggerEmergencyAssist() {
    const p1 = state.profile.personalInformation || {};
    const p2 = state.profile.contactInformation || {};
    try {
      await api("/api/support/emergency", {
        method: "POST",
        body: {
          patientName: p1.fullName || "CareWell Patient",
          phone: p2.phoneNumber || "",
          address: formatFullAddress(state.profile.addressInformation || {}),
          urgency: "Urgent 24/7 Home Assistance Requested",
        },
      });
      showToast("Emergency assistance alert sent! CareWell support notified.");
    } catch {
      showToast("Emergency team alerted. Please keep your phone reachable.");
    }
  }

  /* ── LOCATION MODAL (CHOOSE ON MAP & GET MY LOCATION) ─────────────────── */
  function openLocationModal() {
    const addr = state.profile.addressInformation || {};
    $("locHouseInput").value = addr.houseNo || "";
    $("locStreetInput").value = addr.streetArea || "";
    $("locCityInput").value = addr.city || "";
    $("locStateInput").value = addr.state || "";
    $("locPinInput").value = addr.pinCode || "";
    $("locErrorMsg").classList.add("hidden");
    $("locMapWorkspace").classList.add("hidden");
    $("locGpsWorkspace").classList.add("hidden");
    $("optChooseMapBtn").classList.remove("active");
    $("optGetGpsBtn").classList.remove("active");
    $("locationModal").classList.add("open");
  }

  function applyResolvedAddress(payload) {
    const a = payload.address || {};
    const street = [a.road, a.suburb, a.neighbourhood, a.quarter, a.village].filter(Boolean).slice(0, 2).join(", ");
    if (street) $("locStreetInput").value = street;
    else if (payload.displayName) $("locStreetInput").value = payload.displayName.split(",").slice(0, 2).join(", ").trim();
    if (a.city || a.town || a.state_district || a.county) $("locCityInput").value = a.city || a.town || a.state_district || a.county;
    if (a.state) $("locStateInput").value = a.state;
    if (a.postcode) $("locPinInput").value = String(a.postcode).replace(/\D/g, "").slice(0, 6);
    state.map.lat = Number(payload.latitude) || state.map.lat;
    state.map.lon = Number(payload.longitude) || state.map.lon;
  }

  function initLocationMap() {
    if (typeof window.L === "undefined") {
      $("dashMapHint").textContent = "Map tiles offline. Enter address fields below.";
      return;
    }
    const lat = Number(state.profile.addressInformation?.latitude) || state.map.lat;
    const lon = Number(state.profile.addressInformation?.longitude) || state.map.lon;
    if (!state.map.instance) {
      const m = window.L.map("dashMapCanvas").setView([lat, lon], 14);
      window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(m);
      const mk = window.L.marker([lat, lon], { draggable: true }).addTo(m);
      const onMove = (la, lo) => {
        state.map.lat = la;
        state.map.lon = lo;
        $("dashMapHint").textContent = `Pin: ${la.toFixed(4)}, ${lo.toFixed(4)} — tap Use This Pin`;
      };
      m.on("click", (e) => { mk.setLatLng(e.latlng); onMove(e.latlng.lat, e.latlng.lng); });
      mk.on("dragend", () => { const p = mk.getLatLng(); onMove(p.lat, p.lng); });
      state.map.instance = m;
      state.map.marker = mk;
    }
    setTimeout(() => state.map.instance.invalidateSize(), 120);
  }

  function startGpsDetection() {
    const radar = $("dashRadarBox");
    const fallbackBtn = $("dashManualFallbackBtn");
    fallbackBtn.classList.add("hidden");
    $("locMapWorkspace").classList.add("hidden");
    $("locGpsWorkspace").classList.remove("hidden");

    if (!navigator.geolocation) {
      radar.className = "radar-circle-box error";
      $("dashGpsTitle").textContent = "GPS Unavailable";
      $("dashGpsSub").textContent = "Device location is unsupported. Enter your address manually below or Choose on Map.";
      fallbackBtn.classList.remove("hidden");
      return;
    }

    radar.className = "radar-circle-box searching";
    $("dashGpsTitle").textContent = "Finding your location...";
    $("dashGpsSub").textContent = "Allow location permission when prompted.";

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const res = await api(`/api/location/reverse?lat=${pos.coords.latitude}&lon=${pos.coords.longitude}`);
          applyResolvedAddress(res);
          radar.className = "radar-circle-box success";
          $("dashGpsTitle").textContent = "Location Detected";
          $("dashGpsSub").textContent = "Review address details below and tap Confirm Service Location.";
        } catch {
          radar.className = "radar-circle-box error";
          $("dashGpsTitle").textContent = "Reverse Geocoding Failed";
          $("dashGpsSub").textContent = "Coordinates received, please enter street/city manually below.";
          fallbackBtn.classList.remove("hidden");
        }
      },
      () => {
        radar.className = "radar-circle-box error";
        $("dashGpsTitle").textContent = "Permission Denied or Timed Out";
        $("dashGpsSub").textContent = "Please use Choose on Map or enter your address manually below.";
        fallbackBtn.classList.remove("hidden");
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  }

  async function saveUpdatedAddress() {
    const errEl = $("locErrorMsg");
    errEl.classList.add("hidden");
    const streetArea = $("locStreetInput").value.trim();
    const city = $("locCityInput").value.trim();
    const stateName = $("locStateInput").value.trim();
    const pinCode = $("locPinInput").value.replace(/\D/g, "").slice(0, 6);
    if (!streetArea || !city || !stateName || !/^\d{6}$/.test(pinCode)) {
      errEl.textContent = "Please fill Street/Area, City, State, and valid 6-digit PIN Code.";
      errEl.classList.remove("hidden");
      return;
    }

    const updatedAddr = Object.assign({}, state.profile.addressInformation || {}, {
      houseNo: $("locHouseInput").value.trim(),
      streetArea,
      city,
      state: stateName,
      pinCode,
      latitude: String(state.map.lat || ""),
      longitude: String(state.map.lon || ""),
      formattedAddress: [ $("locHouseInput").value.trim(), streetArea, city, stateName, pinCode ].filter(Boolean).join(", "),
    });

    const btn = $("confirmSaveLocationBtn");
    btn.disabled = true;
    btn.textContent = "Saving...";
    try {
      const res = await api("/api/users/me/registration", {
        method: "PATCH",
        body: { registrationStep: 5, registrationCompleted: true, addressInformation: updatedAddr },
      });
      if (res.profile) {
        state.profile = res.profile;
        sessionStorage.setItem("userProfile", JSON.stringify(res.profile));
        localStorage.setItem("userProfile", JSON.stringify(res.profile));
      } else {
        state.profile.addressInformation = updatedAddr;
      }
      updateHeaderAddress();
      $("locationModal").classList.remove("open");
      showToast("Service location updated!");
    } catch (e) {
      errEl.textContent = e.message || "Unable to save location.";
      errEl.classList.remove("hidden");
    } finally {
      btn.disabled = false;
      btn.textContent = "Confirm Service Location";
    }
  }

  function bindEvents() {
    document.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nav = btn.getAttribute("data-nav");
        if (nav === "services") {
          state.activeCategory = "All";
          state.searchQuery = "";
          state.only24x7 = false;
          $("mobSearchInput").value = "";
          $("deskSearchInput").value = "";
          if ($("svcSectionSearchInput")) $("svcSectionSearchInput").value = "";
          $("mobClearSearchBtn").classList.remove("show");
          $("deskClearSearchBtn").classList.remove("show");
          $("svcSectionClearBtn")?.classList.remove("show");
          $("svcOnly24x7Btn")?.classList.remove("active");
          document.querySelectorAll("[data-category]").forEach((c) => c.classList.toggle("active", c.getAttribute("data-category") === "All"));
        }
        switchView(nav);
      });
    });
    $("deskHomeBrand").addEventListener("click", (e) => { e.preventDefault(); switchView("home"); });
    $("deskProfileBtn").addEventListener("click", () => switchView("profile"));
    $("deskToggleSearchBtn")?.addEventListener("click", () => {
      const inlineBox = $("deskInlineSearch");
      if (!inlineBox) return;
      const expanded = inlineBox.classList.toggle("expanded");
      if (expanded) {
        $("deskSearchInput")?.focus();
      } else if ($("deskSearchInput")?.value) {
        applySearch("");
      }
    });
    window.addEventListener("scroll", () => {
      const isScrolled = window.scrollY > 12;
      document.querySelector(".desktop-topbar")?.classList.toggle("scrolled", isScrolled);
      document.querySelector(".mobile-topbar")?.classList.toggle("scrolled", isScrolled);
    }, { passive: true });
    $("mobProfileBtn").addEventListener("click", () => switchView("profile"));
    $("deskNotifBtn").addEventListener("click", openNotifModal);
    $("mobNotifBtn").addEventListener("click", openNotifModal);
    $("closeNotifModal").addEventListener("click", () => $("notifModal").classList.remove("open"));

    document.querySelectorAll("[data-category]").forEach((btn) => {
      btn.addEventListener("click", () => setCategory(btn.getAttribute("data-category")));
    });
    $("mobSearchInput").addEventListener("input", (e) => applySearch(e.target.value));
    $("deskSearchInput").addEventListener("input", (e) => applySearch(e.target.value));
    $("svcSectionSearchInput")?.addEventListener("input", (e) => applySearch(e.target.value));
    $("mobClearSearchBtn").addEventListener("click", () => applySearch(""));
    $("deskClearSearchBtn").addEventListener("click", () => applySearch(""));
    $("svcSectionClearBtn")?.addEventListener("click", () => applySearch(""));
    $("svcOnly24x7Btn")?.addEventListener("click", () => {
      state.only24x7 = !state.only24x7;
      $("svcOnly24x7Btn").classList.toggle("active", state.only24x7);
      if (state.activeNav === "services") renderServicesGrid($("allServicesGrid"), $("allServicesHeading"));
    });
    $("docSectionSearchInput")?.addEventListener("input", (e) => {
      state.doctorSearchQuery = e.target.value;
      $("docSectionClearBtn")?.classList.toggle("show", Boolean(state.doctorSearchQuery));
      renderHomeVisitDoctors();
    });
    $("docSectionClearBtn")?.addEventListener("click", () => {
      state.doctorSearchQuery = "";
      if ($("docSectionSearchInput")) $("docSectionSearchInput").value = "";
      $("docSectionClearBtn")?.classList.remove("show");
      renderHomeVisitDoctors();
    });

    $("heroBookBtn").addEventListener("click", () => { state.activeCategory = "All"; state.searchQuery = ""; switchView("services"); });
    $("featuredOfferCard").addEventListener("click", () => { state.activeCategory = "All"; state.searchQuery = ""; switchView("services"); });
    $("comfortableCareStrip").addEventListener("click", () => { setCategory("Elderly Care"); switchView("services"); });
    $("emergencyAssistStrip").addEventListener("click", triggerEmergencyAssist);
    document.querySelector('[data-mob-strip="comfort"]')?.addEventListener("click", () => { setCategory("Elderly Care"); switchView("services"); });
    document.querySelector('[data-mob-strip="emergency"]')?.addEventListener("click", triggerEmergencyAssist);
    $("browseFromBookingsBtn").addEventListener("click", () => switchView("services"));

    document.querySelectorAll("[data-promo-cat]").forEach((card) => {
      card.addEventListener("click", () => {
        const q = card.getAttribute("data-promo-query") || "";
        const cat = card.getAttribute("data-promo-cat") || "All";
        setCategory(cat);
        if (q) applySearch(q);
        switchView("services");
      });
    });

    // Location interactions
    $("mobLocationBtn").addEventListener("click", openLocationModal);
    $("deskLocationBtn").addEventListener("click", openLocationModal);
    $("closeLocationModal").addEventListener("click", () => $("locationModal").classList.remove("open"));
    $("optChooseMapBtn").addEventListener("click", () => {
      $("optChooseMapBtn").classList.add("active");
      $("optGetGpsBtn").classList.remove("active");
      $("locGpsWorkspace").classList.add("hidden");
      $("locMapWorkspace").classList.remove("hidden");
      initLocationMap();
    });
    $("optGetGpsBtn").addEventListener("click", () => {
      $("optGetGpsBtn").classList.add("active");
      $("optChooseMapBtn").classList.remove("active");
      startGpsDetection();
    });
    $("dashManualFallbackBtn").addEventListener("click", () => {
      $("locGpsWorkspace").classList.add("hidden");
      $("locStreetInput").focus();
    });
    $("dashMapSearchBtn").addEventListener("click", async () => {
      const q = $("dashMapSearchInput").value.trim();
      const box = $("dashMapResults");
      if (q.length < 2) return;
      try {
        const res = await api(`/api/location/search?q=${encodeURIComponent(q)}`);
        box.innerHTML = "";
        (res.results || []).forEach((item) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.style.cssText = "display:block;width:100%;text-align:left;padding:8px 10px;border:none;border-bottom:1px solid #f1f5f9;background:#fff;font-size:12.5px;cursor:pointer;";
          btn.textContent = item.displayName;
          btn.onclick = () => {
            box.style.display = "none";
            const la = Number(item.latitude), lo = Number(item.longitude);
            if (state.map.instance && state.map.marker && Number.isFinite(la) && Number.isFinite(lo)) {
              state.map.instance.setView([la, lo], 16);
              state.map.marker.setLatLng([la, lo]);
            }
            applyResolvedAddress(item);
          };
          box.appendChild(btn);
        });
        box.style.display = (res.results || []).length ? "block" : "none";
      } catch {
        showToast("Unable to search location right now.");
      }
    });
    $("dashPinResolveBtn").addEventListener("click", async () => {
      try {
        const res = await api(`/api/location/reverse?lat=${state.map.lat}&lon=${state.map.lon}`);
        applyResolvedAddress(res);
        showToast("Pin address resolved!");
      } catch {
        showToast("Unable to fetch address for pin. Enter manually below.");
      }
    });
    $("confirmSaveLocationBtn").addEventListener("click", saveUpdatedAddress);

    // Booking confirm (two-step explicit confirm -> broadcast to nurses)
    $("closeServiceModal").addEventListener("click", () => $("serviceModal").classList.remove("open"));
    $("confirmBookBtn").addEventListener("click", () => {
      if (!state.selectedService) return;
      const addr = formatFullAddress(state.profile.addressInformation || {});
      if (!addr || addr === "Address not set") {
        showToast("Please select a valid service address first.");
        openLocationModal();
        return;
      }
      const isDoc = state.bookingMode === "doctor";
      const docTotal = Number(state.selectedService.price || 300);
      const docBase = Number(state.selectedService.baseFee || 300);
      const docFee = Number(state.selectedService.platformFee || 0);
      const docPct = Number(state.selectedService.platformFeePercent || 0);
      const nurseFinal = Number(state.selectedService.finalPrice ?? state.selectedService.price ?? 0);
      $("bookConfirmPromptTitle").textContent = isDoc
        ? `Broadcast Request to All On-Duty Doctors (₹${docTotal})?`
        : `Confirm ${state.selectedService.serviceName} (₹${nurseFinal})?`;
      $("bookConfirmPromptSub").textContent = isDoc
        ? `All on-duty Home-Visit CareWell Doctors will receive this request simultaneously for ${addr} — the first doctor to accept will be assigned to you. ${docFee > 0 ? `Fee: ₹${docBase} + ₹${docFee} Platform Fee (${docPct}%) = ₹${docTotal} total` : `Fixed fee is ₹${docTotal}`} — pay via Razorpay once accepted.`
        : `All on-duty CareWell Nurses will receive your request simultaneously for ${addr} — the first nurse to accept will be assigned to you. Payment of ₹${nurseFinal} will be collected once a nurse accepts.`;
      $("confirmDispatchBtn").innerHTML = isDoc ? "Yes, Broadcast to Doctors &rarr;" : "Yes, Broadcast to Nurses &rarr;";
      $("confirmBookBtn").classList.add("hidden");
      $("bookConfirmPromptBox").classList.remove("hidden");
    });
    $("cancelConfirmPromptBtn")?.addEventListener("click", () => {
      $("bookConfirmPromptBox").classList.add("hidden");
      $("confirmBookBtn").classList.remove("hidden");
    });
    let _dispatchInFlight = false;
    $("confirmDispatchBtn")?.addEventListener("click", async () => {
      if (!state.selectedService || _dispatchInFlight) return;
      _dispatchInFlight = true;
      const isDoc = state.bookingMode === "doctor";
      const btn = $("confirmDispatchBtn");
      btn.disabled = true;
      btn.textContent = isDoc ? "Notifying Home-Visit Doctors..." : "Notifying Nurses...";
      const clientRequestId = `CWREQ-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        const res = await api("/api/bookings", {
          method: "POST",
          body: {
            clientRequestId,
            bookingType: isDoc ? "doctor" : "nurse",
            preferredDoctorId: "",
            serviceId: state.selectedService._id || "",
            serviceName: state.selectedService.serviceName,
            category: state.selectedService.category,
            price: isDoc ? Number(state.selectedService.price || 300) : Number(state.selectedService.finalPrice ?? state.selectedService.price ?? 0),
            priceUnit: isDoc ? "Home Visit" : (state.selectedService.priceUnit || "Visit"),
            address: formatFullAddress(state.profile.addressInformation || {}),
            preferredTime: formatCurrentBookingDateTime(),
            notes: $("bookNotes").value.trim(),
          },
        });
        $("serviceModal").classList.remove("open");
        if (!res.deduped) {
          showToast(
            isDoc ? "Request broadcasted to all on-duty Home-Visit doctors. First to accept wins!" : "Request broadcasted to all on-duty CareWell nurses. First to accept wins!",
            "searching"
          );
        }
        await refreshBookingsAndWallet();
        switchView("bookings");
        if (res.booking) openBookingTrackerModal(res.booking);
      } catch (err) {
        showToast(err.message || "Unable to submit booking request.");
      } finally {
        _dispatchInFlight = false;
        btn.disabled = false;
        btn.innerHTML = isDoc ? "Yes, Send Request to Doctor &rarr;" : "Yes, Find CareWell Nurse &rarr;";
      }
    });

    const closeTrackerSheet = () => {
      if (startTrackerElapsedClock._t) { clearInterval(startTrackerElapsedClock._t); startTrackerElapsedClock._t = null; }
      $("bookingTrackerModal").classList.remove("open");
      state.activeBookingId = "";
    };
    $("closeTrackerModal")?.addEventListener("click", closeTrackerSheet);
    $("closeBillingModal")?.addEventListener("click", () => $("billingModal")?.classList.remove("open"));
    $("billingModal")?.addEventListener("click", (e) => {
      if (e.target && e.target.id === "billingModal") $("billingModal").classList.remove("open");
    });
    $("trackerBackBtn")?.addEventListener("click", closeTrackerSheet);
    $("trackerHeaderBackBtn")?.addEventListener("click", closeTrackerSheet);

    $("signOutBtn").addEventListener("click", async () => {
      try { if (state.eventSource) state.eventSource.close(); } catch {}
      try { if (state.pollTimer) clearInterval(state.pollTimer); } catch {}
      try { await api("/api/auth/logout", { method: "POST" }); } catch {}
      sessionStorage.removeItem("carewellSessionToken");
      sessionStorage.removeItem("userProfile");
      localStorage.removeItem("carewellSessionToken");
      localStorage.removeItem("userProfile");
      window.location.replace("index.html");
    });
  }

  async function init() {
    bindEvents();

    try {
      const meRes = await api("/api/users/me");
      const profile = meRes.profile || {};
      if (!profile.registrationCompleted) {
        window.location.replace("registration.html");
        return;
      }
      state.profile = profile;
      updateHeaderAddress();

      const [svcRes, cpnRes, docRes, cpnStatRes] = await Promise.allSettled([
        api("/api/services"),
        api("/api/coupons?activeOnly=true"),
        api("/api/bookings/doctors/home-visit"),
        api("/api/coupons/my-status"),
      ]);
      if (svcRes.status === "fulfilled" && Array.isArray(svcRes.value?.services)) {
        state.services = svcRes.value.services;
      }
      if (cpnRes.status === "fulfilled" && Array.isArray(cpnRes.value?.coupons)) {
        state.coupons = cpnRes.value.coupons;
      }
      if (cpnStatRes.status === "fulfilled" && cpnStatRes.value?.ok) {
        state.couponStats = cpnStatRes.value;
      }
      if (docRes.status === "fulfilled" && Array.isArray(docRes.value?.doctors)) {
        state.doctors = docRes.value.doctors;
      }
      hydratePromosWithRealCatalog();
      await refreshBookingsAndWallet();
      startLiveBookingUpdates();
    } catch (err) {
      if (err.status === 401 || !getToken()) {
        window.location.replace("onboarding-screen-7.html");
      }
    }
  }

  init();
})();
