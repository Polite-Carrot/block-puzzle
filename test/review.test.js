const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

/* js/review.js: when the store's review pop-up is requested (all the
   scheduling rules), and the
   Firestore request the feedback form sends. The form's dialog needs a page
   (tested in a browser); these do not. */
const DAY = 86400000;

function load({ stored, rawStored, platform = 'ios', native = true, now = Date.now(), lastAdAt = 0, config, plugin, calm = true, page = false } = {}) {
  const storage = new Map();
  if (rawStored !== undefined) storage.set('blockpuzzle.review.v1', rawStored);
  else if (stored) storage.set('blockpuzzle.review.v1', JSON.stringify(stored));
  let clock = now;
  const calls = [], events = [], timers = [];
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } }
  let adAt = lastAdAt;
  const context = vm.createContext({
    console: { warn() {} }, Date: FakeDate, JSON, Math, Promise, String, Number, RegExp, isFinite,
    /* Timers run when the test says so, not on the wall clock. */
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: id => { if (id) timers[id - 1] = null; },
    setInterval: () => 0, clearInterval: () => {},
    Store: { read: k => (storage.has(k) ? storage.get(k) : null), write: (k, v) => { storage.set(k, v); return true; } },
    Capacitor: {
      isNativePlatform: () => native, getPlatform: () => platform,
      registerPlugin: name => ({ requestReview: async () => { calls.push(name); if (plugin && plugin.fail) throw new Error('x'); } }),
    },
    Ads: { lastAdAt: () => adAt },
    crypto: { getRandomValues: a => { for (let i = 0; i < a.length; i++) a[i] = (i * 37) % 256; return a; } },
  });
  context.window = context;
  /* Just enough page for the iOS question and the feedback form. */
  const els = {};
  if (page) {
    const el = id => els[id] || (els[id] = {
      id, hidden: true, textContent: '', value: '', placeholder: '', maxLength: 0, disabled: false, listeners: {},
      classList: { toggle() {} }, focus() {}, querySelector: () => null,
      addEventListener(type, fn) { this.listeners[type] = fn; },
      click() { this.listeners.click && this.listeners.click(); },
    });
    context.document = { getElementById: el };
  }
  vm.runInContext(fs.readFileSync('js/review-config.js', 'utf8'), context);
  if (config) config(context.REVIEW_CONFIG);
  vm.runInContext(fs.readFileSync('js/review.js', 'utf8'), context);
  const state = { calm };
  context.Review.init({ isCalm: () => state.calm, track: (n, p) => events.push([n, p]) });
  const R = context.Review;
  return {
    R, F: context.Feedback, calls, events, state, els,
    tick: ms => { clock += ms; },
    setAd: t => { adAt = t; },
    now: () => clock,
    saved: () => JSON.parse(storage.get('blockpuzzle.review.v1') || 'null'),
    /* Run whatever timers are due; then let the async request settle. */
    settle: async () => { const due = timers.splice(0); due.forEach(f => f && f()); await new Promise(r => setImmediate(r)); },
    /* Finish a game, leave the result screen for a calm one. */
    finishAndLeave: async (solved) => { R.noteGameFinished(solved); R.atCalm(); const due = timers.splice(0); due.forEach(f => f && f()); await new Promise(r => setImmediate(r)); },
  };
}
const SECOND_LAUNCH = { launches: 1 };

test('asks after the 15th game, not the 14th, even on the first launch', async () => {
  const f = load();
  assert.equal(f.saved().launches, 1);
  await f.finishAndLeave(14);
  assert.equal(f.calls.length, 0);
  await f.finishAndLeave(15);
  assert.deepEqual(f.calls, ['InAppReview']);
  assert.equal(JSON.stringify(f.events), '[["review_prompt",{"action":"requested"}]]');
  assert.equal(f.saved().requests, 1);
});

test('at most once every 30 days', async () => {
  const f = load({ stored: SECOND_LAUNCH });
  await f.finishAndLeave(25);
  await f.finishAndLeave(26);
  f.tick(29 * DAY); await f.finishAndLeave(50);
  assert.equal(f.calls.length, 1, 'not inside 30 days');
  f.tick(DAY + 1000); await f.finishAndLeave(51);
  assert.equal(f.calls.length, 2, 'again after 30 days');
});

test('eligible exactly 15 seconds after an interstitial', async () => {
  const f = load({ stored: SECOND_LAUNCH });
  f.setAd(f.now() - 14999);
  await f.finishAndLeave(30);
  assert.equal(f.calls.length, 0);
  f.tick(1);
  await f.finishAndLeave(31);
  assert.equal(f.calls.length, 1);
});

test('only on a calm screen, and never while app.js holds it', async () => {
  const f = load({ stored: SECOND_LAUNCH, calm: false });
  await f.finishAndLeave(30);
  assert.equal(f.calls.length, 0, 'not on the board or under a dialog');
  f.state.calm = true;
  f.R.hold(true); f.R.atCalm(); await f.settle();
  assert.equal(f.calls.length, 0, 'held while the ad and reminder are decided');
  f.R.hold(false); f.R.atCalm(); await f.settle();
  assert.equal(f.calls.length, 1, 'still pending once released');
});

test('another card, or starting a level, waits for the next finished game', async () => {
  const f = load({ stored: SECOND_LAUNCH });
  f.R.noteGameFinished(30); f.R.noteOtherCard(); f.R.atCalm(); await f.settle();
  assert.equal(f.calls.length, 0, 'reminder offer came first');
  f.R.noteGameFinished(31); f.R.noteLevelStart(); f.R.atCalm(); await f.settle();
  assert.equal(f.calls.length, 0, 'went straight into the next level');
  await f.finishAndLeave(32);
  assert.equal(f.calls.length, 1, 'next game, straight to a calm screen');
});

