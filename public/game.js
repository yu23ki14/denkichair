// ルールだけを持つ純粋なロジック。両者のブラウザが同じイベント列から同じ状態を計算する。
// どの局面でも「次に書ける人」は1人だけなので、2人のログは必ず片方がもう片方の先頭部分になる。
export const CHAIRS = 12;
export const GOAL = 40;
export const MAX_SHOCKS = 3;

export function initial(first) {
  return {
    first,
    turn: 0,
    phase: "set", // set → sit → reveal → (set | over)
    chairs: Array.from({ length: CHAIRS }, (_, i) => i + 1),
    score: [0, 0],
    shocks: [0, 0],
    history: [],
    commit: null,
    seat: null,
    winner: null, // 0 | 1 | "draw"
    reason: null, // goal | shocks | chairs
  };
}

export const sitter = (s) => (s.first + s.turn) % 2;
export const setter = (s) => 1 - sitter(s);

export function author(s) {
  if (s.phase === "sit") return sitter(s);
  if (s.phase === "over") return 0;
  return setter(s);
}

const EXPECTED = { set: "commit", sit: "sit", reveal: "reveal", over: "again" };

export function apply(s, ev) {
  if (ev?.t !== EXPECTED[s.phase]) throw new Error(`unexpected ${ev?.t} in ${s.phase}`);
  switch (ev.t) {
    case "commit":
      if (!/^[0-9a-f]{64}$/.test(ev.hash)) throw new Error("bad commit");
      return { ...s, phase: "sit", commit: ev.hash };
    case "sit":
      if (!s.chairs.includes(ev.chair)) throw new Error("bad chair");
      return { ...s, phase: "reveal", seat: ev.chair };
    case "reveal":
      if (!s.chairs.includes(ev.chair)) throw new Error("bad trap");
      return resolve(s, ev.chair);
    case "again":
      return initial(1 - s.first);
  }
}

function resolve(s, trap) {
  const p = sitter(s);
  const shock = trap === s.seat;
  const score = [...s.score];
  const shocks = [...s.shocks];
  score[p] = shock ? 0 : score[p] + s.seat;
  if (shock) shocks[p]++;
  const chairs = shock ? s.chairs : s.chairs.filter((c) => c !== s.seat);

  let winner = null, reason = null;
  if (shocks[p] >= MAX_SHOCKS) [winner, reason] = [1 - p, "shocks"];
  else if (score[p] >= GOAL) [winner, reason] = [p, "goal"];
  else if (chairs.length === 1) {
    winner = score[0] === score[1] ? "draw" : score[0] > score[1] ? 0 : 1;
    reason = "chairs";
  }

  return {
    ...s, score, shocks, chairs, winner, reason,
    history: [...s.history, { sitter: p, seat: s.seat, trap, shock }],
    phase: reason ? "over" : "set",
    turn: reason ? s.turn : s.turn + 1,
    commit: null,
    seat: null,
  };
}

/** 次に安全なら40点に届きうるか */
export const reach = (s, p) => s.phase !== "over" && s.score[p] + Math.max(...s.chairs) >= GOAL;
/** あと1回の感電で負けるか */
export const cliff = (s, p) => s.phase !== "over" && s.shocks[p] === MAX_SHOCKS - 1;
/** 演出の強さ。0: 序盤 / 1: 中盤(4回以降) / 2: どちらかが決着の目前 */
export function heat(s) {
  if ([0, 1].some((p) => reach(s, p) || cliff(s, p))) return 2;
  return s.turn >= 6 ? 1 : 0;
}

/** 1試合分のログを検算して最終状態を返す。base はその試合が始まるログ位置。 */
export async function replay(room, first, base, log) {
  let s = initial(first);
  for (const [i, ev] of log.entries()) {
    if (ev?.t === "again") throw new Error("more than one game");
    if (ev?.t === "reveal" && (await commitment(room, base + i - 2, ev.chair, ev.salt)) !== s.commit)
      throw new Error("commitment mismatch");
    s = apply(s, ev);
  }
  if (s.phase !== "over") throw new Error("unfinished");
  return s;
}

/** 仕掛けた番号を伏せたまま確定させるハッシュ。後出しで番号を変えられなくする。 */
export async function commitment(room, index, chair, salt) {
  const data = new TextEncoder().encode(`${room}|${index}|${chair}|${salt}`);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
}

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const randomHex = () => hex(crypto.getRandomValues(new Uint8Array(16)));
