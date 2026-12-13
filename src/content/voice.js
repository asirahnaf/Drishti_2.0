// Drishti 2.0 — Voice Engine (src/content/voice.js)
//
// Role:
//   • Captures voice via the browser's Web Speech API (webkitSpeechRecognition).
//     Note: in Chrome/Edge this recognizer is cloud-backed — audio is sent to the
//     browser vendor's speech service. Only the RNNoise/decibel VAD runs locally.
//   • Hands each final transcript to voice-parser.js (parseVoiceCommand), which turns
//     text into a command ("Go to YouTube", "Search AI ethics", "Scroll down", "Back").
//   • Dispatches the command to content.js.

(() => {
  "use strict";

  const NS = (window.Drishti = window.Drishti || {});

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
      const SpeechRecognition =
        window.SpeechRecognition || window.webkitSpeechRecognition;

      if (!SpeechRecognition) {
        console.warn("[Drishti Voice] SpeechRecognition not supported in this browser.");
        return;
      }

      try {
        const r = new SpeechRecognition();
        r.continuous = true;
        r.interimResults = false;
        r.lang = navigator.language || "en-US";
        r.maxAlternatives = 1;

        r.onstart = () => {
          this.isListening = true;
          this.consecutiveFailures = 0;
          this._emitStatus({ active: this.active, isListening: true });
        };

        r.onresult = (event) => {
          if (!event.results || event.results.length === 0) return;
          const lastIdx = event.results.length - 1;
          const result = event.results[lastIdx];
          if (!result || !result[0]) return;

          const transcript = result[0].transcript.trim();
          NS.log?.(`[Drishti Voice] Heard (final: ${result.isFinal}): "${transcript}"`);
          this._handleTranscript(transcript);
        };

        r.onerror = (event) => {
          console.warn("[Drishti Voice] Error:", event.error);

          // Fatal errors: mic not allowed, no microphone hardware, service blocked
          if (
            event.error === "not-allowed" ||
            event.error === "service-not-allowed" ||
            event.error === "audio-capture"
          ) {
            this.hasFatalError = true;
            this.stop();
            this.toast("🎙️ Mic permission needed. Click the lock/camera icon in your address bar to allow.");
            return;
          }

          // Network error in Chromium is simply a routine cloud streaming timeout (occurs every ~20-30s).
          // Do NOT treat as fatal: let onend silently refresh the stream so the button stays ON.
          if (event.error === "network") {
            NS.log?.("[Drishti Voice] Routine cloud socket refresh (20-30s timeout). Reconnecting...");
            return;
          }

          // Non-fatal errors like 'no-speech' are natural when the user pauses speaking
          if (event.error === "no-speech") {
            // Do not treat as fatal, let onend handle graceful restart
            return;
          }

          this.consecutiveFailures++;
          if (this.consecutiveFailures > 3) {
            this.hasFatalError = true;
            this.stop();
            this.toast("🎙️ Voice paused due to repeated recognition errors.");
          }
        };

        r.onend = () => {
          this.isListening = false;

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
              try {
                this.lastStartTime = Date.now();
                this.recognition.start();
              } catch (e) {
                // Ignore if already transitioning
              }
            }
          }, delay);
        };

        this.recognition = r;
      } catch (err) {
        console.error("[Drishti Voice] Initialization failed:", err);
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

      // Start Web Speech Recognition directly
      try {
        this.lastStartTime = Date.now();
        this.recognition.start();
        if (showToast) {
          this.toast("🎙️ Voice Active — say 'Scroll down', 'Search [topic]'...", 3000);
        }
        return true;
      } catch (err) {
        if (err.name !== "InvalidStateError") {
          console.warn("[Drishti Voice] start error:", err);
        }
        return true;
      }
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

      if (this.recognition) {
        try {
          this.recognition.stop();
        } catch (e) {
          // ignore
        }
      }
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
})();
