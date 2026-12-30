import { DurableObject } from "cloudflare:workers";
import { replay } from "../public/game.js";
export { Lobby } from "./lobby.js";
export { Ranking } from "./ranking.js";

const ROOM_TTL = 24 * 60 * 60 * 1000;
const MAX_MESSAGE = 32 * 1024;
const SILENT = 25 * 1000; // クライアントは4秒ごとに ping を送る
const FORFEIT_AFTER = 28 * 1000; // クライアントは30秒待ってから申告する

const PLAYER_ID = /^[0-9a-f]{32}$/;

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // 見間違えやすい文字を除いた31文字
const newCode = () =>
  Array.from({ length: 5 }, () => {
    let b;
    do b = crypto.getRandomValues(new Uint8Array(1))[0]; while (b >= 248); // 偏りをなくす
    return ALPHABET[b % 31];
  }).join("");

const isPlayer = (id) => typeof id === "string" && PLAYER_ID.test(id);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (url.pathname === "/") {
      // SNS のカード画像は絶対 URL でないと表示されない
      return new HTMLRewriter()
        .on('meta[property="og:image"]', { element: (e) => { e.setAttribute("content", `${url.origin}/ogp.png`); } })
        .transform(await env.ASSETS.fetch(req));
    }

    if (url.pathname === "/api/ranking" && req.method === "GET") {
      const id = req.headers.get("X-Player");
      return Response.json(await env.RANKING.getByName("global").board(isPlayer(id) ? id : null));
    }

    if (url.pathname === "/api/name" && req.method === "PUT") {
      const body = await req.json().catch(() => null);
      if (!isPlayer(body?.id) || typeof body.name !== "string") return new Response("bad request", { status: 400 });
      const name = body.name.normalize("NFKC").replace(/\p{C}/gu, "").trim();
      if (!name || [...name].length > 10) return new Response("bad name", { status: 400 });
      await env.RANKING.getByName("global").rename(body.id, name);
      return new Response(null, { status: 204 });
    }

    // 友だちとの対戦。示し合わせができるので、ランキングには数えない
    if (url.pathname === "/api/rooms" && req.method === "POST") {
      for (let i = 0; i < 5; i++) {
        const code = newCode();
        if (await env.ROOMS.getByName(code).create({ ranked: false })) return Response.json({ code });
      }
      return new Response("busy", { status: 503 });
    }

    const ws = url.pathname.match(/^\/api\/(match|rooms\/([0-9a-f-]{36}|[2-9A-HJKMNP-Z]{5})\/ws)$/);
    if (ws) {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      if (req.headers.get("Origin") !== url.origin) return new Response("forbidden", { status: 403 });
      if (ws[2]) return env.ROOMS.getByName(ws[2]).fetch(req);
      if (!isPlayer(url.searchParams.get("player"))) return new Response("bad request", { status: 400 });
      return env.LOBBY.getByName("global").fetch(req);
    }
    return new Response("not found", { status: 404 });
  },
};

