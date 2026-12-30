// 対戦はまず WebSocket の中継で始め、裏で WebRTC がつながったら直接のやり取りに移る。
// 回線の都合で直接つながらない2人も、中継のまま最後まで遊べる。
// 経路が変わるときに順序が前後しても、main.js のログ位置の照合で補われる。
const CONNECT_TIMEOUT = 15000;
const BEAT = 4000;
const SILENT = 13000; // これだけ何も届かなければ、いなくなったとみなす
const FATAL = { 4000: "badtoken", 4001: "replaced", 4003: "full", 4004: "notfound", 4005: "ended" };
const wsUrl = (path) => `${location.origin.replace(/^http/, "ws")}/api/${path}`;

/** 待合室。相手が見つかるまで待ち、部屋の名前を渡して終わる */
export class Queue {
  // on: { found(room), fatal(reason) }
  constructor(player, on) {
    Object.assign(this, { player, on, retry: 0, closed: false });
    this.pinger = setInterval(() => this.ws.readyState === WebSocket.OPEN && this.ws.send("ping"), 15000);
    this.connect();
  }

  connect() {
    if (this.closed) return;
    const ws = (this.ws = new WebSocket(wsUrl(`match?player=${this.player}`)));
    ws.onopen = () => (this.retry = 0);
    ws.onmessage = ({ data }) => {
      if (data === "pong" || this.closed) return;
      this.close();
      this.on.found(JSON.parse(data).room);
    };
    ws.onclose = ({ code }) => {
      if (this.closed) return;
      if (code === 4001) { this.close(); return this.on.fatal("searching"); }
      this.timer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.retry++, 10000));
    };
  }

  close() {
    this.closed = true;
    clearInterval(this.pinger);
    clearTimeout(this.timer);
    this.ws.close();
  }
}

export class Link {
  // on: { welcome({slot, first}), status(name), open(), message(obj), fatal(reason) }
  // status: waiting | connecting | connected | peer-left | peer-gone | offline | blocked
  constructor(room, token, on) {
    Object.assign(this, { room, token, on, epoch: 0, retry: 0, closed: false, opened: false });
    this.onVisible = () => document.visibilityState === "visible" && this.beat();
    document.addEventListener("visibilitychange", this.onVisible);
    this.beater = setInterval(() => this.beat(), BEAT);
    this.connect();
  }

