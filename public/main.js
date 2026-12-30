import {
  initial, apply, author, sitter, setter, commitment, randomHex, heat, reach, cliff, CHAIRS, GOAL, MAX_SHOCKS,
} from "./game.js";
import { Link, Queue } from "./net.js";
import * as sound from "./sound.js";
import * as fx from "./fx.js";
import { playerId } from "./ranking.js";

const $ = (id) => document.getElementById(id);
const RESULT_MS = 3400;
const TURN_MS = 15000;
const NO_SHOW_MS = 12000; // 始まる前に相手が来なければ、別の相手を探す
const FORFEIT_MS = 10000; // 途中で消えた相手を待つ時間
const SWITCH_MS = 3000; // 着席から通電まで

const FATAL_TEXT = {
  notfound: "この対戦はもう終わっている。",
  full: "この対戦には入れない。",
  ended: "離れている間に、対戦が終わった。",
  searching: "別のタブで相手を探している。",
  replaced: "この対戦は別のタブで開かれている。",
  badtoken: "接続に失敗した。もう一度入ってください。",
  cheat: "相手のデータが仕掛けたときの記録と一致しないため、対戦を中止した。",
};
const REASON_TEXT = { goal: "40点到達", shocks: "3回感電", chairs: "残り1脚" };

let queue, hintTimer, awayTimer;
let forfeited = false;
let deadline = 0, clockKey = -1; // いまの手番の締め切りと、それを決めたログ位置
let room, link, state, me = null, log, status, saved;
let pick = null;       // 自分がいま選んでいるイス（未確定）
let peerPick = null;   // 相手が前に立っているイス
let result = null;     // 直前の結果を見せている間だけ入る
let held = null;       // 通電の溜めの間、画面に残しておく直前の局面
let shown = [0, 0];    // 得点板に出している数字（増減のアニメーション用）
let game = 0, base = 0; // いまが何試合目か、その試合が始まったログの位置
let wants = [false, false];
let busy = false;
let incoming = Promise.resolve();
let resultTimer, heartTimer;

/* ---------- 入口 ---------- */

function show(id) {
  for (const s of ["home", "friends", "lobby", "game"]) $(s).hidden = s !== id;
}

/** 待合室と部屋の両方から抜ける */
function quit() {
  queue?.close();
  if (link && !forfeited) link.sendWs({ t: "leave" });
  link?.close();
  queue = link = room = null;
  forfeited = false;
  resetTimers();
  sessionStorage.removeItem("current");
  document.body.className = "";
}

function home(error = "") {
  quit();
  $("home-error").textContent = error;
  show("home");
}

function resetTimers() {
  fx.stop();
  for (const t of [resultTimer, awayTimer, hintTimer]) clearTimeout(t);
  clearInterval(heartTimer);
  heartTimer = awayTimer = null;
}

const CODE = /^[2-9A-HJKMNP-Z]{5}$/;
const withFriend = () => CODE.test(room ?? "");

$("friend").onclick = () => { $("friend-error").textContent = ""; show("friends"); };

$("create").onclick = async () => {
  $("create").disabled = true;
  try {
    const res = await fetch("/api/rooms", { method: "POST" });
    if (!res.ok) throw new Error(res.status);
    enter((await res.json()).code);
  } catch {
    $("friend-error").textContent = "部屋を作れなかった。通信状況を確かめて、もう一度押してください。";
  } finally {
    $("create").disabled = false;
  }
};

$("join").onsubmit = (e) => {
  e.preventDefault();
  const code = $("code").value.trim().toUpperCase();
  if (CODE.test(code)) enter(code);
  else $("friend-error").textContent = "部屋コードは5文字の英数字。";
};

