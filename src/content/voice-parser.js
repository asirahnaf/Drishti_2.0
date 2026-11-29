// Drishti 2.0 — Voice command parser (src/content/voice-parser.js)
//
// Pure function: transcript text in → command object out. No DOM, no Web Speech,
// no chrome.* — so it runs unchanged in the content script AND in Node for tests
// (tests/voice-parser.test.js, run with `node --test`).
//
// Matching rules (why it is ordered this way):
//   1. Commands that take free text ("search …", "google …", "go to …") are matched
//      FIRST and anchored to the START of the sentence. Once a sentence starts with
//      "search", nothing inside the query can trigger another command.
//   2. Fixed commands use whole phrases or word boundaries, never bare substring
//      checks. Short ambiguous words ("top", "back", "like", "help", "share") must be
//      the whole utterance; distinctive multi-word phrases ("scroll down",
//      "read aloud") may appear inside a longer sentence.
//   3. Polite filler ("please", "can you", "hey drishti") is stripped first so the
//      anchored rules stay tolerant of natural speech.
//
// Returned shape: { action, ...fields, toast? }.
//   action "help" / "unrecognized" are informational: show the toast, dispatch nothing.

(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  const KNOWN_SITES = {
    youtube: "https://www.youtube.com",
    google: "https://www.google.com",
    wikipedia: "https://www.wikipedia.org",
    reddit: "https://www.reddit.com",
    facebook: "https://www.facebook.com",
    twitter: "https://www.x.com",
    x: "https://www.x.com",
    github: "https://www.github.com",
    netflix: "https://www.netflix.com",
    amazon: "https://www.amazon.com",
    news: "https://news.google.com",
    gmail: "https://mail.google.com",
    email: "https://mail.google.com",
    chatgpt: "https://chat.openai.com",
    bbc: "https://www.bbc.com",
    cnn: "https://www.cnn.com",
    linkedin: "https://www.linkedin.com",
  };

  const UNITS = {
    one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  };
  const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50 };
  // Common mis-transcriptions of spoken digits. Only trusted after a click verb
  // ("click for" → 4), never alone — a bare "for" must not click link 4.
  const MISHEARD = { won: 1, to: 2, too: 2, for: 4, fore: 4, ate: 8 };

  const LINK_WORD = "(?:links?|lynx|lyncx|linx|lincs|lenks?|numbers|hints)";
  const CLICK_VERB = "(?:click|clique|klick|quick|pick|press|select|open|number|link|lynx|lyncx)";

  /** Lowercase, drop punctuation (keeping dots inside words like "bbc.co.uk"). */
  function normalize(rawText) {
    return String(rawText || "")
      .toLowerCase()
      .replace(/[,?!:;'"~`]/g, " ")
      .replace(/(?<![a-z0-9])\.|\.(?![a-z0-9])/g, " ") // sentence dots, not domain dots
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Strip polite lead-ins and tails so anchored rules still match natural speech. */
  function stripFiller(text) {
    let t = text;
    let prev;
    do {
      prev = t;
      t = t
        .replace(/^(?:hey |ok |okay )?drishti /, "")
        .replace(/^(?:please|can you|could you|would you|now|ok|okay) /, "")
        .replace(/ (?:please|now|for me)$/, "");
    } while (t !== prev);
    return t.trim();
  }

  /** "4" → 4, "four" → 4, "twenty one" → 21, "thirty" → 30. Returns null otherwise. */
  function parseNumber(s) {
    if (/^\d{1,2}$/.test(s)) return parseInt(s, 10);
    if (s in UNITS) return UNITS[s];
    if (s in TENS) return TENS[s];
    const m = s.match(/^(twenty|thirty|forty|fifty)[ -](\w+)$/);
    if (m && m[2] in UNITS && UNITS[m[2]] < 10) return TENS[m[1]] + UNITS[m[2]];
    return null;
  }

  /** Resolve a spoken navigation target to a URL, or null if it is not a site. */
  function resolveSite(target) {
    const t = target
      .replace(/^the /, "")
      .replace(/ dot /g, ".")
      .replace(/ (?:website|site|homepage|home page)$/, "")
      .trim();
    const compact = t.replace(/\s+/g, ""); // "you tube" → "youtube"
    if (Object.prototype.hasOwnProperty.call(KNOWN_SITES, compact)) {
      return { name: compact, url: KNOWN_SITES[compact] };
    }
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/.test(compact)) {
      return { name: compact, url: `https://${compact}` };
    }
    return null;
  }

  const has = (text, re) => re.test(text);

  /**
   * @param {string} rawText            final transcript from SpeechRecognition
   * @param {object} [opts]
   * @param {boolean} [opts.dictationMode]  a text field is being dictated into
   * @returns {object|null}  command, or null for empty input
   */
  function parseCommand(rawText, { dictationMode = false } = {}) {
    const clean = normalize(rawText);
    if (!clean) return null;

    // 0. Dictation: only exact control words are commands; everything else is text.
    if (dictationMode) {
      if (/^(?:confirm|send|confirm and send|submit|post)$/.test(clean)) return { action: "dictation-confirm" };
      if (/^(?:clear|clear text|clear input|delete all)$/.test(clean)) return { action: "dictation-clear" };
      if (/^(?:cancel|exit|close|stop dictating|done)$/.test(clean)) return { action: "dictation-exit" };
      return { action: "dictation-input", text: rawText };
    }

    const text = stripFiller(clean);
    if (!text) return null;

    // 1. Help — whole phrase only, so "search for helpful tips" is a search.
    if (/^(?:help|commands|voice commands|show commands|what can i say)$/.test(text)) {
      return {
        action: "help",
        toast: "🗣️ Say: 'Scroll down', 'Center', 'Head mode', 'Eye mode', 'Show links', 'Search [topic]'",
        toastMs: 5000,
      };
    }

    // 2. Free-text commands, anchored at the start. These win over everything below.
    const web = text.match(/^(?:google|web search|search the web for|search google for)\s+(.+)$/);
    if (web) return { action: "search", query: web[1].trim(), forceWeb: true };

    const search = text.match(/^(?:search for|search this for|search here for|search here|search this|search|find|look up)\s+(.+)$/);
    if (search) return { action: "search", query: search[1].trim(), forceWeb: false };

    // 3. Tracking: recenter + mode switch.
    if (/^(?:center|re center|reset center|center (?:pointer|gaze|head|cursor))$/.test(text) || has(text, /\brecenter\b/)) {
      return { action: "recenter", toast: "🎯 Re-centering pointer to current posture" };
    }
    if (has(text, /\bhead (?:mode|tracking|motion)\b/) || /^(?:switch to head|use head|use my head)$/.test(text)) {
      return { action: "set-tracking-mode", mode: "head", toast: "👤 Switched to Head Motion Mode" };
    }
    if (has(text, /\b(?:gaze|eye) (?:mode|tracking)\b|\beye gaze\b/) || /^(?:switch to (?:gaze|eyes?)|use (?:my )?eyes?)$/.test(text)) {
      return { action: "set-tracking-mode", mode: "gaze", toast: "👁️ Switched to Eye Gaze Mode" };
    }

    // 4. Scrolling.
    if (has(text, /\b(?:scroll|page|go) down\b/) || text === "down") return { action: "scroll-down", toast: "▼ Scrolling Down" };
    if (has(text, /\b(?:scroll|page|go) up\b/) || text === "up") return { action: "scroll-up", toast: "▲ Scrolling Up" };
    if (has(text, /\b(?:scroll|go|jump|back) to (?:the )?top\b/) || text === "top") return { action: "scroll-top", toast: "▲ Scrolled to Top" };
    if (has(text, /\b(?:scroll|go|jump) to (?:the )?bottom\b/) || text === "bottom") return { action: "scroll-bottom", toast: "▼ Scrolled to Bottom" };

    // 5. Quick Talk (AAC) — before navigation so "open talk" is not a website.
    if (has(text, /\b(?:open talk|quick talk|open aac|quick speech)\b/) || /^(?:talk|aac)$/.test(text)) {
      return { action: "open-aac", toast: "🗣️ Opening Quick Talk..." };
    }
    if (has(text, /\b(?:close (?:quick )?talk|close aac|close menu)\b/)) {
      return { action: "close-aac", toast: "🔙 Closing Quick Talk" };
    }

    // 6. Link hints — before navigation so "open links" shows hints.
    if (new RegExp(`^(?:(?:show|view|display|see|open)(?: me)?(?: the)? )?(?:link |lynx )?${LINK_WORD}$`).test(text)) {
      return { action: "show-links", toast: "🔗 Showing link numbers..." };
    }
    if (new RegExp(`^(?:hide|cancel|clear|close)(?: the)?(?: ${LINK_WORD})?$`).test(text)) {
      return { action: "hide-links", toast: "🔗 Hiding link hints" };
    }

    // 7. Click a numbered hint: "click 4", "four", "link twenty one".
    const click = text.match(new RegExp(`^(${CLICK_VERB} )?(?:on )?(?:link |number )?(.+)$`));
    if (click) {
      const hasVerb = !!click[1];
      let n = parseNumber(click[2]);
      if (n === null && hasVerb && click[2] in MISHEARD) n = MISHEARD[click[2]];
      if (n !== null && n > 0) return { action: "click-link", number: n };
    }

    // 8. Navigation, anchored. Unknown non-domain targets fall back to a web search
    //    instead of opening a broken https://<word> URL.
    const nav = text.match(/^(?:go to|open|visit|launch|navigate to)\s+(.+)$/);
    if (nav) {
      const site = resolveSite(nav[1]);
      if (site) return { action: "navigate", url: site.url, toast: `🌐 Opening ${site.name}...`, toastMs: 2500 };
      return { action: "search", query: nav[1].trim(), forceWeb: true };
    }
    const bareSite = resolveSite(text);
    if (bareSite && Object.prototype.hasOwnProperty.call(KNOWN_SITES, bareSite.name)) {
      return { action: "navigate", url: bareSite.url, toast: `🌐 Opening ${bareSite.name}...`, toastMs: 2500 };
    }

    // 9. History & page.
    if (/^(?:back|go back|previous page|back page)$/.test(text) || has(text, /\bgo back\b/)) return { action: "history-back", toast: "◀ Going Back" };
    if (/^(?:forward|go forward|next page)$/.test(text) || has(text, /\bgo forward\b/)) return { action: "history-forward", toast: "▶ Going Forward" };
    if (has(text, /\b(?:reload|refresh)\b/)) return { action: "reload", toast: "⟳ Reloading Page" };

    // 10. Read-aloud.
    if (has(text, /\b(?:read aloud|read article|read (?:the |this )?page|read this|start reading)\b/)) {
      return { action: "read-aloud", toast: "🔊 Starting Read-Aloud" };
    }
    if (has(text, /\b(?:stop reading|stop audio|stop talking|stop speaking)\b/) || /^(?:stop|quiet|silence|be quiet)$/.test(text)) {
      return { action: "stop-audio", toast: "🔇 Stopped Reading" };
    }

    // 11. Capture / share / like.
    if (has(text, /\bscreen ?shot\b/) || /^(?:capture|capture (?:the )?(?:screen|page)|take (?:a )?capture)$/.test(text)) {
      return { action: "screenshot", toast: "📸 Taking Screenshot..." };
    }
    if (/^(?:share|share this|share (?:this |the )?(?:page|link))$/.test(text) || has(text, /\bcopy (?:the |this )?link\b/)) {
      return { action: "share", toast: "↗ Sharing Link" };
    }
    if (/^(?:like|like this|like (?:this |the )?(?:video|post))$/.test(text) || has(text, /\bthumbs up\b/)) {
      return { action: "like", toast: "👍 Liking item" };
    }

    // Fallback: show what was heard so the user knows the mic captured it.
    return { action: "unrecognized", toast: `🎙️ Heard: "${rawText}"`, toastMs: 2200 };
  }

  NS.parseVoiceCommand = parseCommand;
  NS.VOICE_KNOWN_SITES = KNOWN_SITES;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { parseCommand, normalize, stripFiller, parseNumber, resolveSite, KNOWN_SITES };
  }
})();
