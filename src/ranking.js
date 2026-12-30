import { DurableObject } from "cloudflare:workers";

const DAY = 24 * 60 * 60 * 1000;
const SAME_OPPONENT_PER_DAY = 3;

/** 全体で1インスタンス。検算済みの勝敗だけが Room から届く。 */
export class Ranking extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS games (key TEXT PRIMARY KEY, winner TEXT NOT NULL, loser TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS games_at ON games (at);
    `);
  }

  record(key, winner, loser) {
    if (winner === loser) return; // 同じブラウザのタブ2つ
    const now = Date.now();
    const { n } = this.sql.exec(
      "SELECT count(*) AS n FROM games WHERE at > ? AND winner = ? AND loser = ?", now - DAY, winner, loser,
    ).one();
    if (n >= SAME_OPPONENT_PER_DAY) return;
    this.sql.exec("INSERT OR IGNORE INTO games VALUES (?, ?, ?, ?)", key, winner, loser, now);
    this.sql.exec("DELETE FROM games WHERE at < ?", now - 8 * DAY);
  }

  rename(id, name) {
    this.sql.exec("INSERT INTO players VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name", id, name);
  }

  board(id) {
    const since = Date.now() - 7 * DAY;
    // 識別子は本人確認に使うので、外へは返さない
    const top = this.sql.exec(
      `SELECT rank() OVER (ORDER BY count(*) DESC) AS rank, p.name AS name, count(*) AS wins, p.id = ? AS me
       FROM games g JOIN players p ON p.id = g.winner WHERE g.at > ? GROUP BY p.id ORDER BY wins DESC, max(g.at) LIMIT 50`,
      id ?? "", since,
    ).toArray().map((r) => ({ ...r, me: !!r.me }));
    const name = this.sql.exec("SELECT name FROM players WHERE id = ?", id ?? "").toArray()[0]?.name ?? null;
    const { wins } = this.sql.exec("SELECT count(*) AS wins FROM games WHERE at > ? AND winner = ?", since, id ?? "").one();
    return { top, me: { name, wins } };
  }
}
