// Drishti 2.0 — Voice Engine (src/content/voice.js)
//
// Role:
//   • Captures voice via the browser's Web Speech API (webkitSpeechRecognition),
//     run in Tara's extension frame (frame.js) so the mic is allowed once for Tara,
//     not once per website; in the page itself only where the frame can't listen.
//     Note: in Chrome/Edge this recognizer is cloud-backed — audio is sent to the
//     browser vendor's speech service. Only the RNNoise/decibel VAD runs locally.
//   • Hands each final transcript to voice-parser.js (parseVoiceCommand), which turns
//     text into a command ("Go to YouTube", "Search AI ethics", "Scroll down", "Back").
//   • Dispatches the command to content.js.

(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  /**
   * Should a frame recognizer error switch this page to in-page listening?
   * Yes when the frame can't use the microphone HERE but the user hasn't refused Tara:
   * the site's Permissions-Policy blocks it, or the frame never loaded. No when the
   * user said "Block" to Tara (the page would just ask again) or the mic is missing.
   */
  function shouldFallBack(error, info = {}) {
    if (error === "frame-unavailable") return true;
    if (error !== "not-allowed") return false;
    if (info.policyBlocked) return true;
    return info.permission != null && info.permission !== "denied";
  }

  /** The message when voice can't start. */
  function micHelp(error, backend, info = {}) {
    if (error === "audio-capture") return "🎙️ No microphone found. Check it is plugged in and not used by another app.";
    if (error === "unsupported") return "🎙️ This browser has no speech recognition. Use Edge or Chrome.";
    if (backend === "frame" && info.permission === "denied") {
      return "🎙️ The microphone is blocked for Tara. Allow it once in Edge: Settings → Cookies and site permissions → Microphone → Tara.";
    }
    return "🎙️ Mic permission needed. Click the lock/camera icon in your address bar to allow.";
  }

  /** Speech recognition in Tara's extension frame (via the gaze controller's port). */
  class FrameRecognizer {
    /** @param {{speechStart:(lang:string)=>Promise, speechStop:()=>void, onSpeech:any}} frame */
    constructor(frame) {
      this.frame = frame;
      frame.onSpeech = (d) => {
        if (d.type === "start") this.onstart?.();
        else if (d.type === "result") this.ontranscript?.(d.transcript, d.isFinal);
        else if (d.type === "error") this.onerror?.(d.error, { permission: d.permission, policyBlocked: !!d.policyBlocked });
        else if (d.type === "end") this.onend?.();
      };
    }
    start() {
      Promise.resolve()
        .then(() => this.frame.speechStart(navigator.language || "en-US"))
        .catch(() => { this.onerror?.("frame-unavailable"); this.onend?.(); });
    }
    stop() {
      try { this.frame.speechStop(); } catch (_) {}
    }
  }

  /** Speech recognition in the web page itself (the browser asks per website). */
  class PageRecognizer {
    static create() {
      const SR = root.SpeechRecognition || root.webkitSpeechRecognition;
      if (!SR) return null;
      try { return new PageRecognizer(new SR()); } catch (err) { console.error("[Drishti Voice] Initialization failed:", err); return null; }
    }
    constructor(r) {
      r.continuous = true;
      r.interimResults = false;
      r.lang = navigator.language || "en-US";
      r.maxAlternatives = 1;
      r.onstart = () => this.onstart?.();
      r.onresult = (event) => {
        const result = event.results?.[event.results.length - 1];
        if (result?.[0]) this.ontranscript?.(result[0].transcript, result.isFinal);
      };
      r.onerror = (event) => this.onerror?.(event.error, {});
      r.onend = () => this.onend?.();
      this.r = r;
    }
    start() { try { this.r.start(); } catch (_) { /* already running */ } }
    stop() { try { this.r.stop(); } catch (_) {} }
  }

  class VoiceEngine {
    constructor(options = {}) {
      this.options = options;
      this.active = false;
      this.isListening = false;
      this.recognition = null;
      this.restartTimer = null;
      this.hasFatalError = false;
      this.consecutiveFailures = 0;
      this.lastStartTime = 0;
      this.dictationMode = false;
      this.lastSpeechTime = 0;
      this.audioActive = false;
      this.audioState = { gateOpen: false, isSpeech: false, vadProb: 0, dB: -100 };
      this.onCommandCallback = options.onCommand || null;
      this.onStatusCallback = options.onStatus || null;
      this.toast = options.toast || ((msg) => console.log("[Drishti Voice]", msg));

      this._initSpeech();
    }

    _initSpeech() {
      // Prefer the extension frame: the microphone is then allowed ONCE for Tara, not
      // once per website. Fall back to listening in the page where the frame can't.
      const frame = this.options.frame;
      const rec = frame ? new FrameRecognizer(frame) : PageRecognizer.create();
      if (!rec) {
        console.warn("[Drishti Voice] SpeechRecognition not supported in this browser.");
        return;
      }
      this.backend = frame ? "frame" : "page";
      this._attach(rec);
    }

    /** Wire a recognizer (FrameRecognizer or PageRecognizer: same small interface). */
    _attach(r) {
      this.recognition = r;
      r.onstart = () => {
        this.isListening = true;
        this.consecutiveFailures = 0;
        this._emitStatus({ active: this.active, isListening: true });
      };

      r.ontranscript = (text, isFinal) => {
        const transcript = String(text || "").trim();
        NS.log?.(`[Drishti Voice] Heard via ${this.backend} (final: ${isFinal}): "${transcript}"`);
        this._handleTranscript(transcript);
      };

      r.onerror = (error, info = {}) => {
        console.warn(`[Drishti Voice] Error (${this.backend}):`, error, info);

        // The frame can't listen on this site (its policy, or no frame): use the page.
        if (this.backend === "frame" && shouldFallBack(error, info)) {
          this._fallBackToPage(info);
          return;
        }

        // Fatal errors: mic not allowed, no microphone hardware, service blocked
        if (error === "not-allowed" || error === "service-not-allowed" || error === "audio-capture" || error === "unsupported") {
          this.hasFatalError = true;
          this.stop();
          this.toast(micHelp(error, this.backend, info), 6000);
          return;
        }

        // Network error in Chromium is simply a routine cloud streaming timeout (occurs every ~20-30s).
        // Do NOT treat as fatal: let onend silently refresh the stream so the button stays ON.
        if (error === "network") {
          NS.log?.("[Drishti Voice] Routine cloud socket refresh (20-30s timeout). Reconnecting...");
          return;
        }

        // Non-fatal errors like 'no-speech' are natural when the user pauses speaking
        if (error === "no-speech" || error === "aborted") return;

        this.consecutiveFailures++;
        if (this.consecutiveFailures > 3) {
          this.hasFatalError = true;
          this.stop();
          this.toast("🎙️ Voice paused due to repeated recognition errors.");
        }
      };

      r.onend = () => {
        this.isListening = false;
        if (this._switching) return; // a fallback is starting the page recognizer

        // If stopped by user or fatal error, do NOT restart
        if (!this.active || this.hasFatalError) {
          this._emitStatus({ active: false, isListening: false });
          return;
        }

        // Rate-limit restarts: if session died too quickly (<1000ms), wait before retrying
        const elapsed = Date.now() - this.lastStartTime;
        const delay = elapsed < 1200 ? 1500 : 350;

        clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (this.active && !this.hasFatalError && !this.isListening) {
            this.lastStartTime = Date.now();
            this.recognition.start();
          }
        }, delay);
      };
    }

    /** Once per page: the frame can't listen here, so listen in the page (asks on this site). */
    _fallBackToPage(info) {
      const page = PageRecognizer.create();
      if (!page) {
        this.hasFatalError = true;
        this.stop();
        this.toast("🎙️ Voice isn't available on this page.", 4000);
        return;
      }
      this._switching = true;
      try { this.recognition?.stop(); } catch (_) {}
      this.backend = "page";
      this._attach(page);
      this._switching = false;
      this.toast(info.policyBlocked
        ? "🎙️ This site blocks Tara's microphone, so this site will ask for it once."
        : "🎙️ Listening through this page instead — it may ask for the microphone.", 5000);
      if (this.active) {
        this.lastStartTime = Date.now();
        page.start();
      }
    }

    _emitStatus(state) {
      if (typeof this.onStatusCallback === "function") {
        this.onStatusCallback(state);
      }
    }

    updateAudioState(state) {
      if (!state) return;
      this.audioState = state;
      this.audioActive = true;
      if (state.isSpeech) {
        this.lastSpeechTime = Date.now();
      }
    }

    async start(showToast = true) {
      if (!this.recognition) {
        this.toast("Speech Recognition not supported on this page.");
        return false;
      }

      this.active = true;
      this.hasFatalError = false;
      this.consecutiveFailures = 0;
      this.lastSpeechTime = Date.now(); // 1500ms grace window on startup
      this._emitStatus({ active: true, isListening: false });

      // Start the extension-frame audio processor (RNNoise + Decibel Gate)
      try {
        this.options.startAudioProcessor?.();
      } catch (e) {
        console.warn("[Drishti Voice] startAudioProcessor failed:", e);
      }

      this.lastStartTime = Date.now();
      this.recognition.start();
      if (showToast) {
        this.toast("🎙️ Voice Active — say 'Scroll down', 'Search [topic]'...", 3000);
      }
      return true;
    }

    stop() {
      this.active = false;
      this.audioActive = false;
      clearTimeout(this.restartTimer);

      // Stop the extension-frame audio processor
      try {
        this.options.stopAudioProcessor?.();
      } catch (e) {
        console.warn("[Drishti Voice] stopAudioProcessor failed:", e);
      }

      this.recognition?.stop();
      this._emitStatus({ active: false, isListening: false });
    }

    async toggle() {
      if (this.active) {
        this.stop();
        this.toast("🎙️ Voice Paused");
        return false;
      } else {
        return await this.start();
      }
    }

    setDictationMode(enabled) {
      this.dictationMode = !!enabled;
      NS.log?.(`[Drishti Voice] Dictation mode set to: ${this.dictationMode}`);
    }

    _handleTranscript(rawText) {
      if (!rawText) return;

      // Two-Stage Audio Guard: Decibel Gate + RNNoise Neural VAD
      // When audio processor is active, verify that human speech was confirmed
      // within the last 1400ms. If not, this transcript is background noise / fan / cough.
      if (this.audioActive) {
        const elapsed = Date.now() - this.lastSpeechTime;
        if (elapsed > 1400) {
          NS.log?.(`[Drishti Voice] Blocked non-speech noise trigger: "${rawText}" (VAD silent for ${elapsed}ms)`);
          return;
        }
      }

      // Parsing lives in voice-parser.js (pure, unit-tested: tests/voice-parser.test.js).
      const parse = NS.parseVoiceCommand;
      if (typeof parse !== "function") {
        console.error("[Drishti Voice] voice-parser.js not loaded — check manifest order");
        return;
      }
      const cmd = parse(rawText, { dictationMode: this.dictationMode, cardMode: !!NS.resultCardOpen });
      if (!cmd) return;
      NS.log?.("[Drishti Voice] Parsed:", cmd);

      if (cmd.toast) this.toast(cmd.toast, cmd.toastMs);
      // help / unrecognized are informational only — nothing to dispatch.
      if (cmd.action === "help" || cmd.action === "unrecognized") return;

      const { toast, toastMs, ...command } = cmd;
      this._dispatch({ ...command, transcript: rawText });
    }

    _dispatch(commandData) {
      if (typeof this.onCommandCallback === "function") {
        this.onCommandCallback(commandData);
      }
    }
  }

  NS.VoiceEngine = VoiceEngine;
  if (typeof module !== "undefined" && module.exports) module.exports = { shouldFallBack, micHelp, FrameRecognizer, VoiceEngine };
})();
