/**
 * CareWell Shared Emergency Siren Broadcast Engine
 * Shared by Doctor Portal (head-doctor-dashboard.html) & Nurse Portal (nurse-dashboard.html).
 * Features:
 *  - Exact same rotating cylindrical beacon siren icon in top header while active
 *  - Looping real-siren.mp3 audio while active (with safe autoplay unlock + mute toggle)
 *  - Shows emergency directive NOTE in a snackbar/popup ONLY ONCE per account per alertId
 *  - Renders Emergency tab with live status + "Show Note" button to re-read anytime
 *  - Real-time SSE updates + 10s resilient fallback poll
 */
(function () {
  if (window.CarewellSiren) return;

  const STYLE_ID = 'cw-emergency-siren-styles';
  const SNACK_ID = 'cwSirenNoteSnackbar';
  const HEADER_BTN_ID = 'cwLiveHeaderSiren';

  const state = {
    role: 'staff',
    getAccountId: () => 'unknown',
    apiBase: '',
    headerMountEl: null,
    sectionHostEl: null,
    onOpenEmergencyTab: null,
    active: false,
    alert: null,
    muted: false,
    audioEl: null,
    pollTimer: null,
    gestureBound: false,
    initialized: false,
  };

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${HEADER_BTN_ID} {
        position: relative;
        display: none;
        align-items: center;
        gap: 10px;
        padding: 4px 12px 4px 7px;
        border-radius: 12px;
        cursor: pointer;
        border: 1px solid rgba(239, 68, 68, 0.55);
        background: linear-gradient(135deg, rgba(28, 8, 8, 0.96) 0%, rgba(16, 6, 6, 0.98) 100%);
        box-shadow: 0 4px 18px rgba(0, 0, 0, 0.45), 0 0 18px rgba(239, 68, 68, 0.42);
        transition: transform 200ms ease, box-shadow 200ms ease;
        flex-shrink: 0;
        user-select: none;
      }
      #${HEADER_BTN_ID}.is-live { display: inline-flex; }
      #${HEADER_BTN_ID}:hover {
        transform: translateY(-1px);
        box-shadow: 0 6px 22px rgba(0, 0, 0, 0.6), 0 0 26px rgba(239, 68, 68, 0.72);
      }
      .cw-siren-aura {
        position: absolute;
        left: -6px;
        top: -6px;
        width: 44px;
        height: 44px;
        border-radius: 50%;
        pointer-events: none;
        animation: cwBeaconAuraSpin 0.7s ease-in-out infinite;
      }
      @keyframes cwBeaconAuraSpin {
        0%   { opacity: 0.35; transform: scale(0.9); box-shadow: 0 0 14px rgba(239, 68, 68, 0.45); }
        25%  { opacity: 1; transform: scale(1.32); box-shadow: 0 0 26px rgba(239, 68, 68, 0.95), 0 0 42px rgba(255, 30, 30, 0.6); }
        50%  { opacity: 0.35; transform: scale(0.95); box-shadow: 0 0 14px rgba(239, 68, 68, 0.4); }
        75%  { opacity: 0.15; transform: scale(0.85); box-shadow: 0 0 8px rgba(239, 68, 68, 0.2); }
        100% { opacity: 0.35; transform: scale(0.9); box-shadow: 0 0 14px rgba(239, 68, 68, 0.45); }
      }
      .cw-cyl-unit {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        z-index: 1;
        filter: drop-shadow(0 2px 5px rgba(0,0,0,0.8));
      }
      .cw-cyl-dome {
        position: relative;
        width: 24px;
        height: 28px;
        border-radius: 12px 12px 3px 3px;
        background: linear-gradient(180deg, rgba(239, 68, 68, 0.85) 0%, rgba(185, 28, 28, 0.95) 100%);
        border: 1px solid rgba(255, 130, 130, 0.65);
        overflow: hidden;
        box-shadow: inset 0 0 10px rgba(0,0,0,0.55), inset 0 2px 5px rgba(255,255,255,0.65);
      }
      .cw-cyl-ribs {
        position: absolute;
        inset: 0;
        background: repeating-linear-gradient(90deg, rgba(0,0,0,0.26) 0px, rgba(0,0,0,0.26) 2px, rgba(255,255,255,0.18) 2px, rgba(255,255,255,0.18) 4px);
        z-index: 3;
        pointer-events: none;
      }
      .cw-cyl-bulb {
        position: absolute;
        top: 10px;
        left: 9px;
        width: 5px;
        height: 8px;
        border-radius: 3px;
        background: #fff;
        box-shadow: 0 0 6px #fff, 0 0 12px #ff4444;
        z-index: 4;
      }
      .cw-cyl-beam {
        position: absolute;
        top: 6px;
        height: 17px;
        border-radius: 50%;
        background: radial-gradient(ellipse at center, #fff 15%, #ff2222 55%, rgba(220,38,38,0) 80%);
        z-index: 2;
        animation: cwCylBeaconSpin 0.7s linear infinite;
      }
      @keyframes cwCylBeaconSpin {
        0%   { left: 0px; width: 12px; opacity: 0.65; filter: brightness(1.3); }
        25%  { left: 2px; width: 19px; opacity: 1; filter: brightness(2.8) contrast(1.35); box-shadow: 0 0 18px #ff0022, 0 0 30px #fff; }
        50%  { left: 11px; width: 12px; opacity: 0.65; filter: brightness(1.3); }
        75%  { left: 7px; width: 8px; opacity: 0.2; filter: brightness(0.4); }
        100% { left: 0px; width: 12px; opacity: 0.65; filter: brightness(1.3); }
      }
      .cw-cyl-collar {
        width: 26px;
        height: 3px;
        background: linear-gradient(90deg, #64748b 0%, #cbd5e1 40%, #fff 50%, #cbd5e1 60%, #64748b 100%);
        z-index: 2;
      }
      .cw-cyl-base {
        width: 30px;
        height: 7px;
        background: linear-gradient(180deg, #475569 0%, #1e293b 55%, #090d16 100%);
        border-radius: 0 0 4px 4px;
        border: 1px solid rgba(255,255,255,0.16);
        border-top: none;
      }
      .cw-siren-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
        text-align: left;
        z-index: 1;
      }
      .cw-siren-tag {
        display: flex;
        align-items: center;
        gap: 5px;
      }
      .cw-siren-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #ef4444;
        box-shadow: 0 0 8px #ef4444;
        animation: cwSirenDot 0.65s infinite alternate;
      }
      @keyframes cwSirenDot {
        from { opacity: 0.35; transform: scale(0.9); }
        to   { opacity: 1; transform: scale(1.35); }
      }
      .cw-siren-top {
        font-size: 10.5px;
        font-weight: 900;
        letter-spacing: 0.08em;
        color: #fca5a5;
        line-height: 1;
        white-space: nowrap;
      }
      .cw-siren-sub {
        font-size: 9px;
        font-weight: 700;
        color: rgba(255,255,255,0.72);
        letter-spacing: 0.04em;
        white-space: nowrap;
      }
      #${SNACK_ID} {
        position: fixed;
        right: 18px;
        bottom: 20px;
        z-index: 10050;
        width: min(430px, calc(100vw - 28px));
        background: linear-gradient(145deg, #2b090e 0%, #160508 100%);
        color: #fff;
        border: 2px solid #ef4444;
        border-radius: 18px;
        padding: 16px 18px;
        box-shadow: 0 18px 46px rgba(0,0,0,0.65), 0 0 28px rgba(239,68,68,0.45);
        display: none;
        flex-direction: column;
        gap: 10px;
        font-family: Inter, 'Segoe UI', sans-serif;
        animation: cwSnackSlideUp 260ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      #${SNACK_ID}.open { display: flex; }
      @keyframes cwSnackSlideUp {
        from { opacity: 0; transform: translateY(18px) scale(0.98); }
        to   { opacity: 1; transform: translateY(0) scale(1); }
      }
      .cw-snack-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .cw-snack-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: rgba(239,68,68,0.22);
        border: 1px solid rgba(248,113,113,0.55);
        color: #fecaca;
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.08em;
        padding: 4px 10px;
        border-radius: 999px;
        text-transform: uppercase;
      }
      .cw-snack-note {
        background: rgba(255,255,255,0.08);
        border: 1px solid rgba(255,255,255,0.16);
        border-radius: 12px;
        padding: 12px 14px;
        font-size: 13.5px;
        line-height: 1.55;
        color: #fef2f2;
        white-space: pre-wrap;
        max-height: 190px;
        overflow-y: auto;
      }
      .cw-snack-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
      }
      .cw-snack-btn {
        border: none;
        border-radius: 10px;
        padding: 8px 13px;
        font-size: 12px;
        font-weight: 800;
        cursor: pointer;
        transition: opacity 150ms ease;
      }
      .cw-snack-btn:hover { opacity: 0.92; }
      .cw-snack-btn.primary { background: #ef4444; color: #fff; }
      .cw-snack-btn.ghost { background: rgba(255,255,255,0.12); color: #f8fafc; border: 1px solid rgba(255,255,255,0.2); }
      @media (max-width: 640px) {
        .cw-siren-text { display: none; }
        #${HEADER_BTN_ID} { padding: 4px 7px; gap: 0; }
      }
    `;
    document.head.appendChild(style);
  }

  function seenKey(alertId) {
    const acct = String(state.getAccountId?.() || 'anon').trim() || 'anon';
    return `cw_seen_siren_${state.role}_${acct}_${alertId}`;
  }

  function hasSeenAlert(alertId) {
    if (!alertId) return false;
    try { return localStorage.getItem(seenKey(alertId)) === '1'; } catch { return false; }
  }

  function markAlertSeen(alertId) {
    if (!alertId) return;
    try { localStorage.setItem(seenKey(alertId), '1'); } catch {}
  }

  function ensureHeaderButton() {
    if (!state.headerMountEl) return null;
    let btn = document.getElementById(HEADER_BTN_ID);
    if (btn) return btn;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.id = HEADER_BTN_ID;
    btn.title = 'EMERGENCY SIREN ACTIVE — Click to open Emergency tab';
    btn.innerHTML = `
      <div class="cw-siren-aura" aria-hidden="true"></div>
      <div class="cw-cyl-unit" aria-hidden="true">
        <div class="cw-cyl-dome">
          <div class="cw-cyl-ribs"></div>
          <div class="cw-cyl-bulb"></div>
          <div class="cw-cyl-beam"></div>
        </div>
        <div class="cw-cyl-collar"></div>
        <div class="cw-cyl-base"></div>
      </div>
      <div class="cw-siren-text">
        <div class="cw-siren-tag">
          <span class="cw-siren-dot"></span>
          <span class="cw-siren-top">SIREN LIVE</span>
        </div>
        <span class="cw-siren-sub">CODE RED • ACTIVE</span>
      </div>
    `;
    btn.addEventListener('click', () => {
      if (typeof state.onOpenEmergencyTab === 'function') state.onOpenEmergencyTab();
      else showNote();
    });
    state.headerMountEl.prepend(btn);
    return btn;
  }

  function ensureSnackbar() {
    let el = document.getElementById(SNACK_ID);
    if (el) return el;
    el = document.createElement('div');
    el.id = SNACK_ID;
    el.setAttribute('role', 'alert');
    el.setAttribute('aria-live', 'assertive');
    el.innerHTML = `
      <div class="cw-snack-head">
        <span class="cw-snack-badge"><span class="cw-siren-dot"></span><span id="cwSnackCodeLabel">EMERGENCY CODE RED</span></span>
        <button type="button" id="cwSnackCloseBtn" style="background:none;border:none;color:#fca5a5;font-size:20px;line-height:1;cursor:pointer;" aria-label="Dismiss">&times;</button>
      </div>
      <div style="font-size:12px;color:#fecaca;font-weight:600;" id="cwSnackMeta">Broadcasted by Proprietor — Seema Prajapati</div>
      <div class="cw-snack-note" id="cwSnackNoteBody"></div>
      <div class="cw-snack-actions">
        <button type="button" class="cw-snack-btn ghost" id="cwSnackMuteBtn">Mute Siren</button>
        <div style="display:flex;gap:8px;">
          <button type="button" class="cw-snack-btn ghost" id="cwSnackOpenTabBtn">Emergency Tab</button>
          <button type="button" class="cw-snack-btn primary" id="cwSnackOkBtn">Got It</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    const closeFn = () => el.classList.remove('open');
    el.querySelector('#cwSnackCloseBtn')?.addEventListener('click', closeFn);
    el.querySelector('#cwSnackOkBtn')?.addEventListener('click', closeFn);
    el.querySelector('#cwSnackMuteBtn')?.addEventListener('click', () => {
      toggleMute();
      el.querySelector('#cwSnackMuteBtn').textContent = state.muted ? 'Unmute Siren' : 'Mute Siren';
    });
    el.querySelector('#cwSnackOpenTabBtn')?.addEventListener('click', () => {
      closeFn();
      if (typeof state.onOpenEmergencyTab === 'function') state.onOpenEmergencyTab();
    });
    return el;
  }

  function startSirenAudio() {
    if (!state.active || state.muted) return;
    try {
      if (!state.audioEl) {
        state.audioEl = new Audio('real-siren.mp3');
        state.audioEl.loop = true;
        state.audioEl.preload = 'auto';
        state.audioEl.volume = 0.85;
      }
      const p = state.audioEl.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // Autoplay blocked until next user gesture; bind one-time retry
          if (!state.gestureBound) {
            state.gestureBound = true;
            const retry = () => {
              document.removeEventListener('pointerdown', retry, true);
              document.removeEventListener('keydown', retry, true);
              state.gestureBound = false;
              if (state.active && !state.muted) startSirenAudio();
            };
            document.addEventListener('pointerdown', retry, true);
            document.addEventListener('keydown', retry, true);
          }
        });
      }
    } catch {}
  }

  function stopSirenAudio() {
    try {
      if (state.audioEl) {
        state.audioEl.pause();
        state.audioEl.currentTime = 0;
      }
    } catch {}
  }

  function toggleMute() {
    state.muted = !state.muted;
    if (state.muted) stopSirenAudio();
    else if (state.active) startSirenAudio();
    renderEmergencySection();
  }

  function showNote() {
    if (!state.alert || !state.alert.note) {
      const sn = ensureSnackbar();
      sn.querySelector('#cwSnackCodeLabel').textContent = 'EMERGENCY STANDBY';
      sn.querySelector('#cwSnackMeta').textContent = 'No active emergency broadcast right now.';
      sn.querySelector('#cwSnackNoteBody').textContent = 'All CareWell emergency protocols are currently on normal standby.';
      sn.querySelector('#cwSnackMuteBtn').style.display = 'none';
      sn.classList.add('open');
      return;
    }
    const sn = ensureSnackbar();
    sn.querySelector('#cwSnackCodeLabel').textContent = `EMERGENCY ${state.alert.codeLabel || 'CODE RED'}`;
    const timeStr = state.alert.triggeredAt
      ? new Date(state.alert.triggeredAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true })
      : 'Just Now';
    sn.querySelector('#cwSnackMeta').textContent = `${state.alert.triggeredBy || 'Proprietor — Seema Prajapati'} • ${timeStr}`;
    sn.querySelector('#cwSnackNoteBody').textContent = state.alert.note;
    const muteBtn = sn.querySelector('#cwSnackMuteBtn');
    if (muteBtn) {
      muteBtn.style.display = state.active ? 'inline-flex' : 'none';
      muteBtn.textContent = state.muted ? 'Unmute Siren' : 'Mute Siren';
    }
    sn.classList.add('open');
  }

  function renderEmergencySection(customHost) {
    const host = customHost || state.sectionHostEl;
    if (!host) return;
    if (customHost) state.sectionHostEl = customHost;
    const isDark = state.role === 'nurse';
    const textMain = isDark ? '#ffffff' : '#0f172a';
    const textSub = isDark ? 'rgba(255,255,255,0.72)' : '#475569';
    const cardBg = isDark ? 'rgba(255,255,255,0.04)' : '#ffffff';
    const cardBorder = isDark ? 'rgba(255,255,255,0.12)' : '#e2e8f0';

    if (state.active && state.alert) {
      const timeStr = state.alert.triggeredAt
        ? new Date(state.alert.triggeredAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
        : 'Active Now';
      host.innerHTML = `
        <div style="background:linear-gradient(135deg,rgba(220,38,38,0.16),rgba(127,29,29,0.22));border:2px solid #ef4444;border-radius:20px;padding:22px 24px;display:flex;flex-direction:column;gap:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div style="display:flex;align-items:center;gap:10px;">
              <span class="cw-siren-dot" style="width:12px;height:12px;"></span>
              <div>
                <div style="font-size:11px;font-weight:900;letter-spacing:0.1em;color:${isDark ? '#fca5a5' : '#b91c1c'};text-transform:uppercase;">LIVE HOSPITAL EMERGENCY &bull; ${esc(state.alert.codeLabel || 'CODE RED')}</div>
                <div style="font-size:19px;font-weight:800;color:${textMain};margin-top:2px;">Emergency Siren Is Currently Active</div>
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" id="cwEmShowNoteBtn" style="background:#ef4444;color:#fff;border:none;border-radius:10px;padding:9px 16px;font-size:12.5px;font-weight:800;cursor:pointer;">Show Note</button>
              <button type="button" id="cwEmMuteBtn" style="background:${isDark ? 'rgba(255,255,255,0.12)' : '#fee2e2'};color:${isDark ? '#fff' : '#991b1b'};border:1px solid ${isDark ? 'rgba(255,255,255,0.24)' : '#fca5a5'};border-radius:10px;padding:9px 16px;font-size:12.5px;font-weight:800;cursor:pointer;">${state.muted ? 'Unmute Siren' : 'Mute Siren'}</button>
            </div>
          </div>
          <div style="font-size:12.5px;color:${textSub};">Triggered by <strong>${esc(state.alert.triggeredBy || 'Proprietor — Seema Prajapati')}</strong> &bull; ${esc(timeStr)}</div>
          <div style="background:${isDark ? 'rgba(0,0,0,0.34)' : '#fff1f2'};border:1px solid ${isDark ? 'rgba(248,113,113,0.4)' : '#fecdd3'};border-radius:14px;padding:14px 16px;font-size:13.5px;line-height:1.55;color:${isDark ? '#fef2f2' : '#881337'};white-space:pre-wrap;">${esc(state.alert.note)}</div>
          <div style="font-size:12px;color:${textSub};">The top header siren icon stays live while this emergency alert is active. The popup note auto-displays once per account — use <strong>Show Note</strong> anytime to re-open it.</div>
        </div>
      `;
      host.querySelector('#cwEmShowNoteBtn')?.addEventListener('click', showNote);
      host.querySelector('#cwEmMuteBtn')?.addEventListener('click', toggleMute);
    } else {
      host.innerHTML = `
        <div style="background:${cardBg};border:1px solid ${cardBorder};border-radius:20px;padding:28px 24px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:10px;">
          <div style="width:48px;height:48px;border-radius:50%;background:rgba(16,185,129,0.16);color:#10b981;display:grid;place-items:center;font-size:22px;font-weight:900;">&#10003;</div>
          <div style="font-size:17px;font-weight:800;color:${textMain};">Normal Standby — No Active Siren Alert</div>
          <div style="font-size:13px;color:${textSub};max-width:460px;">Whenever the Proprietor activates a Hospital Code Red siren alert, the rotating siren icon will go live in your top header, the siren sound will alert your device, and the directive note will appear here.</div>
        </div>
      `;
    }
  }

  function applyPayload(payload) {
    const isActive = Boolean(payload && payload.active && payload.alert);
    const prevAlertId = state.alert?.alertId || '';
    const newAlertId = isActive ? String(payload.alert.alertId || '') : '';

    state.active = isActive;
    state.alert = isActive ? payload.alert : null;

    const btn = ensureHeaderButton();
    if (btn) btn.classList.toggle('is-live', isActive);

    if (isActive) {
      if (newAlertId && newAlertId !== prevAlertId) {
        state.muted = false;
      }
      startSirenAudio();
      // Show snackbar NOTE ONLY ONCE per account per alertId!
      if (newAlertId && !hasSeenAlert(newAlertId)) {
        markAlertSeen(newAlertId);
        showNote();
      }
    } else {
      state.muted = false;
      stopSirenAudio();
      const sn = document.getElementById(SNACK_ID);
      if (sn) sn.classList.remove('open');
    }

    renderEmergencySection();
  }

  async function pollActive() {
    try {
      const base = String(state.apiBase || '').replace(/\/$/, '');
      const res = await fetch(`${base}/api/support/siren/active`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok) applyPayload(data);
    } catch {}
  }

  function init(opts = {}) {
    state.role = opts.role || 'staff';
    if (typeof opts.getAccountId === 'function') state.getAccountId = opts.getAccountId;
    state.apiBase = opts.apiBase || window.location.origin;
    state.headerMountEl = opts.headerMountEl || null;
    state.sectionHostEl = opts.sectionHostEl || null;
    state.onOpenEmergencyTab = opts.onOpenEmergencyTab || null;

    injectStyles();
    ensureHeaderButton();
    renderEmergencySection();

    if (!state.initialized) {
      state.initialized = true;
      pollActive();
      if (state.pollTimer) clearInterval(state.pollTimer);
      state.pollTimer = setInterval(pollActive, 10000);
    }
  }

  window.CarewellSiren = {
    init,
    handleSseUpdate: applyPayload,
    showNote,
    toggleMute,
    renderEmergencySection,
    pollActive,
  };
})();
