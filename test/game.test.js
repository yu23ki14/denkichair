import { test } from "node:test";
import assert from "node:assert/strict";
import { initial, apply, author, sitter, commitment, heat, reach, cliff, replay } from "../public/game.js";

const H = "0".repeat(64);
const turn = (s, seat, trap) =>
  apply(apply(apply(s, { t: "commit", hash: H }), { t: "sit", chair: seat }), { t: "reveal", chair: trap });

test("安全なら番号が得点になり、イスが消えて攻守交代", () => {
  const s = turn(initial(0), 12, 1);
  assert.deepEqual(s.score, [12, 0]);
  assert.ok(!s.chairs.includes(12));
  assert.equal(sitter(s), 1);
});

test("感電すると0点に戻り、イスは残る", () => {
  let s = turn(initial(0), 12, 1);
  s = turn(s, 11, 1);
  s = turn(s, 10, 10);
  assert.deepEqual(s.score, [0, 11]);
  assert.deepEqual(s.shocks, [1, 0]);
  assert.ok(s.chairs.includes(10));
});

test("3回感電で負け", () => {
  let s = initial(0);
  for (const [a, b] of [[5, 5], [1, 2], [5, 5], [2, 3], [5, 5]]) s = turn(s, a, b);
  assert.equal(s.winner, 1);
  assert.equal(s.reason, "shocks");
});

test("40点ちょうどで勝ち", () => {
  let s = initial(0);
  for (const seat of [12, 1, 11, 2, 10, 3, 7]) s = turn(s, seat, 4);
  assert.equal(s.score[0], 40);
  assert.equal(s.winner, 0);
  assert.equal(s.reason, "goal");
  assert.equal(apply(s, { t: "again" }).first, 1);
});

test("残り1脚で終了し、どんな展開でも8回(16ターン)以内に終わる", () => {
  for (let n = 0; n < 3000; n++) {
    let s = initial(n % 2), turns = 0;
    const pick = () => s.chairs[Math.floor(Math.random() * s.chairs.length)];
    while (s.phase !== "over") { s = turn(s, pick(), pick()); turns++; }
    assert.ok(turns <= 16);
    if (s.reason === "chairs") assert.equal(s.chairs.length, 1);
    else assert.ok(s.score.some((x) => x >= 40) || s.shocks.includes(3));
  }
});

test("同点で残り1脚なら引き分け", () => {
  const s = turn({ ...initial(0), chairs: [2, 5], score: [3, 5] }, 2, 5);
  assert.equal(s.winner, "draw");
});

test("順番違い・消えたイス・壊れたハッシュは受け付けない", () => {
  const s = initial(0);
  assert.equal(author(s), 1);
  assert.throws(() => apply(s, { t: "sit", chair: 1 }));
  assert.throws(() => apply(s, { t: "commit", hash: "x" }));
  const after = turn(s, 12, 1);
  assert.throws(() => turn(after, 12, 1));
  assert.throws(() => turn(after, 3, 12));
  assert.throws(() => turn(after, "3", 1));
});

test("コミットは番号・部屋・手番を変えると一致しない", async () => {
  const base = await commitment("AAAAA", 0, 3, "s");
  assert.match(base, /^[0-9a-f]{64}$/);
  for (const args of [["AAAAA", 0, 4, "s"], ["AAAAB", 0, 3, "s"], ["AAAAA", 1, 3, "s"]])
    assert.notEqual(await commitment(...args), base);
});

test("演出は中盤から強まり、決着の目前で最大になる", () => {
  let s = initial(0);
  const levels = [heat(s)];
  for (const seat of [12, 1, 11, 2, 10, 3]) { s = turn(s, seat, 4); levels.push(heat(s)); }
  assert.deepEqual(levels, [0, 0, 0, 0, 0, 2, 2]);
  assert.ok(reach(s, 0) && !reach(s, 1));
  let q = initial(0);
  for (const [a, b] of [[5, 5], [1, 2], [5, 5]]) q = turn(q, a, b);
  assert.ok(cliff(q, 0) && !cliff(q, 1));
  assert.equal(heat(q), 2);
});

test("検算は正しいログだけを通す", async () => {
  const base = 7, log = [];
  for (const seat of [12, 1, 11, 2, 10, 3, 7]) {
    const hash = await commitment("AAAAA", base + log.length, 4, "s");
    log.push({ t: "commit", hash }, { t: "sit", chair: seat }, { t: "reveal", chair: 4, salt: "s" });
  }
  assert.equal((await replay("AAAAA", 0, base, log)).winner, 0);
  await assert.rejects(replay("AAAAA", 0, base, log.slice(0, -1)));
  await assert.rejects(replay("AAAAA", 0, base + 1, log));
  const forged = structuredClone(log);
  forged[2].chair = 5;
  await assert.rejects(replay("AAAAA", 0, base, forged));
});
