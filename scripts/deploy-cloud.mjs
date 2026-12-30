// Claude Code のクラウド環境からデプロイするためのもの。手元の PC では `npm run deploy` を使う。
// 環境のプロキシが Authorization を書き換えるため、一時トークンを使う静的アセットのアップロードだけが通らない。
// そこで public/ の中身を Worker に同梱して送る。次に `npm run deploy` すれば、普通の配信に戻る。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { extname } from "node:path";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".png": "image/png",
};
const files = {};
for (const f of readdirSync("public")) {
  const type = TYPES[extname(f)];
  if (!type) throw new Error(`Content-Type が未定義: ${f}`);
  const body = readFileSync(`public/${f}`);
  files[f === "index.html" ? "/" : `/${f}`] = [type, `"${createHash("sha256").update(body).digest("hex").slice(0, 20)}"`, body.toString("base64")];
}

const dir = ".wrangler/cloud";
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/entry.js`, `import app from "../../src/worker.js";
export * from "../../src/worker.js";
const FILES = ${JSON.stringify(files)};
const ASSETS = { fetch(req) {
  const path = new URL(req.url).pathname;
  if (!Object.hasOwn(FILES, path)) return new Response("not found", { status: 404 });
  const [type, etag, body] = FILES[path];
  const headers = { "Content-Type": type, ETag: etag, "Cache-Control": "public, max-age=0, must-revalidate" };
  if (req.headers.get("If-None-Match")?.replace("W/", "") === etag) return new Response(null, { status: 304, headers });
  return new Response(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)), { headers });
} };
export default { fetch(req, env, ctx) {
  const path = new URL(req.url).pathname;
  return path === "/" || path.startsWith("/api/") ? app.fetch(req, { ...env, ASSETS }, ctx) : ASSETS.fetch(req);
} };
`);
const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
delete config.assets;
delete config.$schema;
config.main = "entry.js";
writeFileSync(`${dir}/wrangler.json`, JSON.stringify(config));
execFileSync("npx", ["wrangler", "deploy", "--config", `${dir}/wrangler.json`, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { CLOUDFLARE_API_TOKEN: "proxy-injected", ...process.env },
});
