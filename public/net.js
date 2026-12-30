// WebSocket(シグナリング) と WebRTC DataChannel(対戦) をまとめ、切れたら張り直す。
const CONNECT_TIMEOUT = 12000;
const MAX_FAILS = 3;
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
    Object.assign(this, { room, token, on, epoch: 0, fails: 0, retry: 0, closed: false });
    this.queue = Promise.resolve();
    this.onVisible = () => {
      if (document.visibilityState === "visible" && this.ws?.readyState === WebSocket.CLOSED) this.connect();
    };
    document.addEventListener("visibilitychange", this.onVisible);
    this.pinger = setInterval(() => this.ws?.readyState === WebSocket.OPEN && this.ws.send("ping"), 30000);
    this.connect();
  }

  connect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    const ws = new WebSocket(wsUrl(`rooms/${this.room}/ws?token=${this.token}`));
    this.ws = ws;
    ws.onmessage = ({ data }) => {
      if (data === "pong" || ws !== this.ws) return;
      const msg = JSON.parse(data);
      this.queue = this.queue.then(() => this.handle(msg)).catch((e) => console.error("signaling", e));
    };
    ws.onclose = ({ code }) => {
      if (this.closed || ws !== this.ws) return;
      if (FATAL[code]) {
        this.close();
        return this.on.fatal(FATAL[code]);
      }
      if (this.dc?.readyState !== "open") this.on.status("offline");
      this.reconnectTimer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.retry++, 10000));
    };
  }

  async handle(msg) {
    if (this.closed) return;
    if (msg.t === "welcome") {
      this.retry = 0;
      this.slot = msg.slot;
      this.on.welcome(msg);
      if (this.dc?.readyState !== "open") this.on.status("waiting");
    } else if (msg.t === "ready") {
      await this.start(msg);
    } else if (msg.t === "signal" && msg.epoch === this.epoch) {
      await this.signal(msg.data);
    } else if (msg.t === "peer-left") {
      this.teardown();
      this.on.status(msg.gone ? "peer-gone" : "peer-left");
    }
  }

  async start({ epoch, ice }) {
    this.teardown();
    this.epoch = epoch;
    this.on.status("connecting");
    const pc = (this.pc = new RTCPeerConnection(ice));
    const dc = (this.dc = pc.createDataChannel("game", { negotiated: true, id: 0 }));

    this.connectTimer = setTimeout(() => {
      if (++this.fails >= MAX_FAILS) return this.on.status("blocked");
      if (this.slot === 0) this.restart();
    }, CONNECT_TIMEOUT);

    pc.onicecandidate = ({ candidate }) => candidate && this.sendSignal({ candidate });
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc || !this.wasOpen) return;
      clearTimeout(this.dropTimer);
      if (pc.connectionState === "failed") this.lost();
      if (pc.connectionState === "disconnected") this.dropTimer = setTimeout(() => this.lost(), 4000);
    };
    dc.onopen = () => {
      clearTimeout(this.connectTimer);
      this.fails = 0;
      this.wasOpen = true;
      this.on.status("connected");
      this.on.open();
    };
    dc.onclose = () => pc === this.pc && this.wasOpen && this.lost();
    dc.onmessage = ({ data }) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg && typeof msg === "object") this.on.message(msg);
    };

    if (this.slot === 0) {
      await pc.setLocalDescription();
      this.sendSignal({ description: pc.localDescription });
    }
  }

  async signal({ description, candidate }) {
    if (description) {
      await this.pc.setRemoteDescription(description);
      if (description.type === "offer") {
        await this.pc.setLocalDescription();
        this.sendSignal({ description: this.pc.localDescription });
      }
    } else if (candidate) {
      await this.pc.addIceCandidate(candidate);
    }
  }

  sendSignal(data) { this.sendWs({ t: "signal", epoch: this.epoch, data }); }
  sendWs(msg) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg)); }

  lost() {
    this.teardown();
    this.on.status("connecting");
    this.restart();
  }

  /** 相手が不在ならサーバー側で無視され、相手が戻ったときに ready が届く */
  restart() { this.sendWs({ t: "restart", epoch: this.epoch }); }

  retryNow() {
    this.fails = 0;
    this.on.status("connecting");
    this.restart();
  }

  send(msg) {
    if (this.dc?.readyState !== "open") return false;
    this.dc.send(JSON.stringify(msg));
    return true;
  }

  teardown() {
    clearTimeout(this.connectTimer);
    clearTimeout(this.dropTimer);
    this.wasOpen = false;
    const pc = this.pc;
    this.pc = this.dc = null;
    pc?.close();
  }

  close() {
    this.closed = true;
    clearInterval(this.pinger);
    clearTimeout(this.reconnectTimer);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.teardown();
    this.ws?.close();
  }
}
