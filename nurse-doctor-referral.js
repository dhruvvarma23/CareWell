(function () {
  function apiUrl(p) {
    if (typeof window.nurseApiUrl === 'function') return window.nurseApiUrl(p);
    const base = (window.location.protocol === 'file:' || (window.location.port && window.location.port !== '3000'))
      ? 'http://localhost:3000'
      : window.location.origin;
    return `${base}${p}`;
  }

  function sessionHeaders(withJson) {
    if (typeof window.nurseSessionHeaders === 'function') return window.nurseSessionHeaders(withJson);
    const tok = sessionStorage.getItem('carewell_session') || localStorage.getItem('carewell_session') || '';
    const h = {};
    if (tok) h['x-carewell-session'] = tok;
    if (withJson) h['Content-Type'] = 'application/json';
    return h;
  }

  function esc(str) {
    if (typeof window.escNurseHtml === 'function') return window.escNurseHtml(str);
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.showNurseToast === 'function') window.showNurseToast(msg);
  }

  let NURSE_DOCTORS_LIST = [];
  let NURSE_SENT_REFERRALS = [];
  let ASSIGN_ACTIVE_DOCTOR = null;
  let ASSIGN_ATTACHMENTS = [];
  let ASSIGN_CAM_STREAM = null;

  function buildNurseAssignPdfHtml(summary) {
    if (!summary) return '';
    const bookedDate = summary.createdAt ? new Date(summary.createdAt).toLocaleString('en-IN') : (summary.preferredTime || 'Live Booking');
    const paidDate = summary.paidAt ? new Date(summary.paidAt).toLocaleString('en-IN') : '—';
    const medCond = (summary.medicalConditions || []).join(', ') || 'None reported';
    const allergies = (summary.medicalAllergies || []).join(', ') || 'None reported';
    return `
      <div class="cw-pdf-sheet" id="cwPrintableReferralPdf">
        <div class="cw-pdf-header">
          <div style="display:flex;align-items:center;gap:10px;">
            <img src="carewell_brand_transparent.png" alt="CareWell" style="width:30px;height:30px;object-fit:contain;background:#fff;border-radius:8px;padding:3px;" />
            <div>
              <div style="font-size:0.95rem;font-weight:800;">CAREWELL CLINICAL SERVICE REPORT (PDF FORMAT)</div>
              <div style="font-size:0.72rem;opacity:0.86;">Service Code: ${esc(summary.serviceVerificationCode || 'N/A')} &bull; Booking ID: ${esc(summary.bookingCode || 'N/A')}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="cw-pdf-badge">${esc(summary.paymentStatus || 'PREPAID')}</span>
            <button type="button" onclick="printAssignPdfSummary()" style="border:none;border-radius:8px;padding:5px 10px;background:#fff;color:#061c3d;font-size:0.72rem;font-weight:800;cursor:pointer;">Print / Save PDF</button>
          </div>
        </div>
        <div class="cw-pdf-body">
          <div class="cw-pdf-grid">
            <div class="cw-pdf-kv"><small>Patient Name</small><strong>${esc(summary.patientName || 'CareWell Patient')}</strong></div>
            <div class="cw-pdf-kv"><small>Unique Patient Code</small><strong>${esc(summary.patientCode || '—')}</strong></div>
            <div class="cw-pdf-kv"><small>Phone &amp; Email</small><strong>${esc([summary.patientPhone, summary.patientEmail].filter(Boolean).join(' • ') || '—')}</strong></div>
            <div class="cw-pdf-kv"><small>Address</small><strong>${esc(summary.address || '—')}</strong></div>
            <div class="cw-pdf-kv"><small>Booked Service</small><strong>${esc(summary.serviceName || '—')} (${esc(summary.category || 'Care')})</strong></div>
            <div class="cw-pdf-kv"><small>Fee &amp; Payment</small><strong>&#8377;${Number(summary.price || 0)} / ${esc(summary.priceUnit || 'Visit')} (${esc(summary.paymentStatus || 'Pending')})</strong></div>
            <div class="cw-pdf-kv"><small>Booking Date &amp; Time</small><strong>${esc(bookedDate)}</strong></div>
            <div class="cw-pdf-kv"><small>Payment Verified Time</small><strong>${esc(paidDate)}</strong></div>
            <div class="cw-pdf-kv"><small>Medical Conditions / Mobility</small><strong>${esc(medCond)}${summary.mobilityStatus ? ' • ' + esc(summary.mobilityStatus) : ''}</strong></div>
            <div class="cw-pdf-kv"><small>Known Allergies</small><strong>${esc(allergies)}</strong></div>
          </div>
          ${summary.notes ? `<div style="font-size:0.78rem;color:#334155;background:#f1f5f9;padding:8px 10px;border-radius:8px;"><strong>Patient Booking Notes:</strong> ${esc(summary.notes)}</div>` : ''}
        </div>
      </div>
    `;
  }

  window.printAssignPdfSummary = function () {
    const el = document.getElementById('cwPrintableReferralPdf');
    if (!el) return;
    const win = window.open('', '_blank', 'width=820,height=720');
    if (!win) { toast('Allow popups to print/save PDF.'); return; }
    const doc = win.document;
    doc.open();
    doc.write('<!DOCTYPE html><html><head><title>CareWell Service Report</title>');
    doc.write('<style>body{font-family:Inter,Arial,sans-serif;padding:24px;color:#0f172a;}.cw-pdf-header{background:#0b4f8c;color:#fff;padding:16px;border-radius:10px 10px 0 0;display:flex;justify-content:space-between;align-items:center;}.cw-pdf-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:16px;border:1px solid #cbd5e1;border-top:none;border-radius:0 0 10px 10px;}.cw-pdf-kv small{display:block;font-size:11px;color:#64748b;text-transform:uppercase;}.cw-pdf-kv strong{font-size:13px;}button{display:none;}</style>');
    doc.write('</head><body></body></html>');
    doc.close();
    doc.body.innerHTML = el.outerHTML;
    setTimeout(() => { try { win.focus(); win.print(); } catch (e) {} }, 250);
  };

  window.renderNurseDoctorsGrid = function () {
    const grid = document.getElementById('nurseDoctorsListGrid');
    if (!grid) return;
    const q = String(document.getElementById('nurseDocSearchInput')?.value || '').trim().toLowerCase();
    const list = NURSE_DOCTORS_LIST.filter(doc => {
      if (!q) return true;
      const hay = `${doc.name} ${doc.doctorId} ${doc.specialty} ${doc.clinicName} ${doc.clinicAddress}`.toLowerCase();
      return hay.includes(q);
    });
    if (!list.length) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:30px;color:var(--text-dim);">No CareWell Doctors found matching your search.</div>';
      return;
    }
    grid.innerHTML = list.map(doc => {
      const init = esc((doc.name || 'D').trim().charAt(0).toUpperCase());
      const avatar = doc.photo ? `<img src="${esc(doc.photo)}" alt="Dr. ${esc(doc.name)}" />` : init;
      return `
        <article class="nurse-doc-card">
          <div style="display:flex;flex-direction:column;gap:12px;">
            <div class="nurse-doc-head">
              <div class="nurse-doc-avatar">${avatar}</div>
              <div style="flex:1;min-width:0;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                  <span class="nurse-doc-chip" style="background:rgba(56,189,248,0.16);color:#7dd3fc;">${esc(doc.doctorId || 'MD')}</span>
                  <span class="nurse-doc-chip" style="background:${doc.homeVisit ? 'rgba(16,185,129,0.16)' : 'rgba(148,163,184,0.14)'};color:${doc.homeVisit ? '#6ee7b7' : '#cbd5e1'};">${doc.homeVisit ? 'Home Visit' : 'Clinic Only'}</span>
                </div>
                <h3 style="margin:6px 0 2px;font-size:1rem;font-weight:800;color:#fff;">Dr. ${esc(doc.name)}</h3>
                <div style="font-size:0.78rem;font-weight:600;color:#f472b6;">${esc(doc.specialty || 'General Physician')}</div>
              </div>
            </div>
            <div class="nurse-doc-chips">
              ${doc.clinicName ? `<span class="nurse-doc-chip">${esc(doc.clinicName)}</span>` : ''}
              ${doc.experience ? `<span class="nurse-doc-chip">${esc(doc.experience)} yrs exp</span>` : ''}
              ${doc.nearestStation ? `<span class="nurse-doc-chip">Near ${esc(doc.nearestStation)}</span>` : ''}
              ${doc.workingTime ? `<span class="nurse-doc-chip">${esc(doc.workingTime)}</span>` : ''}
            </div>
          </div>
          <button type="button" class="nurse-doc-assign-btn" onclick="openNurseAssignModal('${esc(doc.doctorId || doc._id)}')">
            <span>Assign</span>
            <span>&rarr;</span>
          </button>
        </article>
      `;
    }).join('');
  };

  window.loadNurseSentReferrals = async function () {
    const host = document.getElementById('nurseSentReferralsHost');
    if (!host) return;
    try {
      const res = await fetch(apiUrl('/api/referrals/nurse'), { headers: sessionHeaders() });
      const data = await res.json();
      if (res.ok && data.ok && Array.isArray(data.referrals)) {
        NURSE_SENT_REFERRALS = data.referrals;
        if (!NURSE_SENT_REFERRALS.length) {
          host.innerHTML = '<div style="font-size:0.84rem;color:var(--text-dim);text-align:center;padding:18px;">No doctor assignments sent yet. Click "Assign" on any Doctor card above.</div>';
          return;
        }
        host.innerHTML = NURSE_SENT_REFERRALS.map(r => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 14px;border-radius:14px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);">
            <div>
              <div style="font-size:0.88rem;font-weight:700;color:#fff;">Dr. ${esc(r.doctorName)} &larr; ${esc(r.patientName)} (${esc(r.patientCode)})</div>
              <div style="font-size:0.76rem;color:var(--text-muted);margin-top:2px;">Service: ${esc(r.serviceName)} &bull; Code: <strong>${esc(r.serviceVerificationCode)}</strong> &bull; ${(r.attachments || []).length} Attachment(s)</div>
            </div>
            <span class="nurse-doc-chip" style="background:${r.status === 'Completed' ? 'rgba(16,185,129,0.2)' : r.status === 'Acknowledged' ? 'rgba(56,189,248,0.2)' : 'rgba(244,114,182,0.2)'};color:#fff;">${esc(r.status || 'Incoming')}</span>
          </div>
        `).join('');
      }
    } catch (e) {}
  };

  window.loadNurseDoctorDirectory = async function () {
    try {
      const res = await fetch(apiUrl('/api/referrals/doctors'), { headers: sessionHeaders() });
      const data = await res.json();
      if (res.ok && data.ok && Array.isArray(data.doctors)) {
        NURSE_DOCTORS_LIST = data.doctors;
        window.renderNurseDoctorsGrid();
      }
    } catch (e) {}
    window.loadNurseSentReferrals();
  };

  function renderAssignAttachmentsList() {
    const host = document.getElementById('assignAttachmentsListHost');
    if (!host) return;
    if (!ASSIGN_ATTACHMENTS.length) { host.innerHTML = ''; return; }
    host.innerHTML = ASSIGN_ATTACHMENTS.map((att, idx) => `
      <div class="assign-thumb-pill">
        ${att.mimeType.startsWith('image/') ? `<img src="${att.dataUrl}" alt="" />` : '<span>&#128196;</span>'}
        <span>${esc(att.name)} (${att.source === 'camera' ? 'Camera' : 'Upload'})</span>
        <button type="button" onclick="removeAssignAttachment(${idx})" style="background:none;border:none;color:#fda4af;font-weight:800;cursor:pointer;">&times;</button>
      </div>
    `).join('');
  }

  window.removeAssignAttachment = function (idx) {
    ASSIGN_ATTACHMENTS.splice(idx, 1);
    renderAssignAttachmentsList();
  };

  window.stopAssignCamera = function () {
    if (ASSIGN_CAM_STREAM) {
      try { ASSIGN_CAM_STREAM.getTracks().forEach(t => t.stop()); } catch (e) {}
      ASSIGN_CAM_STREAM = null;
    }
    const stage = document.getElementById('assignCameraStage');
    const openBtn = document.getElementById('openAssignCameraBtn');
    const video = document.getElementById('assignCameraVideo');
    if (video) video.srcObject = null;
    if (stage) stage.style.display = 'none';
    if (openBtn) openBtn.style.display = 'inline-block';
  };

  window.startAssignCamera = async function () {
    const errBox = document.getElementById('assignModalErrBox');
    if (errBox) errBox.style.display = 'none';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (errBox) { errBox.textContent = 'Camera unavailable in this browser. Use File Upload beside it.'; errBox.style.display = 'block'; }
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
      ASSIGN_CAM_STREAM = stream;
      const stage = document.getElementById('assignCameraStage');
      const openBtn = document.getElementById('openAssignCameraBtn');
      const video = document.getElementById('assignCameraVideo');
      video.srcObject = stream;
      await video.play();
      if (stage) stage.style.display = 'flex';
      if (openBtn) openBtn.style.display = 'none';
    } catch (err) {
      if (errBox) { errBox.textContent = 'Camera access denied or unavailable.'; errBox.style.display = 'block'; }
    }
  };

  window.captureAssignCameraPhoto = function () {
    const video = document.getElementById('assignCameraVideo');
    const canvas = document.getElementById('assignCameraCanvas');
    if (!video || !canvas || video.readyState < 2) return;
    if (ASSIGN_ATTACHMENTS.length >= 6) { toast('Maximum 6 attachments allowed.'); return; }
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    ASSIGN_ATTACHMENTS.push({
      name: `Cam-${new Date().toLocaleTimeString('en-IN').replace(/[:\s]/g, '')}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: Math.round((dataUrl.length * 3) / 4),
      dataUrl,
      source: 'camera',
    });
    renderAssignAttachmentsList();
    window.stopAssignCamera();
    toast('Camera snapshot attached!');
  };

  window.handleAssignFileSelect = function (event) {
    const files = Array.from(event.target?.files || []);
    const errBox = document.getElementById('assignModalErrBox');
    if (errBox) errBox.style.display = 'none';
    files.forEach(file => {
      if (ASSIGN_ATTACHMENTS.length >= 6) return;
      if (file.size > 6 * 1024 * 1024) {
        if (errBox) { errBox.textContent = `${file.name} exceeds 6 MB limit.`; errBox.style.display = 'block'; }
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        ASSIGN_ATTACHMENTS.push({
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          dataUrl: String(reader.result || ''),
          source: 'upload',
        });
        renderAssignAttachmentsList();
      };
      reader.readAsDataURL(file);
    });
    event.target.value = '';
  };

  window.openNurseAssignModal = function (doctorKey) {
    window.stopAssignCamera();
    const doc = NURSE_DOCTORS_LIST.find(d => d.doctorId === doctorKey || d._id === doctorKey);
    if (!doc) return;
    ASSIGN_ACTIVE_DOCTOR = doc;
    ASSIGN_ATTACHMENTS = [];
    document.getElementById('assignModalDocName').textContent = `Dr. ${doc.name} (${doc.doctorId})`;
    document.getElementById('assignModalDocMeta').textContent = `${doc.specialty || 'Doctor'} • ${doc.clinicName || 'CareWell Clinic'}`;
    document.getElementById('assignPatientUniqueCodeInput').value = '';
    document.getElementById('assignServiceCodeInput').value = '';
    document.getElementById('assignExtraNotesInput').value = '';
    document.getElementById('nurseAssignPdfPreview').style.display = 'none';
    document.getElementById('nurseAssignPdfPreview').innerHTML = '';
    document.getElementById('assignModalErrBox').style.display = 'none';
    renderAssignAttachmentsList();
    document.getElementById('nurseAssignDoctorModal').classList.add('open');
  };

  window.closeNurseAssignModal = function () {
    window.stopAssignCamera();
    document.getElementById('nurseAssignDoctorModal')?.classList.remove('open');
    ASSIGN_ACTIVE_DOCTOR = null;
  };

  window.fetchAssignServiceDetails = async function () {
    const pCode = String(document.getElementById('assignPatientUniqueCodeInput')?.value || '').trim().toUpperCase();
    const sCode = String(document.getElementById('assignServiceCodeInput')?.value || '').trim().toUpperCase();
    const errBox = document.getElementById('assignModalErrBox');
    const preview = document.getElementById('nurseAssignPdfPreview');
    const btn = document.getElementById('assignFetchServiceBtn');
    if (errBox) errBox.style.display = 'none';

    if (!sCode) {
      if (errBox) { errBox.textContent = 'Enter the Patient Service Verification Code first, then click Fetch.'; errBox.style.display = 'block'; }
      return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Fetching...'; }
    try {
      const qs = new URLSearchParams({ serviceCode: sCode, ...(pCode ? { patientCode: pCode } : {}) }).toString();
      const res = await fetch(apiUrl(`/api/referrals/lookup?${qs}`), { headers: sessionHeaders() });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.message || 'Could not fetch service details.');

      if (!pCode && data.summary?.patientCode) {
        document.getElementById('assignPatientUniqueCodeInput').value = data.summary.patientCode;
      }
      if (preview) {
        preview.innerHTML = buildNurseAssignPdfHtml(data.summary);
        preview.style.display = 'block';
      }
      toast('Service & Patient PDF details fetched!');
    } catch (err) {
      if (preview) { preview.style.display = 'none'; preview.innerHTML = ''; }
      if (errBox) { errBox.textContent = err.message || 'Lookup failed.'; errBox.style.display = 'block'; }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Fetch Details'; }
    }
  };

  window.submitNurseDoctorAssignment = async function () {
    if (!ASSIGN_ACTIVE_DOCTOR) return;
    const pCode = String(document.getElementById('assignPatientUniqueCodeInput')?.value || '').trim().toUpperCase();
    const sCode = String(document.getElementById('assignServiceCodeInput')?.value || '').trim().toUpperCase();
    const notes = String(document.getElementById('assignExtraNotesInput')?.value || '').trim();
    const errBox = document.getElementById('assignModalErrBox');
    const btn = document.getElementById('assignSubmitDoneBtn');
    if (errBox) errBox.style.display = 'none';

    if (!pCode) {
      if (errBox) { errBox.textContent = 'Please enter the Patient Unique Code.'; errBox.style.display = 'block'; }
      return;
    }
    if (!sCode) {
      if (errBox) { errBox.textContent = 'Please enter the Current Service Code and Fetch details.'; errBox.style.display = 'block'; }
      return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Assigning Doctor...'; }
    try {
      const res = await fetch(apiUrl('/api/referrals'), {
        method: 'POST',
        headers: sessionHeaders(true),
        body: JSON.stringify({
          doctorId: ASSIGN_ACTIVE_DOCTOR.doctorId || ASSIGN_ACTIVE_DOCTOR._id,
          patientCode: pCode,
          serviceCode: sCode,
          additionalInstructions: notes,
          attachments: ASSIGN_ATTACHMENTS,
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.message || 'Assignment failed.');
      window.closeNurseAssignModal();
      toast(data.message || 'Patient assigned to Doctor successfully!');
      window.loadNurseSentReferrals();
    } catch (err) {
      if (errBox) { errBox.textContent = err.message || 'Unable to assign doctor.'; errBox.style.display = 'block'; }
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = 'Done &mdash; Assign Doctor &rarr;'; }
    }
  };
})();
