let ctx = null;
let muted = localStorage.getItem("mute") === "1";

export const isMuted = () => muted;
export function toggleMute() {
  muted = !muted;
  localStorage.setItem("mute", muted ? "1" : "0");
}

// 自動再生制限のため、最初の操作で有効にする
addEventListener("pointerdown", () => {
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") ctx.resume();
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
export const win = () => [523, 523, 523, 698, 880, 1047].forEach((f, i) => tone("triangle", f, [0, 0.13, 0.26, 0.4, 0.58, 0.76][i], 0.5, 0.28));