test('broken or missing storage never blocks it for good', async () => {
  for (const raw of ['not json', '[]', 'null', '{"launches":"two","lastAt":"yesterday"}', '{"launches":-5,"lastAt":-1}', '{"launches":3,"lastAt":1e20}']) {
    const f = load({ rawStored: raw });
    const s = f.saved();
    assert.equal(s.lastAt, 0, raw);
    assert.ok(s.launches >= 1, raw);
    await f.finishAndLeave(25);
    const g = load({ rawStored: JSON.stringify(f.saved()) });
    await g.finishAndLeave(25);
    assert.equal(f.calls.length + g.calls.length, 1, raw + ': asks on the next launch at the latest');
  }
  const throwing = load({ stored: SECOND_LAUNCH });
  throwing.R.debugReset();
});

test('a request that throws still counts', async () => {
  const f = load({ stored: SECOND_LAUNCH, plugin: { fail: true } });
  await f.finishAndLeave(25);
  await f.finishAndLeave(26);
  assert.equal(f.calls.length, 1);
});

test('never on the website', async () => {
  const f = load({ native: false, platform: 'web', stored: { launches: 9 } });
  await f.finishAndLeave(500);
  assert.equal(f.calls.length, 0);
});

test('every number is read from the one config block', async () => {
  const f = load({ stored: { launches: 3 }, config: c => { c.review.minGamesFinished = 5; c.review.minLaunches = 4; } });
  await f.finishAndLeave(5);
  assert.equal(f.calls.length, 1);
  const g = load({ stored: { launches: 2 }, config: c => { c.review.minLaunches = 4; } });
  await g.finishAndLeave(99);
  assert.equal(g.calls.length, 0);
});

test('debugForce asks at the first calm moment, once, whatever the rules say', async () => {
  const f = load({ stored: { lastAt: Date.now() - 1000, launches: 0 }, config: c => { c.review.debugForce = true; } });
  f.R.atCalm(); await f.settle();
  assert.equal(f.calls.length, 1, 'first launch, asked a second ago, no games: still asks');
  f.R.atCalm(); await f.settle();
  assert.equal(f.calls.length, 1, 'once');
});

test('iOS asks "Enjoying the game?" first; Yes opens Apple\'s sheet', async () => {
  const f = load({ stored: SECOND_LAUNCH, page: true });
  await f.finishAndLeave(25);
  assert.equal(f.els['review-ask'].hidden, false, 'question shown');
  assert.equal(f.els['review-ask-title'].textContent, 'Enjoying the game?');
  assert.equal(f.els['review-ask-line'].textContent, '25 games finished. How is it going?');
  assert.equal(f.calls.length, 0, 'no store sheet before an answer');
  assert.equal(f.saved().requests, 1, 'the 30-day clock starts when it asks');
  f.els['review-yes'].click(); await new Promise(r => setImmediate(r));
  assert.equal(f.els['review-ask'].hidden, true);
  assert.deepEqual(f.calls, ['InAppReview']);
  assert.deepEqual(f.events.map(e => e[0]), ['review_ask', 'review_answer', 'review_prompt']);
});

test('iOS "Not really" opens the private feedback form, never the store', async () => {
  const f = load({ stored: SECOND_LAUNCH, page: true });
  await f.finishAndLeave(30);
  f.els['review-no'].click(); await new Promise(r => setImmediate(r));
  assert.equal(f.calls.length, 0);
  assert.equal(f.els['feedback-modal'].hidden, false);
  assert.equal(f.els['feedback-title'].textContent, 'What could we do better?');
  assert.equal(f.els['feedback-line'].textContent, 'This goes straight to us, not to the app store.');
  f.els['review-ask'].hidden = true;
  await f.finishAndLeave(31);
  assert.equal(f.els['review-ask'].hidden, true, 'not asked again inside 30 days');
});

test('Android goes straight to Google\'s card, with the same timing', async () => {
  const f = load({ stored: SECOND_LAUNCH, platform: 'android', page: true });
  await f.finishAndLeave(14);
  assert.equal(f.calls.length, 0);
  await f.finishAndLeave(15);
  assert.equal(f.els['review-ask'].hidden, true, 'no question of ours on Android');
  assert.deepEqual(f.calls, ['InAppReview']);
});

test('the feedback request creates one document with a server timestamp', () => {
  const r = load({ platform: 'android' }).F._buildRequest('Too hard after level 40',
    { platform: 'android', appVersion: '1.1.1 (18)', osVersion: 'Android 14', deviceModel: 'Google Pixel 8', locale: 'en-GB' },
    { levelReached: 41 });
  assert.match(r.url, /^https:\/\/firestore\.googleapis\.com\/v1\/projects\/color-block-fall-1c5e2\/databases\/\(default\)\/documents:commit\?key=AIzaSyDMEB/);
  const w = r.body.writes[0];
  assert.match(w.update.name, /^projects\/color-block-fall-1c5e2\/databases\/\(default\)\/documents\/feedback\/[A-Za-z0-9]{20}$/);
  assert.equal(JSON.stringify(w.currentDocument), '{"exists":false}');
  assert.equal(JSON.stringify(w.updateTransforms), '[{"fieldPath":"createdAt","setToServerValue":"REQUEST_TIME"}]');
  const f = w.update.fields;
  assert.equal(f.message.stringValue, 'Too hard after level 40');
  assert.equal(f.gameId.stringValue, 'color-block-fall');
  assert.equal(f.levelReached.integerValue, '41');
  assert.equal(Object.keys(f).sort().join(), 'appVersion,deviceModel,gameId,levelReached,locale,message,osVersion,platform');
});
