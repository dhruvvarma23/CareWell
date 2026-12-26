(function () {
  const AUDIO_SRC = "notification%20sound%202.mp3";
  let audioCtx = null;
  let audioBuffer = null;
  let bufferFetchPromise = null;
  let htmlAudioFallback = null;
  let htmlUnlocked = false;
  let lastPlayedAt = 0;
  let pendingPlayAfterUnlock = false;

  function getAudioContext() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        try {
          audioCtx = new Ctx();
        } catch {
          audioCtx = null;
        }
      }
    }
    return audioCtx;
  }

  function ensureHtmlAudio() {
    if (!htmlAudioFallback) {
      htmlAudioFallback = new Audio(AUDIO_SRC);
      htmlAudioFallback.preload = "auto";
      htmlAudioFallback.volume = 0.95;
    }
    return htmlAudioFallback;
  }

  function loadAudioBuffer() {
    if (audioBuffer) return Promise.resolve(audioBuffer);
    if (bufferFetchPromise) return bufferFetchPromise;
    const ctx = getAudioContext();
    if (!ctx || typeof fetch !== "function") return Promise.resolve(null);
    bufferFetchPromise = fetch(AUDIO_SRC, { cache: "force-cache" })
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((arr) => {
        if (!arr) return null;
        return new Promise((resolve) => {
          try {
            const p = ctx.decodeAudioData(
              arr.slice(0),
              (decoded) => {
                audioBuffer = decoded;
                resolve(decoded);
              },
              () => resolve(null)
            );
            if (p && typeof p.then === "function") {
              p.then((decoded) => {
                audioBuffer = decoded || audioBuffer;
                resolve(decoded || null);
              }).catch(() => resolve(null));
            }
          } catch {
            resolve(null);
          }
        });
      })
      .catch(() => null);
    return bufferFetchPromise;
  }

  function playSynthChime(ctx) {
    try {
      const now = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.001, now);
      master.gain.linearRampToValueAtTime(0.28, now + 0.015);
      master.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
      master.connect(ctx.destination);

      const osc1 = ctx.createOscillator();
      osc1.type = "sine";
      osc1.frequency.setValueAtTime(587.33, now); // D5
      osc1.connect(master);
      osc1.start(now);
      osc1.stop(now + 0.34);

      const osc2 = ctx.createOscillator();
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(880.0, now + 0.11); // A5
      osc2.connect(master);
      osc2.start(now + 0.11);
      osc2.stop(now + 0.62);
      return true;
    } catch {
      return false;
    }
  }

  function tryPlayViaHtmlAudio() {
    try {
      const base = ensureHtmlAudio();
      // Clone so overlapping popups never cancel each other
      const el = htmlUnlocked && base.readyState >= 2 ? base.cloneNode(true) : base;
      el.volume = 0.95;
      el.currentTime = 0;
      const p = el.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          htmlUnlocked = true;
        }).catch(() => {
          pendingPlayAfterUnlock = true;
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  function playSoundNow() {
    const ctx = getAudioContext();

    // Strategy 1: Reuse single persistent Web AudioContext (never hits browser's 6-context limit!)
    if (ctx) {
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {});
      }
      if (ctx.state === "running") {
        if (audioBuffer) {
          try {
            const src = ctx.createBufferSource();
            const gain = ctx.createGain();
            gain.gain.value = 0.95;
            src.buffer = audioBuffer;
            src.connect(gain);
            gain.connect(ctx.destination);
            src.start(0);
            pendingPlayAfterUnlock = false;
            return;
          } catch {}
        }
        // Buffer still decoding: trigger synth chime instantly so popup is NEVER silent
        loadAudioBuffer();
        if (playSynthChime(ctx)) {
          pendingPlayAfterUnlock = false;
          return;
        }
      }
    }

    // Strategy 2: HTML5 Audio element (fallback if AudioContext is suspended/unavailable)
    tryPlayViaHtmlAudio();
    if (ctx && ctx.state !== "running") {
      pendingPlayAfterUnlock = true;
    }
  }

  function unlockAudio() {
    const ctx = getAudioContext();
    if (ctx) {
      if (ctx.state === "suspended") {
        ctx.resume().then(() => {
          loadAudioBuffer();
          if (pendingPlayAfterUnlock) {
            pendingPlayAfterUnlock = false;
            playSoundNow();
          }
        }).catch(() => {});
      } else {
        loadAudioBuffer();
      }
    }

    if (!htmlUnlocked) {
      const a = ensureHtmlAudio();
      const prevVol = a.volume;
      try {
        a.volume = 0;
        const p = a.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            a.pause();
            a.currentTime = 0;
            a.volume = prevVol;
            htmlUnlocked = true;
          }).catch(() => {
            a.volume = prevVol;
          });
        }
      } catch {
        a.volume = prevVol;
      }
    }
  }

  // Keep unlock listeners active (NO { once: true }!) so every gesture retries until unlocked
  ["pointerdown", "click", "keydown", "touchstart"].forEach((evt) => {
    window.addEventListener(evt, unlockAudio, { passive: true });
  });

  // Preload MP3 buffer early
  loadAudioBuffer();
  ensureHtmlAudio();

  window.playCarewellNotifSound = function (opts) {
    const force = Boolean(opts && opts.force);
    const now = Date.now();
    // Tiny debounce (250ms) only stops exact duplicate SSE + poll double-rings, never real popups
    if (!force && now - lastPlayedAt < 250) return;
    lastPlayedAt = now;
    playSoundNow();
  };

  // Unify legacy admin chime name with shared reliable engine
  window.playLiveNotifChime = function (opts) {
    window.playCarewellNotifSound(opts);
  };
})();
