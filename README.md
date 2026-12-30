# 電気イスゲーム

2人用の心理戦ブラウザゲーム。対戦は WebSocket の中継で始まり、つながりしだい WebRTC DataChannel に移る。シグナリングと中継は Cloudflare Workers と Durable Objects で行う。

## 開発

```sh
npm install
npm run dev   # http://localhost:8787 を通常とシークレットの2ウィンドウで開く
npm test
```

## デプロイ

```sh
npx wrangler login
npm run deploy   # https://denkichair.en-que.com
```

`en-que.com` のゾーンがあるアカウントで実行する。DNS と証明書は自動で作られる。
Claude Code のクラウド環境からは `npm run deploy:cloud`（理由は `scripts/deploy-cloud.mjs`）。

### TURN（公開前に設定を勧める）

設定しないと STUN だけになり、直接つながった対戦相手に互いの IP アドレスが見える。
なお TURN がなくても対戦はできる。直接つながるまで、またはつながらないときは、WebSocket で中継する。

Cloudflare ダッシュボードの Realtime で TURN キーを作って登録すると、通信は必ず中継を通るようになる。

```sh
npx wrangler secret put TURN_KEY_ID
npx wrangler secret put TURN_KEY_API_TOKEN
```

## 仕組み

- `src/lobby.js`: 待合室。先に待っている人と組ませる。
- `src/worker.js`: 部屋ごとの SDP/ICE と対戦データの中継、終わった試合の検算。
- `src/ranking.js`: 直近7日の勝利数。
- `public/game.js`: ルール。両者が同じイベント列から同じ状態を計算する。
- `public/net.js`: 接続と再接続。
- `public/main.js`: 同期、操作、描画。
- `public/fx.js`: 中盤からの演出。

電流を仕掛けるときは番号そのものではなく SHA-256 のハッシュを送り、着席後に番号とソルトを明かす。
座る側が通信を覗いても番号はわからず、仕掛けた側が後から変えることもできない。
手番のログは sessionStorage に残るので、再読み込みや回線の切り替えをしても続きから遊べる。

### ランキングの不正対策

2人から同じ対戦ログが届き、サーバーがルールとハッシュで検算できた試合だけを記録する。
友だちとの対戦（部屋コード）は数えない。
同じ相手からの勝ちは24時間で3回まで。ログインがないので、2台で示し合わせた不正までは防げない。
途中で消えた相手には30秒後（自分で退出した場合はすぐ）不戦勝になる。
