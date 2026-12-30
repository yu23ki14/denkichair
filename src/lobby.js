import { DurableObject } from "cloudflare:workers";

const STALE = 45 * 1000; // クライアントは15秒ごとに ping を送る

/** 全体で1インスタンスの待合室。2人そろったら部屋を作って両者に知らせる。 */
export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req) {
    const player = new URL(req.url).searchParams.get("player");
    const [client, server] = Object.values(new WebSocketPair());
    const waiting = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ player, at: Date.now() });

    let rival = null;
    for (const ws of waiting) {
      const a = ws.deserializeAttachment();
      if (a.matched) continue;
      if (a.player === player) ws.close(4001, "replaced");
      // 画面を閉じたスマホなど、応答のない相手とは組ませない
      else if (Date.now() - Math.max(a.at, +(this.ctx.getWebSocketAutoResponseTimestamp(ws) ?? 0)) > STALE) ws.close(1001, "stale");
      else rival ??= ws;
    }
    if (rival) await this.match(rival, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async match(...pair) {
    // 部屋を作る待ち時間に、3人目と組まれないよう先に印をつける
    for (const ws of pair) ws.serializeAttachment({ ...ws.deserializeAttachment(), matched: true });
    const room = crypto.randomUUID();
    await this.env.ROOMS.getByName(room).create({ ranked: true });
    for (const ws of pair) {
      try { ws.send(JSON.stringify({ t: "match", room })); ws.close(1000, "matched"); } catch { /* 片方が消えたら、残った側は待ち直す */ }
    }
  }
}