$("share").onclick = async () => {
  const url = `${location.origin}/?r=${room}`;
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try { await navigator.share({ text: `電気イスゲームで勝負。部屋コード ${room}`, url }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    $("share").textContent = "リンクをコピーした";
    setTimeout(() => ($("share").textContent = "招待リンクを送る"), 2000);
  } catch { prompt("このリンクを送ってください", url); }
};

$("start").onclick = search;
$("next").onclick = search;

/** 待合室に並ぶ。対戦中の部屋があれば出る */
function search() {
  quit();
  $("home-error").textContent = "";
  $("searching").textContent = "相手を\n探している";
  $("lobby-status").textContent = "";
  $("share").hidden = true;
  show("lobby");
  hintTimer = setTimeout(() => {
    $("lobby-status").textContent = "人が少ない時間かもしれない。この画面のまま待てば、見つかったときに音で知らせる。";
  }, 15000);
  queue = new Queue(playerId, {
    found: (code) => { clearTimeout(hintTimer); enter(code); },
    fatal: (reason) => home(FATAL_TEXT[reason]),
  });
}

function enter(code) {
  room = code;
  const key = `room:${code}`;
  try { saved = JSON.parse(sessionStorage.getItem(key)); } catch { saved = null; }
  saved ??= { token: randomHex(), log: [], trap: null };
  log = [];
  me = state = pick = peerPick = result = held = null;
  shown = [0, 0];
  game = base = 0;
  wants = [false, false];
  busy = false;
  incoming = Promise.resolve();
  status = "connecting";
  save();
  clockKey = -1;
  sessionStorage.setItem("current", code);
  $("home-error").textContent = "";
  $("share").hidden = !withFriend();
  if (withFriend()) $("searching").textContent = code;
  show("lobby");
  render();
  link = new Link(code, saved.token, {
    welcome, message,
    status: (s) => { status = s; watchAway(); render(); },
    open: () => {
      if (!log.length) sound.jackpot();
      if (state.phase !== "reveal") deadline = Math.max(deadline, Date.now() + 10000); // 切れていた間に時間切れにしない
      reportStart();
      sendHello();
      render();
    },
    fatal: (reason) => home(FATAL_TEXT[reason]),
  });
}

/** 相手がいない状態が続いたら、開始前なら探し直し、途中なら不戦勝にする */
function watchAway() {
  const away = ["waiting", "peer-left", "peer-gone", "blocked"].includes(status);
  if (!away) { clearTimeout(awayTimer); awayTimer = null; return; }
  if (!log.length && withFriend()) {
    if (status === "peer-gone") home("友だちが退出した。");
  } else if (!log.length) {
    if (status === "blocked" || status === "peer-gone") search();
    else awayTimer ??= setTimeout(search, NO_SHOW_MS);
  } else if (status === "peer-gone") {
    forfeit();
  } else if (status !== "blocked") {
    awayTimer ??= setTimeout(forfeit, FORFEIT_MS);
  }
}

function forfeit() {
  if (forfeited) return;
  if (state.phase === "over" && state.winner !== me) return;
  link.sendWs({ t: "forfeit", game });
  if (state.phase === "over") return;
  forfeited = true;
  link.close();
  sessionStorage.removeItem("current");
  finale();
  render();
}

function save() {
  sessionStorage.setItem(`room:${room}`, JSON.stringify(saved));
}

function welcome({ slot, first }) {
  if (state) return reportResult();
  me = slot;
  state = initial(first);
  try {
    for (const ev of saved.log) advance(ev);
  } catch (e) { console.error("saved log is broken", e); }
  shown = [...state.score];
  reportResult();
  render();
}

for (const b of document.querySelectorAll("[data-rules]")) b.onclick = () => $("rules").showModal();
for (const b of document.querySelectorAll("[data-leave]")) b.onclick = () => home();

/* ---------- 同期 ---------- */

const sendHello = () => link.send({ t: "hello", n: log.length, want: wants[me], pick });

function advance(ev) {
  state = apply(state, ev); // 不正なら例外になり、ログは汚れない
  log.push(ev);
  if (ev.t === "again") { game++; base = log.length; }
}

const reportStart = () => link.sendWs({ t: "start", game, player: playerId });

/** 終わった試合をサーバーへ申告する。何度送っても記録は1回 */
function reportResult() {
  if (state?.phase === "over") link?.sendWs({ t: "result", game, base, log: log.slice(base), player: playerId });
}

function append(ev) {
  const before = state;
  advance(ev);
  saved.log = log;
  save();
  pick = peerPick = null;
  if (ev.t === "sit") sound.sit();
  if (ev.t === "again") { wants = [false, false]; shown = [0, 0]; fx.endFinale(); reportStart(); }
  if (ev.t === "reveal") {
    reportResult();
    const level = heat(before);
    // 溜めの長さは毎回変える。ソルトから決めるので2人の画面でそろう
    held = before;
    const hold = 1300 + 400 * level + (parseInt(ev.salt.slice(0, 4), 16) / 65535) * (level ? 1500 : 700);
    sound.murmur(hold);
    fx.roulette(chairs, before.chairs, ev.chair, hold, () => { land(before, level); render(); });
  }
}

/** 通電の結果を画面に出す */
function land(before, level) {
  held = null;
  const last = state.history.at(-1);
  const p = last.sitter;
  let streak = 0;
  for (const h of state.history.filter((h) => h.sitter === p).reverse()) { if (h.shock) break; streak++; }
  const gap = Math.abs(last.seat - last.trap);
  result = { ...last, lost: before.score[p], streak, close: level > 0 && [1, CHAIRS - 1].includes(gap) };

  fx.audience(last.shock ? "shock" : "safe", level);
  last.shock ? sound.gasp(level) : sound.cheer(level);
  if (last.shock) sound.shock();
  else level ? sound.jackpot() : sound.safe();
  if (level) {
    fx.burst(chairs[last.seat - 1], last.shock ? 26 : 10 + level * 8);
    if (!last.shock) fx.float(chairs[last.seat - 1], `+${last.seat}`);
  }
  fx.count(before.score[p], state.score[p], level ? 900 : 300, (v) => { shown[p] = v; renderBoard(); });
  clearTimeout(resultTimer);
  resultTimer = setTimeout(() => {
    result = null;
    announce(before);
    render();
  }, RESULT_MS);
}

/** 局面が変わった瞬間だけ割り込みを出す */
function announce(before) {
  if (state.phase === "over") {
    return finale();
  }
  const who = (p) => (p === me ? "あなた" : "相手");
  const fresh = (f) => [me, 1 - me].find((p) => f(state, p) && !f(before, p));
  const r = fresh(reach), c = fresh(cliff);
  if (r !== undefined) fx.cutin("リーチ", `${who(r)}はあと${GOAL - state.score[r]}点`);
  else if (c !== undefined) fx.cutin("崖っぷち", `${who(c)}は次の感電で負け`);
  else if (heat(state) && !heat(before)) fx.cutin("勝負どころ", "ここからが本番");
  else return;
  sound.alarm();
}

function emit(ev) {
  const i = log.length;
  append(ev);
  link.send({ t: "ev", i, ev }); // 届かなくても、つなぎ直したときの hello で補われる
  render();
}

function message(msg) {
  const from = link;
  incoming = incoming
    .then(() => (from === link ? receive(msg) : null))
    .catch((e) => {
      console.error("rejected", e);
      if (from === link) home(FATAL_TEXT.cheat);
    });
}

async function receive(msg) {
  if (msg.t === "ev") {
    if (msg.i < log.length) return;
    if (msg.i > log.length) return void sendHello();
    if (author(state) === me) throw new Error("not their turn");
    if (msg.ev?.t === "reveal") {
      const { chair, salt } = msg.ev;
      // コミット時のログ位置は、着席の1つ前
      const hash = await commitment(room, log.length - 2, chair, salt);
      if (hash !== state.commit) throw new Error("commitment mismatch");
    }
    append(msg.ev);
  } else if (msg.t === "hello") {
    if (!Number.isInteger(msg.n) || msg.n < 0) return;
    for (let i = msg.n; i < log.length; i++) link.send({ t: "ev", i, ev: log[i] });
    if (msg.n === log.length) {
      if (state.phase === "over") wants[1 - me] = msg.want === true;
      setPeerPick(msg.pick);
      maybeRematch();
    }
  } else if (msg.t === "pick" && msg.n === log.length) {
    setPeerPick(msg.chair);
  } else if (msg.t === "want" && msg.n === log.length && state.phase === "over") {
    wants[1 - me] = true;
    maybeRematch();
  } else if (msg.t === "say" && LINES[msg.k] && Number.isInteger(msg.n) && msg.n >= 0 && msg.n <= CHAIRS) {
    shout(msg.k, msg.n, false);
  }
  render();
}

function setPeerPick(chair) {
  peerPick = state.phase === "sit" && sitter(state) !== me && state.chairs.includes(chair) ? chair : null;
}

// 再戦の開始をログに書くのは常に部屋を作った側。2人が同時に書いて食い違うのを防ぐ
function maybeRematch() {
  if (me === 0 && wants[0] && wants[1] && state.phase === "over") emit({ t: "again" });
}

/* ---------- 操作 ---------- */

const canAct = () => status === "connected" && !result && !held && !busy;

function choose(chair) {
  if (!canAct() || author(state) !== me || !["set", "sit"].includes(state.phase)) return;
  pick = chair;
  // 座る側の迷いだけを見せる。仕掛ける側の選択は送らない
  if (state.phase === "sit") link.send({ t: "pick", n: log.length, chair });
  render();
}

$("act").onclick = async () => {
  if (forfeited) return withFriend() ? home() : search();
  if (status === "blocked") return link.retryNow();
  if (!canAct()) return;
  if (state.phase === "over") {
    wants[me] = true;
    link.send({ t: "want", n: log.length });
    maybeRematch();
    return render();
  }
  if (author(state) !== me) return;
  if (state.phase === "set" && pick) {
    busy = true;
    const chair = pick, salt = randomHex(), current = link;
    const hash = await commitment(room, log.length, chair, salt);
    busy = false;
    if (current !== link) return;
    saved.trap = { chair, salt };
    emit({ t: "commit", hash });
  } else if (state.phase === "sit" && pick) {
    emit({ t: "sit", chair: pick });
  }
};

// 知らない人同士なので自由入力にはせず、番号だけを差し替える定型文にする
// 改行は大きく出すときのもので、ボタンでは詰める
const LINES = [(n) => `${n}番は\n安全`, (n) => `${n}番に\n仕掛けた`, () => "本当に\nそこで\nいい？", () => "読めて\nるよ", () => "参り\nました", () => "脳汁！", () => "クソ！", () => "やる\nなぁ…",
  () => "ビビっ\nてる？", () => "安い\n番号に\n逃げる？", () => "あーあ…", () => "余裕\nっす", () => "裏の裏\n読んだ", () => "それで\n隠した\nつもり？",
  () => "ファイ\nナル\nサン\nダー！"];
const sayButton = (k, n) => {
  const b = document.createElement("button");
  b.textContent = LINES[k](n).replaceAll("\n", "");
  b.dataset.n = n;
  b.onclick = () => Date.now() - shoutAt >= 500 && link.send({ t: "say", k, n }) && shout(k, n, true);
  return b;
};
const descending = Array.from({ length: CHAIRS }, (_, i) => CHAIRS - i);
// 番号の要らない言葉を上に、番号つきは大きい順に1種類1行で並べる
for (const buttons of [[2, 8, 9, 10, 11, 12, 13, 14, 3, 5, 6, 7, 4].map((k) => sayButton(k, 0)), ...[0, 1].map((k) => descending.map((n) => sayButton(k, n)))]) {
  const row = document.createElement("div");
  row.append(...buttons);
  $("say").append(row);
}

/** 画面いっぱいに出す。連打や、改造した相手の連投で画面が埋まらないよう間隔を空ける */
let shoutAt = 0;
function shout(k, n, mine) {
  if (Date.now() - shoutAt < 500) return;
  shoutAt = Date.now();
  fx.shout(LINES[k](n), mine);
  sound.boom(0.5);
}

/** 決着の全画面演出 */
function finale() {
  const kind = forfeited || state.winner === me ? "win" : state.winner === "draw" ? "draw" : "lose";
  const title = forfeited ? "不戦勝" : { win: "勝ち", lose: "負け", draw: "引き分け" }[kind];
  const reason = forfeited ? "相手が退出した" : REASON_TEXT[state.reason];
  fx.finale(kind, title, `${state.score[me]} - ${state.score[1 - me]}`, reason, () => sound.boom(1));
  if (kind === "win") { sound.win(); sound.cheer(2); }
  else if (kind === "lose") sound.lose();
}

setInterval(() => {
  const el = $("clock");
  const running = room && !forfeited && canAct() && state?.phase !== "over";
  if (!running) return void (el.textContent = "");
  if (clockKey !== log.length) { clockKey = log.length; deadline = Date.now() + (state.phase === "reveal" ? SWITCH_MS : TURN_MS); }
  const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  const mine = author(state) === me;
  if (el.textContent !== String(left)) {
    el.textContent = left;
    el.classList.toggle("short", left <= 3);
    if ((mine || state.phase === "reveal") && left <= 3 && left > 0) sound.tick(1 - left / 3);
  }
  if (left === 0 && mine) {
    if (state.phase === "reveal") return emit({ t: "reveal", ...saved.trap });
    pick ??= state.chairs[Math.floor(Math.random() * state.chairs.length)];
    $("act").onclick();
  }
}, 200);

/* ---------- 描画 ---------- */

const chairs = Array.from({ length: CHAIRS }, (_, i) => {
  const b = document.createElement("button");
  b.style.setProperty("--a", `${(i + 1) * 30}deg`);
  b.innerHTML = `<svg aria-hidden="true"><use href="#chair"/></svg><span>${i + 1}</span>`;
  b.onclick = () => choose(i + 1);
  $("ring").append(b);
  return b;
});

/** 画面に出す局面。溜めの間は結果を先に漏らさない */
const view = () => held ?? state;

const bolt = (on) => `<svg class="${on ? "on" : ""}" aria-hidden="true"><use href="#bolt"/></svg>`;

function renderBoard() {
  const state = view();
  // 結果を見せている間は、攻守が次に移る前の枠を光らせておく
  const turn = result ? state.history.length - 1 : state.turn;
  const rows = [state.first, 1 - state.first].map((p, half) => {
    let cells = "";
    for (let r = 0; r < 8; r++) {
      const t = r * 2 + half, h = state.history[t];
      const cls = [h?.shock && "shock", t === turn && (result || state.phase !== "over") && "now"].filter(Boolean).join(" ");
      cells += `<td class="${cls}">${h ? (h.shock ? `<span aria-label="感電">${bolt(true)}</span>` : h.seat) : ""}</td>`;
    }
    const bolts = Array.from({ length: MAX_SHOCKS }, (_, i) => bolt(i < state.shocks[p])).join("");
    return `<tr><th scope="row">${p === me ? "自分" : "相手"} <span role="img" aria-label="感電${state.shocks[p]}回">${bolts}</span></th>${cells}<td>${shown[p]}</td></tr>`;
  });
  $("board").tBodies[0].innerHTML = rows.join("");
}

/** 中央に出す { role, big, sub, act } を局面から決める */
function prompt_() {
  if (forfeited) return { big: "不戦勝", sub: "相手が退出した", act: withFriend() ? "トップに戻る" : "次の相手を探す" };

  if (status === "blocked")
    return { big: "相手とつながらない", sub: "通信状況を確かめて、もう一度押してください。", act: "つなぎ直す" };

  if (held) return { role: sitter(held) === me ? "あなた" : "相手", big: `${held.seat}番`, sub: "光が止まったイスに電流" };

  if (result) {
    const role = result.sitter === me ? "あなた" : "相手";
    if (result.shock)
      return { role, big: "感電", sub: result.lost ? `${result.lost}点が0点に` : `感電${state.shocks[result.sitter]}回目` };
    const streak = result.streak >= 3 ? `${result.streak}連続セーフ。` : "";
    return { role, big: `セーフ\n+${result.seat}`, sub: `${streak}電流は${result.close ? "隣の" : ""}${result.trap}番だった` };
  }

  if (state.phase === "over") {
    const big = state.winner === "draw" ? "引き分け" : state.winner === me ? "勝ち" : "負け";
    const sub = `${REASON_TEXT[state.reason]}　${state.score[me]}対${state.score[1 - me]}`;
    if (["peer-left", "peer-gone"].includes(status)) return { big, sub: `${sub}　相手は退出した` };
    return wants[me]
      ? { big, sub: `${sub}　相手の返事を待っている` }
      : { big, sub: wants[1 - me] ? `${sub}　相手は再戦を希望` : sub, act: "もう一回" };
  }

  if (sitter(state) === me) {
    const role = "座る番";
    if (state.phase === "set") return { role, big: "相手が\n仕掛けている" };
    if (state.phase === "reveal") return { role, big: `${state.seat}番に着席`, sub: "まもなく通電" };
    return pick
      ? { role, big: `${pick}番の前`, sub: "相手に見えている", act: `${pick}番に座る` }
      : { role, big: "イスを選ぶ", sub: "選んだだけでは座らない" };
  }

  const role = "仕掛ける番";
  if (state.phase === "set")
    return pick
      ? { role, big: `${pick}番`, sub: "相手には見えていない", act: "電流を仕掛ける" }
      : { role, big: "電流を流すイスを選ぶ" };
  if (state.phase === "reveal")
    return { role, big: `相手は\n${state.seat}番に座った`, sub: `仕掛けたのは${saved.trap?.chair}番` };
  return { role, big: peerPick ? `相手は\n${peerPick}番の前` : "相手が選んでいる", sub: `仕掛けたのは${saved.trap?.chair}番` };
}

const STATUS_TEXT = {
  waiting: "相手を待っている",
  connecting: "相手とつないでいる",
  connected: "接続中",
  "peer-left": "相手が切断。10秒待っている",
  "peer-gone": "相手は退出した",
  offline: "通信が切れた。つなぎ直している",
  blocked: "つながらない",
};

function render() {
  if (!room) return;
  if (!$("lobby").hidden) {
    $("lobby-status").textContent = !withFriend() ? "見つかった。つないでいる。"
      : status === "waiting" ? "部屋コードかリンクを友だちに送る。入ってくると、自動で始まる。" : `${STATUS_TEXT[status]}。`;
  }
  $("conn").textContent = forfeited ? "対戦終了" : STATUS_TEXT[status];
  $("mute").textContent = sound.isMuted() ? "音を出す" : "音を消す";

  const started = state && (log.length || ["connected", "blocked"].includes(status) || !$("game").hidden);
  if (!started) return;
  show("game");

  const s = view();
  const level = result ? 0 : heat(s);
  const setting = result ? result.sitter !== me : s.phase !== "over" && setter(s) === me;
  document.body.classList.toggle("setting", setting && !result?.shock);
  document.body.classList.toggle("shock", !!result?.shock);
  document.body.classList.toggle("over", (state.phase === "over" && !held && !result) || forfeited);
  document.body.classList.toggle("hot", level > 0);
  document.body.classList.toggle("hotter", level === 2);
  document.body.classList.toggle("seated", s.phase === "reveal");
  $("next").hidden = withFriend();
  $("after").hidden = status !== "blocked" && (state.phase !== "over" || !!held || !!result);
  $("post").hidden = state.phase !== "over";

  renderBoard();

  const p = prompt_();
  for (const k of ["role", "big", "sub"]) if ($(k).textContent !== (p[k] ?? "")) $(k).textContent = p[k] ?? "";
  if (state.phase === "over" || !canAct()) $("clock").textContent = "";
  $("act").hidden = !p.act;
  $("act").textContent = p.act ?? "";
  $("act").disabled = !forfeited && status !== "blocked" && !canAct();

  const choosing = canAct() && author(state) === me && ["set", "sit"].includes(state.phase);
  const picked = result?.seat ?? s.seat ?? pick ?? peerPick;
  const trap = result ? result.trap : ["sit", "reveal"].includes(s.phase) && setter(s) === me ? saved.trap?.chair : null;
  chairs.forEach((b, i) => {
    const n = i + 1;
    const gone = !s.chairs.includes(n) && n !== result?.seat;
    const wins = !gone && !result && s.phase !== "over" && s.score[sitter(s)] + n >= GOAL;
    b.className = ["chair", gone && "gone", wins && "win", n === picked && "pick", n === trap && "trap"].filter(Boolean).join(" ");
    b.disabled = gone || !choosing;
    b.setAttribute("aria-pressed", n === picked);
    b.setAttribute("aria-label", `${n}番のイス${gone ? "（なし）" : n === trap ? "（電流）" : ""}`);
  });

  for (const b of $("say").querySelectorAll("button")) {
    const n = +b.dataset.n;
    b.hidden = n > 0 && !s.chairs.includes(n); // なくなったイスの話はできない
    b.disabled = status !== "connected";
  }

  const beating = state.phase === "reveal" && level > 0;
  if (beating) heartTimer ??= setInterval(sound.heart, level === 2 ? 500 : 750);
  else { clearInterval(heartTimer); heartTimer = null; }
}

$("post").onclick = async () => {
  const marks = (p) => state.history.filter((h) => h.sitter === p).map((h) => (h.shock ? "⚡" : "🟩")).join("");
  const outcome = state.winner === "draw" ? "引き分け" : state.winner === me ? "勝った！" : "負けた…";
  const text = [
    `電気イスゲームで${outcome} ${state.score[me]}対${state.score[1 - me]}（${REASON_TEXT[state.reason]}）`,
    `自分 ${marks(me)}`,
    `相手 ${marks(1 - me)}`,
    "#電気イスゲーム",
  ].join("\n");
  const url = `${location.origin}/`;
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try { await navigator.share({ text, url }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  open(`https://x.com/intent/post?${new URLSearchParams({ text: `${text}\n`, url })}`, "_blank", "noopener");
};

$("mute").onclick = () => { sound.toggleMute(); render(); };

// 再読み込みしたときは、続きの対戦に戻る
const current = sessionStorage.getItem("current");
const invited = new URLSearchParams(location.search).get("r")?.toUpperCase() ?? "";
if (location.search) history.replaceState(null, "", "/");
if (CODE.test(invited)) enter(invited);
else if (current) enter(current);
else home();
