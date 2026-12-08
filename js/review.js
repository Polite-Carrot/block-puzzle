"use strict";
/* Two things, both configured in js/review-config.js:
 *
 * 1. window.Review: the stores' own rating pop-up (Apple's StoreKit sheet,
 *    Google Play's in-app review card) through @capacitor-community/in-app-
 *    review, and nothing else: no question of ours before it, no stars, never
 *    the store page. It is asked for once the player is back on a calm screen
 *    (menu, level list, calendar) after leaving a result screen, when:
 *      - the game just finished was at least the review.minGamesFinished-th
 *        (15), all modes together, including on the first launch;
 *      - no other card (the reminder offer, an interstitial ad) came up on
 *        the way from that result screen: then it waits for the next game;
 *      - at least review.minSecondsAfterAd (15) seconds have passed since
 *        the last interstitial finished, if any;
 *      - it has not asked in the last review.minDaysBetween days (30).
 *    Never mid-level, never over the result screen or any other dialog,
 *    never on the website. Neither store says whether the pop-up showed, so
 *    there is no "answered" state: only when it last asked.
 *
 * 2. window.Feedback: Settings → Send feedback. A message (required, up to
 *    feedback.maxLength), written to Firestore's
 *    `feedback` collection through the REST API with fetch(): one request,
 *    no SDK, no bundler, the same code on iOS, Android and the website. The
 *    document's createdAt is the server's clock, which firestore.rules
 *    checks. Device details come from @capacitor/device and @capacitor/app
 *    in the apps and from the browser on the website.
 *
 * Review state (launch count, when it last asked) is kept under
 * blockpuzzle.review.v1, apart from progress, so "Reset progress" leaves it. */

