// 見た目だけの演出。ゲームの状態には触らない。
// 光過敏への配慮として、画面全体の明滅は使わず、動くのは小さな部品だけにする。
import { tick } from "./sound.js";

const $ = (id) => document.getElementById(id);
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
let timers = [], run = 0;

export function stop() {
  run++;
  timers.forEach(clearTimeout);
  timers = [];
  document.querySelectorAll("[data-lit]").forEach((e) => e.removeAttribute("data-lit"));
  $("fx").replaceChildren();
  for (const id of ["cutin", "crowd"]) $(id).getAnimations().forEach((a) => a.cancel());
  $("crowd").replaceChildren();
}

/** 残ったイスの上を光が回り、だんだん遅くなって、電流のイスで止まる */
export function roulette(chairs, left, trap, ms, done) {
  const steps = 16;
  const end = left.indexOf(trap);
  const light = (n) => chairs.forEach((c, i) => c.toggleAttribute("data-lit", i + 1 === n));
  if (!calm()) {
    for (let k = 1; k <= steps; k++) {
      const at = (end - (steps - k)) % left.length;
      timers.push(setTimeout(() => { light(left.at(at)); tick(k / steps); }, ms * (k / steps) ** 2));
    }
  }
  timers.push(setTimeout(() => { light(null); done(); }, ms + 350));
}

function centerOf(el) {
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
}

function spark(x, y, frames, options) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#bolt");
  svg.append(use);
  svg.style.left = `${x}px`;
  svg.style.top = `${y}px`;
  $("fx").append(svg);
  svg.animate(frames, { fill: "both", ...options }).finished.then(() => svg.remove(), () => {});
}

export function burst(el, count) {
  if (calm()) return;
  const [x, y] = centerOf(el);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2, d = 60 + Math.random() * 150;
    const to = `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d}px) rotate(${Math.random() * 540}deg)`;
    spark(x, y, [
      { transform: "scale(.4)", opacity: 1 },
      { transform: `${to} scale(${0.7 + Math.random()})`, opacity: 1, offset: 0.6 },
      { transform: `${to} translateY(60px) scale(.3)`, opacity: 0 },
    ], { duration: 700 + Math.random() * 500, easing: "cubic-bezier(.1,.8,.3,1)" });
  }
}

export function rain() {
  if (calm()) return;
  for (let i = 0; i < 60; i++) {
    spark(Math.random() * innerWidth, -20, [
      { transform: "rotate(0)" },
      { transform: `translate(${Math.random() * 120 - 60}px, ${innerHeight + 60}px) rotate(${Math.random() * 900}deg)` },
    ], { duration: 1600 + Math.random() * 1600, delay: Math.random() * 1200, easing: "ease-in" });
  }
}

/** 得点が、座ったイスから得点板へ飛ぶ */
export function float(el, text) {
  if (calm()) return;
  const [x, y] = centerOf(el);
  const [tx, ty] = centerOf($("board").querySelector("tbody td:last-child"));
  const b = document.createElement("b");
  b.textContent = text;
  b.style.left = `${x - 30}px`;
  b.style.top = `${y - 22}px`;
  $("fx").append(b);
  b.animate([
    { transform: "scale(.3)" },
    { transform: "scale(1.5)", offset: 0.25 },
    { transform: "scale(1.2)", offset: 0.55 },
    { transform: `translate(${tx - x}px, ${ty - y}px) scale(.3)`, opacity: 0.6 },
  ], { duration: 1000, easing: "ease-in-out", fill: "both" }).finished.then(() => b.remove(), () => {});
}

export function count(from, to, ms, set) {
  const id = run;
  if (calm() || from === to) return set(to);
  const t0 = performance.now();
  const step = (t) => {
    if (id !== run) return;
    const k = Math.min(Math.max((t - t0) / ms, 0), 1);
    set(Math.round(from + (to - from) * k));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function cutin(title, sub) {
  const el = $("cutin");
  el.querySelector("strong").textContent = title;
  el.querySelector("span").textContent = sub;
  const x = calm() ? 0 : 110;
  el.animate([
    { transform: `translateX(${x}%)`, visibility: "visible" },
    { transform: "translateX(1%)", visibility: "visible", offset: 0.15 },
    { transform: "translateX(-1%)", visibility: "visible", offset: 0.85 },
    { transform: `translateX(${-x}%)`, visibility: "visible" },
  ], { duration: 1700 });
}

const VOICES = {
  safe: ["おおー！", "すげえ！", "パチパチ", "座った！", "ひゅー！"],
  shock: ["うわああ！", "ぎゃー！", "あちゃー", "言わんこっちゃない", "www"],
};

/** 客席が下からせり上がって反応する。kind は safe | shock、level は 0〜2 */
export function audience(kind, level) {
  const stand = $("crowd"), slow = calm();
  const life = 2700;
  stand.replaceChildren();
  stand.className = kind;
  const width = stand.clientWidth;
  for (const [row, size] of [["back", 62], ["front", 78]]) {
    const line = document.createElement("div");
    line.className = row;
    const count = Math.ceil(width / (size * 0.72)) + 1;
    for (let i = 0; i < count; i++) {
      const fan = document.createElement("span");
      // 盛り上がるほど、立ち上がって手を挙げる人が増える
      const raised = kind === "safe" ? Math.random() < 0.35 + level * 0.25 : Math.random() < 0.2;
      fan.innerHTML = `<svg style="width:${size}px;height:${size}px"><use href="#${raised ? "fan-up" : "fan"}"/></svg>`;
      line.append(fan);
      if (slow) continue;
      const timing = { duration: 260 + Math.random() * 160, delay: Math.random() * 250, iterations: Math.round(life / 340), direction: "alternate", easing: "ease-in-out" };
      if (kind === "safe") fan.animate([{ transform: "none" }, { transform: `translateY(${-8 - level * 5}px)` }], timing);
      else fan.animate([
        { transform: "none" },
        { transform: `translateY(12px) rotate(${Math.random() * 24 - 12}deg)`, offset: 0.12 },
        { transform: `translateY(8px) rotate(${Math.random() * 16 - 8}deg)`, offset: 0.6 },
        { transform: "none" },
      ], { duration: life, easing: "ease-out" });
    }
    stand.append(line);
  }
  const lines = [...VOICES[kind]].sort(() => Math.random() - 0.5).slice(0, 2 + level);
  lines.forEach((text, i) => {
    const b = document.createElement("b");
    b.textContent = text;
    b.style.left = `${((i + 0.5) / lines.length) * 100}%`;
    b.style.bottom = `${100 + (i % 2) * 26}px`;
    stand.append(b);
    b.animate([
      { transform: "translateX(-50%) scale(.2)", opacity: 0 },
      { transform: "translateX(-50%) scale(1.15)", opacity: 1, offset: 0.12 },
      { transform: "translateX(-50%) scale(1)", opacity: 1, offset: 0.8 },
      { transform: "translateX(-50%) translateY(-14px)", opacity: 0 },
    ], { duration: 1700, delay: 150 + i * 180, fill: "both" });
  });
  const down = slow ? { opacity: 0 } : { transform: "translateY(105%)" };
  const up = slow ? { opacity: 1 } : { transform: "none" };
  stand.animate([
    { ...down, visibility: "visible" },
    { ...up, visibility: "visible", offset: 0.1 },
    { ...up, visibility: "visible", offset: 0.88 },
    { ...down, visibility: "visible" },
  ], { duration: life, easing: "ease-out" }).finished.then(() => stand.replaceChildren(), () => {});
}
