// One interface over two speech engines: the Android app's native recogniser
// (reached through window.HisaabAndroid) and the browser's own.
const native = window.HisaabAndroid;
const Browser = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = !!(native || Browser);

const MESSAGES = {
  denied: 'Microphone access is off. Allow it in your settings, or type below.',
  network: 'Voice needs an internet connection. You can type below.',
  silent: 'Did not catch that. Tap the mic to try again.',
  stuck: 'No answer from the voice service. Try again, or type below.',
  unavailable: 'Voice is not available on this device. You can type below.',
};
const BROWSER_ERRORS = { 'not-allowed': 'denied', 'service-not-allowed': 'denied', 'audio-capture': 'denied', network: 'network', 'no-speech': 'silent' };

// Speech engines stop at the first short pause. So one engine run is only a piece of what
// is being said: pieces are joined, and the engine is restarted until the person is done.
const NO_WORDS = 12_000, FINISHED = 3000, UNFINISHED = 6000, LONGEST = 60_000, RESTART = 150;

function nativeEngine() {
  return {
    start({ words, ended, failed }) {
      window.hisaabSpeech = (type, value) => {
        if (type === 'partial') words(value);
        else if (type === 'final') ended(value);
        else failed(value);
      };
      native.startSpeech();
    },
    stop() { window.hisaabSpeech = () => {}; native.stopSpeech(); },
  };
}
function browserEngine() {
  let r;
  return {
    start({ words, ended, failed }) {
      r = new Browser();
      r.lang = 'en-IN';
      r.interimResults = true;
      // Chrome on Android repeats earlier words in this mode, so it relies on restarts instead.
      r.continuous = !/Android/.test(navigator.userAgent);
      let text = '', code = null;
      r.onresult = (e) => { text = [...e.results].map((x) => x[0].transcript.trim()).join(' ').trim(); words(text); };
      r.onerror = (e) => { code = BROWSER_ERRORS[e.error] || 'silent'; };
      r.onend = () => (code && !text ? failed(code) : ended(text));
      r.start();
    },
    stop() { r?.abort(); },
  };
}

// on: { words(text), final(text), error(message), finished(text) }.
// finished says whether the text sounds like a whole sentence; if not, we wait longer.
// Returns { done, cancel }: use what was heard so far, or throw it away.
export function listen(on) {
  const engine = native ? nativeEngine() : Browser ? browserEngine() : null;
  let live = true, before = '', now = '', answered = false, run = 0, quiet, restart;
  const heard = () => `${before} ${now}`.trim();
  const close = () => {
    live = false;
    [quiet, restart, limit].forEach(clearTimeout);
    engine?.stop();
  };
  const fail = (code) => { if (live) { close(); on.error(MESSAGES[code] || MESSAGES.silent); } };
  const done = () => { if (live) { const text = heard(); close(); text ? on.final(text) : on.error(MESSAGES.silent); } };
  const wait = () => {
    clearTimeout(quiet);
    quiet = heard()
      ? setTimeout(done, on.finished(heard()) ? FINISHED : UNFINISHED)
      : setTimeout(() => fail(answered ? 'silent' : 'stuck'), NO_WORDS);
  };
  const limit = setTimeout(done, LONGEST);

  const begin = () => {
    const mine = ++run;
    const current = (fn) => (value) => { if (live && mine === run) { answered = true; fn(value); } };
    const update = (text) => {
      const old = heard();
      now = text || now;
      if (heard() !== old) { on.words(heard()); wait(); }
    };
    const next = () => {
      run++;
      before = heard();
      now = '';
      restart = setTimeout(begin, RESTART);
    };
    try {
      engine.start({
        words: current(update),
        ended: current((text) => { update(text); next(); }),
        // With words already heard, a late error must not lose them: the quiet timer will use them.
        failed: current((code) => { if (code === 'silent') next(); else if (!heard()) fail(code); }),
      });
    } catch { if (!heard()) fail('unavailable'); }
  };
  if (!engine) { queueMicrotask(() => fail('unavailable')); return { done, cancel: close }; }
  wait();
  begin();
  return { done, cancel: () => { if (live) close(); } };
}
