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

// on: { partial(text), final(text), error(message) }. Returns a function that cancels.
export function listen(on) {
  let live = true, timer, cancel = () => {};
  const finish = () => { live = false; clearTimeout(timer); };
  const end = (fn, value) => { if (live) { finish(); fn(value); } };
  const error = (code) => end(on.error, MESSAGES[code] || MESSAGES.silent);
  // Some engines never answer at all. Do not leave the person waiting.
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (live) { error('stuck'); cancel(); } }, 12_000);
  };
  const partial = (text) => { if (live) { wait(); on.partial(text); } };
  const stop = () => { finish(); cancel(); };

  if (native) {
    window.hisaabSpeech = (type, value) => {
      if (!live) return;
      if (type === 'partial') partial(value);
      else if (type === 'final') value ? end(on.final, value) : error('silent');
      else error(value);
    };
    cancel = () => native.stopSpeech();
    wait();
    native.startSpeech();
    return stop;
  }
  if (!Browser) { error('unavailable'); return stop; }

  const r = new Browser();
  r.lang = 'en-IN';
  r.interimResults = true;
  let heard = '', quiet;
  r.onresult = (e) => {
    heard = [...e.results].map((x) => x[0].transcript).join(' ').trim();
    partial(heard);
    // Safari may keep listening after the person stops talking.
    clearTimeout(quiet);
    if (heard) quiet = setTimeout(() => { if (live) { end(on.final, heard); r.abort(); } }, 3000);
  };
  r.onerror = (e) => { if (e.error !== 'aborted') error(BROWSER_ERRORS[e.error] || 'silent'); };
  r.onend = () => (heard ? end(on.final, heard) : error('silent'));
  cancel = () => r.abort();
  wait();
  try { r.start(); } catch { error('unavailable'); }
  return stop;
}