  connect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    const ws = (this.ws = new WebSocket(wsUrl(`rooms/${this.room}/ws?token=${this.token}`)));
    this.serverHeard = Date.now();
    ws.onmessage = ({ data }) => {
      if (ws !== this.ws) return;
      this.serverHeard = Date.now();
      if (data === "pong") return;
      this.handle(JSON.parse(data));
    };
    ws.onclose = ({ code }) => {
      if (this.closed || ws !== this.ws) return;
      if (FATAL[code]) {
        this.close();
        return this.on.fatal(FATAL[code]);
      }
      this.reconnect();
    };
  }

  reconnect() {
    if (!this.direct) this.on.status("offline");
    this.reconnectTimer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.retry++, 10000));
  }

  /** 生存確認。閉じたことが伝わらないまま切れた回線や、画面を閉じたスマホを見つける */
  beat() {
    if (this.closed) return;
    if (this.ws.readyState <= WebSocket.OPEN && Date.now() - this.serverHeard > SILENT) {
      const dead = this.ws;
      this.ws = null;
      dead.close();
      this.reconnect();
      return;
    }
    this.sendRaw("ping");
    if (!this.opened) return;
    this.send({ t: "beat" });
    if (!this.silent && Date.now() - this.peerHeard > SILENT) {
      this.silent = true;
      this.on.status("peer-left");
    }
  }

  handle(msg) {
    if (this.closed) return;
    if (msg.t === "welcome") {
      this.retry = 0;
      this.slot = msg.slot;
      this.on.welcome(msg);
      if (!this.direct) this.on.status("waiting");
    } else if (msg.t === "ready") {
      this.start(msg);
    } else if (msg.t === "relay" && msg.epoch === this.epoch) {
      this.hear(msg.data);
    } else if (msg.t === "signal" && msg.epoch === this.epoch) {
      this.rtc((pc) => this.signal(pc, msg.data));
    } else if (msg.t === "peer-left") {
      this.teardown();
      this.on.status(msg.gone ? "peer-gone" : "peer-left");
    }
  }

  /** 2人そろうたびに呼ばれる。互いの声が届いた時点で対戦を始め、WebRTC は待たない */
  start({ epoch, ice }) {
    this.teardown();
    this.epoch = epoch;
    this.on.status("connecting");
    this.connectTimer = setTimeout(() => this.on.status("blocked"), CONNECT_TIMEOUT);
    this.relay({ t: "beat" });
    if (window.RTCPeerConnection) this.startDirect(ice);
  }

  /** WebRTC の手順を届いた順に進める。処理中に pc が閉じると待ちが永久に終わらないので、
      対戦データとは別の列にし、列は pc ごとに使い捨てる */
  rtc(step) {
    const pc = this.pc;
    if (!pc) return;
    this.steps = this.steps.then(() => (pc === this.pc ? step(pc) : null)).catch((e) => console.warn("webrtc", e));
  }

  startDirect(ice) {
    this.steps = Promise.resolve();
    const pc = (this.pc = new RTCPeerConnection(ice));
    const dc = (this.dc = pc.createDataChannel("game", { negotiated: true, id: 0 }));
    pc.onicecandidate = ({ candidate }) => candidate && this.sendSignal({ candidate });
    pc.onconnectionstatechange = () => {
      // 途切れたら直接をやめて中継に戻る
      if (pc === this.pc && ["disconnected", "failed"].includes(pc.connectionState)) this.dropDirect();
    };
    dc.onclose = () => dc === this.dc && this.dropDirect();
    dc.onmessage = ({ data }) => {
      try { this.hear(JSON.parse(data)); } catch (e) { console.warn("bad message", e); }
    };
    if (this.slot === 0) this.rtc(async () => {
      await pc.setLocalDescription();
      this.sendSignal({ description: pc.localDescription });
    });
  }

  async signal(pc, { description, candidate }) {
    if (description) {
      await pc.setRemoteDescription(description);
      if (description.type === "offer") {
        await pc.setLocalDescription();
        this.sendSignal({ description: pc.localDescription });
      }
    } else if (candidate) {
      await pc.addIceCandidate(candidate);
    }
  }

  hear(msg) {
    if (this.closed || !msg || typeof msg !== "object") return;
    this.peerHeard = Date.now();
    if (!this.opened || this.silent) {
      clearTimeout(this.connectTimer);
      this.opened = true;
      this.silent = false;
      this.on.status("connected");
      this.on.open();
    }
    if (msg.t !== "beat") this.on.message(msg);
  }

  get direct() { return this.dc?.readyState === "open"; }

  send(msg) {
    if (!this.opened) return false;
    if (!this.direct) return this.relay(msg);
    this.dc.send(JSON.stringify(msg));
    return true;
  }

  relay(msg) { return this.sendWs({ t: "relay", epoch: this.epoch, data: msg }); }
  sendSignal(data) { return this.sendWs({ t: "signal", epoch: this.epoch, data }); }
  sendWs(msg) { return this.sendRaw(JSON.stringify(msg)); }
  sendRaw(text) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(text);
    return true;
  }

  /** 相手が不在ならサーバー側で無視され、相手が戻ったときに ready が届く */
  retryNow() {
    this.on.status("connecting");
    this.sendWs({ t: "restart", epoch: this.epoch });
  }

  dropDirect() {
    const pc = this.pc;
    this.pc = this.dc = null;
    pc?.close();
  }

  teardown() {
    clearTimeout(this.connectTimer);
    this.opened = this.silent = false;
    this.dropDirect();
  }

  close() {
    this.closed = true;
    clearInterval(this.beater);
    clearTimeout(this.reconnectTimer);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.teardown();
    this.ws?.close();
  }
}