/** 1部屋 = 1インスタンス。2人を引き合わせて SDP/ICE を中継し、終わった試合の結果だけを検算する。 */
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async create({ ranked }) {
    if (await this.ctx.storage.get("room")) return false;
    const first = crypto.getRandomValues(new Uint8Array(1))[0] & 1; // 先に座る側
    await this.ctx.storage.put("room", { id: crypto.randomUUID(), ranked, first, tokens: [], epoch: 0 });
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL);
    return true;
  }

  async alarm() {
    for (const ws of this.ctx.getWebSockets()) ws.close(4004, "expired");
    await this.ctx.storage.deleteAll();
  }

  async fetch(req) {
    const token = new URL(req.url).searchParams.get("token") ?? "";
    const [client, server] = Object.values(new WebSocketPair());
    const reject = (code, reason) => {
      // ブラウザは HTTP ステータスを読めないので、一度つないでから理由つきで閉じる
      server.accept();
      server.close(code, reason);
      return new Response(null, { status: 101, webSocket: client });
    };

    const room = await this.ctx.storage.get("room");
    if (!room) return reject(4004, "notfound");
    if (room.ended) return reject(4005, "ended");
    if (!/^[0-9a-f]{32}$/.test(token)) return reject(4000, "badtoken");

    let slot = room.tokens.indexOf(token);
    if (slot < 0) {
      if (room.tokens.length >= 2) return reject(4003, "full");
      slot = room.tokens.push(token) - 1;
      await this.ctx.storage.put("room", room);
    }

    for (const old of this.ctx.getWebSockets(`s${slot}`)) old.close(4001, "replaced");
    this.ctx.acceptWebSocket(server, [`s${slot}`]);
    server.serializeAttachment({ slot, at: Date.now() });
    await this.ctx.storage.delete(`left:${slot}`);
    server.send(JSON.stringify({ t: "welcome", slot, first: room.first }));
    await this.pair();
    return new Response(null, { status: 101, webSocket: client });
  }

  sockets() {
    const out = [null, null];
    for (const ws of this.ctx.getWebSockets()) {
      const { slot, gone } = ws.deserializeAttachment();
      if (ws.readyState === WebSocket.OPEN && !gone) out[slot] = ws;
    }
    return out;
  }

  /** 2人そろっていたら、新しい epoch で WebRTC の張り直しを指示する */
  async pair() {
    if (!this.sockets().every(Boolean)) return;
    const room = await this.ctx.storage.get("room");
    if (!room) return;
    const epoch = ++room.epoch;
    await this.ctx.storage.put("room", room);
    const ice = await this.ice();
    if ((await this.ctx.storage.get("room"))?.epoch !== epoch) return; // 待つ間に次の epoch が始まった
    const msg = JSON.stringify({ t: "ready", epoch, ice });
    for (const ws of this.sockets()) ws?.send(msg);
  }

  async ice() {
    const stun = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };
    const { TURN_KEY_ID, TURN_KEY_API_TOKEN } = this.env;
    if (!TURN_KEY_ID || !TURN_KEY_API_TOKEN) return stun;
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${TURN_KEY_API_TOKEN}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ttl: 7200 }),
          signal: AbortSignal.timeout(4000),
        },
      );
      if (!res.ok) throw new Error(`TURN ${res.status}`);
      const { iceServers } = await res.json();
      // 53番ポートはブラウザが遮断し、待ち時間だけ増える
      const usable = iceServers.map((s) => ({ ...s, urls: [s.urls].flat().filter((u) => !/:53(\?|$)/.test(u)) }));
      // 知らない人同士なので、必ず中継を通して互いの IP アドレスを見せない
      return { iceServers: usable.filter((s) => s.urls.length), iceTransportPolicy: "relay" };
    } catch (e) {
      console.error("TURN credentials unavailable, falling back to STUN", e);
      return stun;
    }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE) return ws.close(1009, "too big");
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const { slot } = ws.deserializeAttachment();

    if (msg?.t === "signal") {
      this.sockets()[1 - slot]?.send(JSON.stringify({ t: "signal", epoch: msg.epoch, data: msg.data }));
    } else if (msg?.t === "relay") {
      // 直接つながるまで、またはつながらないときの対戦データ。中身は見ない
      this.sockets()[1 - slot]?.send(JSON.stringify({ t: "relay", epoch: msg.epoch, data: msg.data }));
    } else if (msg?.t === "restart") {
      // 両者から同時に来ても、張り直しは1回だけ
      const room = await this.ctx.storage.get("room");
      if (room && msg.epoch === room.epoch) await this.pair();
    } else if (msg?.t === "result") {
      await this.result(slot, msg);
    } else if (msg?.t === "start" && Number.isInteger(msg.game) && isPlayer(msg.player)) {
      await this.ctx.storage.put(`start:${slot}`, { game: msg.game, player: msg.player });
    } else if (msg?.t === "forfeit") {
      await this.forfeit(slot, msg.game);
    } else if (msg?.t === "leave") {
      ws.serializeAttachment({ slot, gone: true });
      await this.ctx.storage.put(`left:${slot}`, 0);
      this.sockets()[1 - slot]?.send(JSON.stringify({ t: "peer-left", gone: true }));
      ws.close(1000, "bye");
    }
  }

  /** 相手がいなくなった試合の不戦勝。2人とも始めていた試合に限る */
  async forfeit(slot, game) {
    const get = (k) => this.ctx.storage.get(k);
    const [room, me, rival, left] = await Promise.all([get("room"), get(`start:${slot}`), get(`start:${1 - slot}`), get(`left:${1 - slot}`)]);
    const ws = this.sockets()[1 - slot];
    if (ws) {
      // つながったままに見えても、応答が途絶えていれば不在とみなす
      const seen = Math.max(ws.deserializeAttachment().at, +(this.ctx.getWebSocketAutoResponseTimestamp(ws) ?? 0));
      if (!room || Date.now() - seen < SILENT) return;
      ws.close(4005, "ended");
    } else if (!room || left === undefined || Date.now() - left < FORFEIT_AFTER) return;
    await this.ctx.storage.put("room", { ...room, ended: true });
    if (room.ranked && me?.game === game && rival?.game === game)
      await this.env.RANKING.getByName("global").record(`${room.id}:${game}`, me.player, rival.player);
  }

  /** 2人から同じログが届き、検算も通った試合だけをランキングに載せる */
  async result(slot, { game, base, log, player }) {
    const room = await this.ctx.storage.get("room");
    if (!room?.ranked || !Number.isInteger(game) || game < 0 || !Number.isInteger(base) || !Array.isArray(log) || !isPlayer(player)) return;
    // 部屋ごとに直近の1試合だけを保持する
    await this.ctx.storage.put(`result:${slot}`, { game, player, text: JSON.stringify([base, log]) });
    const [a, b] = await Promise.all([0, 1].map((s) => this.ctx.storage.get(`result:${s}`)));
    if (!a || !b || a.game !== b.game || a.text !== b.text) return;
    try {
      const code = this.ctx.id.name;
      const { winner } = await replay(code, (room.first + game) % 2, base, log);
      if (winner === "draw") return;
      const ids = [a.player, b.player];
      await this.env.RANKING.getByName("global").record(`${room.id}:${game}`, ids[winner], ids[1 - winner]);
    } catch (e) {
      console.warn("result rejected", e.message);
    }
  }

  webSocketClose(ws) { return this.left(ws); }
  webSocketError(ws) { return this.left(ws); }

  async left(ws) {
    const { slot, gone } = ws.deserializeAttachment();
    if (gone) return;
    const now = this.sockets();
    if (now[slot] && now[slot] !== ws) return; // 同じ人がつなぎ直した
    if (await this.ctx.storage.get("room")) await this.ctx.storage.put(`left:${slot}`, Date.now());
    now[1 - slot]?.send(JSON.stringify({ t: "peer-left" }));
  }
}
