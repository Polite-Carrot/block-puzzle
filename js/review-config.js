"use strict";
/* ═══════════════════════════════════════════════════════════════════════
 * Store review pop-up and the Settings feedback form: every setting in one
 * place (the review numbers are all in the `review` block below). js/review.js reads this; nothing else needs touching to change a
 * rule, a word or an ID.
 *
 * Nothing secret is in this file. The Firebase values are the standard
 * public client config (the same ones inside GoogleService-Info.plist and
 * google-services.json, which ship inside every copy of the app). What
 * protects the data is firestore.rules, not these keys.
 * ═══════════════════════════════════════════════════════════════════════ */

window.REVIEW_CONFIG = {
  /* ── The game ─────────────────────────────────────────────────────── */
  gameName: "Color Block Fall",
  /* Written into every feedback document, so one Firebase project can take
     feedback from several games and still tell them apart. */
  gameId: "color-block-fall",

  /* ── Store review pop-up ──────────────────────────────────────────── */
  /* The stores' own pop-up and nothing else (@capacitor-community/in-app-
     review): Apple's StoreKit sheet, Google Play's in-app review card. No
     question of ours comes before it, and it never opens the store page:
     Apple guideline 5.6.1 and Google's In-App Review rules forbid both.
     App only; the website never asks. */
  review: {
    /* Games finished, all modes together (Campaign, Daily, Random). The
       first launch counts too. */
    minGamesFinished: 15,
    minLaunches: 1,
    /* At most once in this many days. Apple adds its own limit (3 times in
       365 days) and Google an unpublished quota; neither says whether the
       pop-up showed, so all the game remembers is when it last asked. */
    minDaysBetween: 30,
    /* Never within this many seconds of an interstitial ad finishing. */
   minSecondsAfterAd: 15,
    /* Once the player is back on a calm screen, wait this long and check it
       is still calm before asking. */
    calmDelayMs: 800,
    /* Testing only: ask at the first calm moment of every launch, ignoring
       the numbers above, so a build run from Xcode or Android Studio shows
       the sheet. Never ship with this true. */
    debugForce: false,
  },

  /* ── Firebase (Firestore REST API), for the feedback form ─────────── */
  firebase: {
    projectId: "color-block-fall-1c5e2",
    collection: "feedback",
    /* Public client API keys, one per platform, copied from
       GoogleService-Info.plist (iOS) and google-services.json (Android).
       The website uses the iOS key; add a Web app in the Firebase console
       and put its apiKey here if you would rather the website had its own. */
    apiKeys: {
      ios: "AIzaSyAd_0hqYqmz8XkmeN-BNrANhOaN4YIZYRw",
      android: "AIzaSyDMEBoQTVX86BLHF9koHBCnw1hJH_NMe44",
      web: "AIzaSyAd_0hqYqmz8XkmeN-BNrANhOaN4YIZYRw",
    },
    /* Give up on a slow network after this long and show the error. */
    timeoutMs: 15000,
  },

  /* ── Feedback form (Settings → Send feedback) ─────────────────────── */
  feedback: {
    maxLength: 1000,   /* firestore.rules enforces the same limit */
  },

  /* ── Words ────────────────────────────────────────────────────────── */
  /* {game} is replaced with gameName above. */
  copy: {
    /* iOS only: the question before Apple's review sheet. {games} is the
       number of games finished. */
    askTitle: "Enjoying the game?",
    askLine: "{games} games finished. How is it going?",
    askYes: "Yes",
    askNo: "Not really",
    /* The feedback form when "Not really" opens it. */
    notReallyTitle: "What could we do better?",
    notReallyLine: "This goes straight to us, not to the app store.",

    settingsRow: "Send feedback",
    settingsButton: "Write…",

    feedbackTitle: "Send us feedback",
    feedbackLine: "Ideas, bugs, a level that is too hard? We read every message.",
    messageLabel: "Your feedback",
    messagePlaceholder: "Tell us what you think…",
    submit: "Send",
    sending: "Sending…",
    cancel: "Cancel",

    needMessage: "Please write a few words first.",
    sendFailed: "That did not send. Check your connection and try again; your message is still here.",
    offline: "You seem to be offline. Your message is still here; try again when you are connected.",

    thanksTitle: "Thanks!",
    thanksLine: "Your feedback has been sent. It really helps.",
    close: "Close",
  },
};
