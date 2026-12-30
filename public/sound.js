let ctx = null;
let muted = localStorage.getItem("mute") === "1";

export const isMuted = () => muted;
export function toggleMute() {
  muted = !muted;
  localStorage.setItem("mute", muted ? "1" : "0");
}

// 自動再生の制限のため、操作のたびに音を使える状態にする。
// iOS は指を離したときのイベントしかユーザー操作と認めない（pointerdown では有効にならない）。
let clock = { time: -1, at: 0 };
function unlock() {
  // アプリの切り替えや着信のあと、復帰できない・動いているふりで止まることがある。
  // 1秒以上時計が進んでいなければ作り直す
  if (ctx && ctx.currentTime !== clock.time) clock = { time: ctx.currentTime, at: performance.now() };
  else if (ctx && performance.now() - clock.at > 1000) {
    ctx.close().catch(() => {});
    ctx = null;
  }
  if (!ctx) {
    ctx = new AudioContext();
    clock = { time: ctx.currentTime, at: performance.now() };
  }
  if (ctx.state === "running") return;
  ctx.resume().catch(() => {});
  // 無音を1つ鳴らすと、古い iOS でも確実に有効になる
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, 1, 22050);
  src.connect(ctx.destination);
  src.start();
}
for (const type of ["touchend", "pointerup", "click", "keydown"]) addEventListener(type, unlock, { capture: true, passive: true });
document.addEventListener("visibilitychange", () => {
  // iOS では "interrupted" という独自の状態になる
  if (document.visibilityState === "visible" && ctx && ctx.state !== "running") ctx.resume().catch(() => {});
});

function tone(type, freq, start, length, volume) {
  if (muted || ctx?.state !== "running") return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const t = ctx.currentTime + start;
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length);
}

export const sit = () => { tone("sine", 70, 0, 0.35, 0.5); tone("sine", 70, 0.7, 0.35, 0.5); };
export const safe = () => { tone("triangle", 660, 0, 0.18, 0.3); tone("triangle", 990, 0.14, 0.5, 0.3); };
export const shock = () => {
  tone("sawtooth", 55, 0, 1.1, 0.35);
  tone("square", 113, 0, 1.1, 0.15);
  tone("sawtooth", 1870, 0, 0.5, 0.06);
  navigator.vibrate?.([300, 60, 300]);
};

export const tick = (progress) => tone("square", 420 + progress * 700, 0, 0.05, 0.12);
export const heart = () => { tone("sine", 62, 0, 0.16, 0.6); tone("sine", 52, 0.17, 0.2, 0.5); };
export const alarm = () => [0, 0.22, 0.44].forEach((t) => tone("square", 740, t, 0.14, 0.14));
export const jackpot = () => [523, 659, 784, 1047, 1319].forEach((f, i) => tone("triangle", f, i * 0.07, 0.4, 0.26));
export const win = () => {
  // 1つずつ落ちる文字のあとに、和音で鳴らす
  [[0, 392], [0.14, 392], [0.28, 392], [0.42, 523], [0.8, 466], [0.98, 523], [1.16, 659]].forEach(([t, f], i) => {
    const long = i === 6 ? 1.6 : 0.32;
    for (const [ratio, v] of [[1, 0.2], [1.26, 0.11], [1.5, 0.11], [2, 0.08]]) tone("sawtooth", f * ratio, 0.75 + t, long, v * 1.2);
  });
};
export const lose = () => [[0, 311], [0.45, 294], [0.9, 277], [1.35, 185]].forEach(([t, f], i) => {
  tone("sawtooth", f, 0.8 + t, i === 3 ? 1.8 : 0.5, 0.16);
  tone("triangle", f / 2, 0.8 + t, i === 3 ? 1.8 : 0.5, 0.3);
});

/** 文字が叩きつけられる音 */
export function boom(volume) {
  if (muted || ctx?.state !== "running") return;
  const osc = ctx.createOscillator(), gain = ctx.createGain(), t = ctx.currentTime;
  osc.frequency.setValueAtTime(170, t);
  osc.frequency.exponentialRampToValueAtTime(38, t + 0.3);
  gain.gain.setValueAtTime(0.7 * volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 0.4);
  navigator.vibrate?.(40);
}

/* ---------- 観客。すべてその場で合成する ---------- */

const ready = () => !muted && ctx?.state === "running";
const between = (a, b) => a + Math.random() * (b - a);

let applauseBuffer = null;
/** 短い破裂音を不規則に大量に重ねて拍手にする */
function applause(volume) {
  if (!applauseBuffer) {
    const rate = ctx.sampleRate, seconds = 2.6;
    applauseBuffer = ctx.createBuffer(1, rate * seconds, rate);
    const out = applauseBuffer.getChannelData(0);
    for (let i = 0; i < 420; i++) {
      const at = Math.floor(Math.random() ** 1.3 * (seconds - 0.05) * rate), loud = between(0.15, 0.6);
      for (let n = 0; n < rate * 0.03; n++) out[at + n] += (Math.random() * 2 - 1) * loud * Math.exp(-n / (rate * 0.005));
    }
  }
  const src = ctx.createBufferSource(), band = ctx.createBiquadFilter(), gain = ctx.createGain();
  src.buffer = applauseBuffer;
  band.type = "bandpass";
  band.frequency.value = 1500;
  band.Q.value = 0.6;
  gain.gain.value = volume;
  src.connect(band).connect(gain).connect(ctx.destination);
  src.start();
}

/** 大勢の声。母音の共鳴(formants)を通した声を、高さと出だしをずらして重ねる */
function voices({ count, from, to, seconds, formants, volume }) {
  const bus = ctx.createGain();
  bus.gain.value = volume / Math.sqrt(count);
  for (const f of formants) {
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = f;
    band.Q.value = 4;
    bus.connect(band).connect(ctx.destination);
  }
  for (let i = 0; i < count; i++) {
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    const high = i % 2 ? 1.9 : 1, wobble = between(0.88, 1.14);
    const t = ctx.currentTime + Math.random() * 0.16, end = t + seconds * between(0.65, 1);
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(from * high * wobble, t);
    osc.frequency.linearRampToValueAtTime(to * high * wobble, end);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(1, t + 0.12);
    gain.gain.setValueAtTime(1, t + (end - t) * 0.5);
    gain.gain.linearRampToValueAtTime(0.0001, end);
    osc.connect(gain).connect(bus);
    osc.start(t);
    osc.stop(end);
  }
}

const O = [450, 850], A = [800, 1250];

/** 「おおー」と拍手。level は 0〜2 */
export function cheer(level) {
  if (!ready()) return;
  voices({ count: 10 + level * 4, from: 135, to: 185, seconds: 1.3 + level * 0.3, formants: O, volume: 0.35 + level * 0.1 });
  applause(0.5 + level * 0.2);
}

/** 「うわあ」という悲鳴のあと、どよめき */
export function gasp(level) {
  if (!ready()) return;
  voices({ count: 12 + level * 4, from: 260, to: 140, seconds: 1.1 + level * 0.2, formants: A, volume: 0.4 + level * 0.1 });
  setTimeout(() => ready() && voices({ count: 10, from: 125, to: 105, seconds: 1.4, formants: O, volume: 0.25 }), 900);
}

/** ルーレット中のざわめき */
export function murmur(ms) {
  if (!ready()) return;
  for (let t = 0; t < ms - 300; t += 260)
    setTimeout(() => ready() && voices({ count: 3, from: between(105, 150), to: between(105, 150), seconds: 0.45, formants: Math.random() < 0.5 ? O : A, volume: 0.09 + (t / ms) * 0.09 }), t);
}