(function () {
  var CFG = window.REVIEW_CONFIG;
  if (!CFG) return;
  var KEY = "blockpuzzle.review.v1";
  var DAY = 24 * 60 * 60 * 1000;

  var hooks = {
    context: function () { return { solved: 0, levelReached: 0 }; },
    track: function () {},
  };

  /* ───────── platform ───────── */

  function platform() {
    try {
      var C = window.Capacitor;
      if (C && C.isNativePlatform && C.isNativePlatform()) {
        var p = C.getPlatform();
        if (p === "ios" || p === "android") return p;
      }
    } catch (e) {}
    return "web";
  }

  function plugin(name) {
    try {
      var C = window.Capacitor;
      if (platform() === "web" || !C) return null;
      if (C.registerPlugin) return C.registerPlugin(name);
      return C.Plugins ? C.Plugins[name] : null;
    } catch (e) { return null; }
  }

  function $(id) { return document.getElementById(id); }
  function words(s) { return String(s || "").replace(/\{game\}/g, CFG.gameName); }

  /* ═════════ 1. the store's review pop-up ═════════ */

  /* Stored: { launches, lastAt, requests }. Anything missing, mangled or
     impossible (a negative count, a time in the future) is read as "never",
     so broken storage can delay the pop-up but never block it for good. */
  function read(now) {
    var m = { launches: 0, lastAt: 0, requests: 0 };
    try {
      var raw = window.Store && window.Store.read(KEY);
      var v = raw ? JSON.parse(raw) : null;
      if (v && typeof v === "object") {
        if (isCount(v.launches)) m.launches = v.launches;
        if (isCount(v.requests)) m.requests = v.requests;
        if (isCount(v.lastAt) && v.lastAt <= now + DAY) m.lastAt = v.lastAt;
      }
    } catch (e) {}
    return m;
  }
  function isCount(n) { return typeof n === "number" && isFinite(n) && n >= 0; }
  function write() {
    try { window.Store.write(KEY, JSON.stringify(mem)); } catch (e) {}
  }

  var mem = read(Date.now());
  mem.launches += 1;   /* this file runs once per launch */
  write();

  var R = CFG.review;
  /* A finished game that may lead to the pop-up, until the player starts
     another level or another card comes up first. */
  var pending = !!R.debugForce;
  var lastSolved = 0;
  var held = false;    /* app.js is still deciding what follows a result screen */
  var calmTimer = null;
  var forcedOnce = false;
  var isCalm = function () { return false; };

  function lastAdAt() {
    try { return (window.Ads && window.Ads.lastAdAt && window.Ads.lastAdAt()) || 0; }
    catch (e) { return 0; }
  }

  /* The reason it would not ask right now, or "" when it would. Whether the
     screen is calm is app.js's call (isCalm), checked separately. */
  function blockedBy(now) {
    if (platform() === "web") return "web";
    if (!pending) return "no-finished-game";
    if (R.debugForce && !forcedOnce) return "";
    if (mem.launches < R.minLaunches) return "first-launch";
    var ad = lastAdAt();
    if (ad && now - ad < R.minSecondsAfterAd * 1000) return "ad";
    if (mem.lastAt && now - mem.lastAt < R.minDaysBetween * DAY) return "waiting";
    return "";
  }

  /* A game was just finished; solved counts it. */
  function noteGameFinished(solved) {
    lastSolved = solved || 0;
    pending = lastSolved >= R.minGamesFinished;
  }
  /* A level started, or a card other than ours came up: the moment has
     passed, wait for the next finished game. */
  function cancel() {
    pending = false;
    clearTimeout(calmTimer);
  }
  function hold(on) { held = !!on; if (held) clearTimeout(calmTimer); }

  /* app.js calls this whenever the player may have reached a calm screen. */
  function atCalm() {
    clearTimeout(calmTimer);
    if (!pending || held || platform() === "web") return;
    calmTimer = setTimeout(function () {
      if (held || !isCalm()) return;
      var now = Date.now();
      var why = blockedBy(now);
      if (why) {
        /* Inside the 30 days, every later game would be refused too. */
        if (why === "waiting" || why === "first-launch") pending = false;
        return;
      }
      request();
    }, R.calmDelayMs);
  }

  async function request() {
    var IR = plugin("InAppReview");
    if (!IR || !IR.requestReview) return false;
    pending = false;
    if (R.debugForce) forcedOnce = true;
    /* Recorded before the call: if it throws, asking again at the next calm
       moment would be worse than having asked once fewer. */
    mem.lastAt = Date.now();
    mem.requests += 1;
    write();
    /* iOS asks our own question first, as Football All-in-One does; Google
       Play forbids anything before its card, so Android goes straight to it. */
    if (platform() === "ios" && hasAsk()) {
      openAsk();
      return true;
    }
    return storeSheet(IR);
  }

  async function storeSheet(IR) {
    IR = IR || plugin("InAppReview");
    if (!IR || !IR.requestReview) return false;
    hooks.track("review_prompt", { action: "requested" });
    try { await IR.requestReview(); } catch (e) { return false; }
    return true;
  }

  /* ───────── iOS: "Enjoying the game?" ───────── */

  function hasAsk() { return typeof document !== "undefined" && !!$("review-ask"); }

  function openAsk() {
    var c = CFG.copy;
    $("review-ask-title").textContent = words(c.askTitle);
    $("review-ask-line").textContent = words(c.askLine).replace(/\{games\}/g, String(lastSolved));
    $("review-yes").textContent = words(c.askYes);
    $("review-no").textContent = words(c.askNo);
    $("review-ask").hidden = false;
    try { $("review-yes").focus({ preventScroll: true }); } catch (e) { $("review-yes").focus(); }
    hooks.track("review_ask", { games: lastSolved });
  }

  function closeAsk() { $("review-ask").hidden = true; }

  function bindAsk() {
    if (!hasAsk()) return;
    $("review-yes").addEventListener("click", function () {
      closeAsk();
      hooks.track("review_answer", { enjoying: true });
      storeSheet();
    });
    $("review-no").addEventListener("click", function () {
      closeAsk();
      hooks.track("review_answer", { enjoying: false });
      openForm(null, true);
    });
  }

  /* ═════════ 2. the feedback form ═════════ */

  var onClose = null;   /* where to go back to when the form closes */
  var sending = false;

  function fillCopy() {
    var c = CFG.copy;
    $("settings-feedback-label").textContent = words(c.settingsRow);
    $("settings-feedback").textContent = words(c.settingsButton);
    $("feedback-title").textContent = words(c.feedbackTitle);
    $("feedback-line").textContent = words(c.feedbackLine);
    $("feedback-message-label").textContent = words(c.messageLabel);
    $("feedback-message").placeholder = words(c.messagePlaceholder);
    $("feedback-message").maxLength = CFG.feedback.maxLength;
    $("feedback-submit").textContent = words(c.submit);
    $("feedback-cancel").textContent = words(c.cancel);
    $("feedback-thanks-title").textContent = words(c.thanksTitle);
    $("feedback-thanks-line").textContent = words(c.thanksLine);
    $("feedback-thanks-close").textContent = words(c.close);
    updateCount();
  }

  /* fromReview: opened by "Not really", so it says what Football's box says. */
  function openForm(back, fromReview) {
    onClose = back || null;
    var c = CFG.copy;
    $("feedback-title").textContent = words(fromReview ? c.notReallyTitle : c.feedbackTitle);
    $("feedback-line").textContent = words(fromReview ? c.notReallyLine : c.feedbackLine);
    setError("");
    $("feedback-form-body").hidden = false;
    $("feedback-thanks").hidden = true;
    $("feedback-modal").hidden = false;
    var panel = $("feedback-modal").querySelector(".modal");
    if (panel) panel.scrollTop = 0;
    var box = $("feedback-message");
    try { box.focus({ preventScroll: true }); } catch (e) { box.focus(); }
    hooks.track("feedback_open", { from: fromReview ? "review" : "settings" });
  }

  function closeForm() {
    if (sending) return;
    $("feedback-modal").hidden = true;
    var back = onClose;
    onClose = null;
    if (back) back();
  }

  function updateCount() {
    var n = $("feedback-message").value.length;
    $("feedback-count").textContent = n + " / " + CFG.feedback.maxLength;
    $("feedback-count").classList.toggle("is-near", n > CFG.feedback.maxLength * 0.9);
  }

  function setError(text) {
    var e = $("feedback-error");
    e.textContent = text;
    e.hidden = !text;
  }

  async function onSubmit(ev) {
    if (ev) ev.preventDefault();
    if (sending) return;
    var c = CFG.copy;
    var message = $("feedback-message").value.trim();
    if (!message) { setError(words(c.needMessage)); $("feedback-message").focus(); return; }
    if (message.length > CFG.feedback.maxLength) message = message.slice(0, CFG.feedback.maxLength);
    setError("");
    sending = true;
    var btn = $("feedback-submit");
    btn.disabled = true;
    $("feedback-cancel").disabled = true;
    btn.textContent = words(c.sending);
    try {
      await sendFeedback(message);
      hooks.track("feedback_sent", { length: message.length });
      $("feedback-message").value = "";
      updateCount();
      $("feedback-form-body").hidden = true;
      $("feedback-thanks").hidden = false;
      $("feedback-thanks-close").focus();
    } catch (e) {
      console.warn("Feedback: not sent:", e && e.message);
      hooks.track("feedback_failed", { reason: String((e && e.code) || "network").slice(0, 40) });
      setError(words(navigator.onLine === false ? c.offline : c.sendFailed));
    } finally {
      sending = false;
      btn.disabled = false;
      $("feedback-cancel").disabled = false;
      btn.textContent = words(c.submit);
    }
  }

  /* ───────── Firestore ───────── */

  function clip(s, n) { return String(s == null ? "" : s).slice(0, n); }

  function uaInfo() {
    var ua = navigator.userAgent || "";
    var os = "", model = "";
    var m;
    if ((m = ua.match(/(iPhone|iPad|iPod).*? OS (\d+[_\d]*)/))) { os = "iOS " + m[2].replace(/_/g, "."); model = m[1]; }
    else if ((m = ua.match(/Android (\d+(?:\.\d+)*)/))) { os = "Android " + m[1]; var d = ua.match(/Android [^;]*; ([^;)]+?)(?: Build|\))/); model = d ? d[1] : "Android"; }
    else if ((m = ua.match(/Mac OS X (\d+[_\d]*)/))) { os = "macOS " + m[1].replace(/_/g, "."); model = "Mac"; }
    else if ((m = ua.match(/Windows NT (\d+\.\d+)/))) { os = "Windows NT " + m[1]; model = "PC"; }
    else if (/CrOS/.test(ua)) { os = "ChromeOS"; model = "Chromebook"; }
    else if (/Linux/.test(ua)) { os = "Linux"; model = "PC"; }
    var b = ua.match(/(Edg|OPR|Firefox|CriOS|FxiOS|Chrome|Version)\/(\d+)/);
    var browser = b ? ({ Edg: "Edge", OPR: "Opera", CriOS: "Chrome", FxiOS: "Firefox", Version: "Safari" }[b[1]] || b[1]) + " " + b[2] : "browser";
    return { osVersion: os, deviceModel: (model ? model + " · " : "") + browser };
  }

  async function deviceInfo() {
    var out = {
      platform: platform(),
      appVersion: "web",
      locale: (navigator.languages && navigator.languages[0]) || navigator.language || "",
    };
    var ua = uaInfo();
    out.osVersion = ua.osVersion;
    out.deviceModel = ua.deviceModel;
    if (out.platform !== "web") {
      var Device = plugin("Device"), App = plugin("App");
      try {
        var d = await Device.getInfo();
        if (d.osVersion) out.osVersion = (d.operatingSystem === "ios" ? "iOS " : d.operatingSystem === "android" ? "Android " : "") + d.osVersion;
        if (d.model) out.deviceModel = (d.manufacturer && out.platform === "android" ? d.manufacturer + " " : "") + d.model;
      } catch (e) {}
      try { var t = await Device.getLanguageTag(); if (t && t.value) out.locale = t.value; } catch (e) {}
      try {
        var a = await App.getInfo();
        if (a && a.version) out.appVersion = a.version + (a.build ? " (" + a.build + ")" : "");
      } catch (e) { out.appVersion = "unknown"; }
    }
    return {
      platform: clip(out.platform, 16),
      appVersion: clip(out.appVersion, 32),
      osVersion: clip(out.osVersion, 64),
      deviceModel: clip(out.deviceModel, 128),
      locale: clip(out.locale, 35),
    };
  }

  function autoId() {
    var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    var out = "";
    var bytes = new Uint8Array(20);
    (window.crypto || window.msCrypto).getRandomValues(bytes);
    for (var i = 0; i < 20; i++) out += chars[bytes[i] % chars.length];
    return out;
  }

  function apiKey() {
    var k = CFG.firebase.apiKeys || {};
    return k[platform()] || k.web || "";
  }

  /* The Firestore document, as the REST API wants it, plus the request. */
  function buildRequest(message, info, ctx) {
    var fb = CFG.firebase;
    var root = "projects/" + fb.projectId + "/databases/(default)/documents";
    var s = function (v) { return { stringValue: String(v) }; };
    var level = Math.max(0, Math.min(100000, Math.floor((ctx && ctx.levelReached) || 0)));
    return {
      url: (fb.baseUrl || "https://firestore.googleapis.com") + "/v1/" + root + ":commit?key=" + encodeURIComponent(apiKey()),
      body: {
        writes: [{
          update: {
            name: root + "/" + fb.collection + "/" + autoId(),
            fields: {
              message: s(message),
              gameId: s(CFG.gameId),
              appVersion: s(info.appVersion),
              platform: s(info.platform),
              osVersion: s(info.osVersion),
              deviceModel: s(info.deviceModel),
              locale: s(info.locale),
              levelReached: { integerValue: String(level) },
            },
          },
          /* A create, never an overwrite, so the rules' create clause is the
             one that applies. */
          currentDocument: { exists: false },
          updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }],
        }],
      },
    };
  }

  async function sendFeedback(message) {
    var info = await deviceInfo();
    var req = buildRequest(message, info, hooks.context());
    var ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, CFG.firebase.timeoutMs) : null;
    try {
      var res = await fetch(req.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req.body),
        signal: ctl ? ctl.signal : undefined,
      });
      if (!res.ok) {
        var detail = "";
        try { var j = await res.json(); detail = j && j.error && (j.error.status || j.error.message); } catch (e) {}
        var err = new Error("Firestore " + res.status + " " + (detail || ""));
        err.code = "http_" + res.status;
        throw err;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* ───────── wiring ───────── */

  function init(options) {
    options = options || {};
    if (options.context) hooks.context = options.context;
    if (options.track) hooks.track = options.track;
    fillCopy();
    $("feedback-form").addEventListener("submit", onSubmit);
    $("feedback-cancel").addEventListener("click", function () {
      hooks.track("feedback_cancelled", {});
      closeForm();
    });
    $("feedback-thanks-close").addEventListener("click", closeForm);
    $("feedback-message").addEventListener("input", function () { updateCount(); if (this.value.trim()) setError(""); });
  }

  window.Review = {
    /* opts: { isCalm: fn -> bool, track: fn(name, params) } */
    init: function (opts) {
      opts = opts || {};
      if (opts.isCalm) isCalm = opts.isCalm;
      if (opts.track) hooks.track = opts.track;
      bindAsk();
      /* debugForce asks at the first calm moment, and the first one is the
         menu at launch, reached without any screen change: look for it
         once a second until the splash and first-run dialogs are gone. */
      if (R.debugForce && platform() !== "web") {
        var tries = 0;
        var poll = setInterval(function () {
          if (forcedOnce || ++tries > 120) { clearInterval(poll); return; }
          if (!held && isCalm()) { clearInterval(poll); atCalm(); }
        }, 1000);
      }
    },
    noteGameFinished: noteGameFinished,
    noteLevelStart: cancel,
    noteOtherCard: cancel,
    hold: hold,
    atCalm: atCalm,
    isAskOpen: function () { return hasAsk() && !$("review-ask").hidden; },
    /* Escape on the question: counts as asked, like Football's. */
    dismissAsk: function () { closeAsk(); hooks.track("review_answer", { enjoying: null }); },
    /* Debug, from Safari Web Inspector or chrome://inspect on a debug build:
         Review.state()       why it would or would not ask now
         Review.debugShow()   ask now, whatever the rules say
         Review.debugReset()  forget when it last asked */
    state: function () {
      return { stored: JSON.parse(JSON.stringify(mem)), pending: pending, held: held,
        calm: isCalm(), now: blockedBy(Date.now()) || "would ask", platform: platform() };
    },
    debugShow: function () { pending = true; return request(); },
    debugReset: function () { mem.lastAt = 0; mem.requests = 0; write(); return mem; },
    _blockedBy: blockedBy,
  };

  window.Feedback = {
    init: init,
    open: openForm,
    isOpen: function () { return !$("feedback-modal").hidden; },
    /* Escape: Cancel on the form, Close on the thank-you. */
    dismiss: closeForm,
    _buildRequest: buildRequest,
  };
})();
