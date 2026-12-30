import { randomHex } from "./game.js";

const $ = (id) => document.getElementById(id);

// ログインの代わり。このブラウザだけが知っている乱数で、対戦相手には送らない
export const playerId = localStorage.getItem("player") ?? randomHex();
localStorage.setItem("player", playerId);

async function load() {
  $("ranks-note").textContent = "読み込んでいる";
  try {
    const res = await fetch("/api/ranking", { headers: { "X-Player": playerId } });
    if (!res.ok) throw new Error(res.status);
    const { top, me } = await res.json();
    $("ranks").replaceChildren(...top.map((r) => {
      const li = document.createElement("li");
      if (r.me) li.className = "me";
      for (const text of [r.rank, r.name, `${r.wins}勝`]) {
        const span = document.createElement("span");
        span.textContent = text;
        li.append(span);
      }
      return li;
    }));
    if (document.activeElement !== $("name")) $("name").value = me.name ?? "";
    $("ranks-note").textContent = me.name
      ? me.wins ? `あなたは${me.wins}勝。` : "あなたはまだ勝ち星がない。"
      : me.wins ? `あなたは${me.wins}勝。名前を保存すると載る。` : top.length ? "" : "まだ誰も載っていない。勝てば1位。";
  } catch {
    $("ranks-note").textContent = "読み込めなかった。開き直してください。";
  }
}

for (const b of document.querySelectorAll("[data-ranking]"))
  b.onclick = () => { $("ranking").showModal(); load(); };

$("rename").onsubmit = async (e) => {
  e.preventDefault();
  $("name-error").textContent = "";
  const res = await fetch("/api/name", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: playerId, name: $("name").value }),
  }).catch(() => null);
  if (res?.ok) load();
  else $("name-error").textContent = res?.status === 400 ? "名前は1〜10文字で入力してください。" : "保存できなかった。もう一度押してください。";
};
