import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";

/** 一般画面と admin 画面に共通の守りと、静的ファイルの配信。 */
export function common(app: Hono, screen: string, maxBody = 0, large?: (c: Context) => boolean): void {
  // 画像を外から読ませない。返答に仕込まれた画像 URL で旅行の内容が漏れるのを防ぐ。
  app.use(secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], imgSrc: ["'self'", "blob:", "data:"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] },
    referrerPolicy: "no-referrer",
    strictTransportSecurity: false,
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
  }));
  // 大きな送信は、参加者の投稿だけに許す。誰でも呼べる口で受けると、メモリを使い切らせることができる。
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: "大きすぎます" }, 413) });
  const small = limit(16 * 1024);
  app.use("/api/*", (c, next) => (large?.(c) ? limit(maxBody)(c, next) : small(c, next)));
  app.onError((e, c) => {
    console.error(e);
    return c.json({ error: "サーバーでエラーが起きました" }, 500);
  });
  // dist/<screen> は npm run build が作る。無ければ動かしても画面が出ないので、起動時に失敗させる。
  const dir = new URL(`../dist/${screen}/`, import.meta.url);
  for (const file of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || file.name.endsWith(".html")) continue;
    const full = join(file.parentPath, file.name);
    const path = `/${relative(fileURLToPath(dir), full)}`;
    const type = TYPES[extname(file.name)];
    if (!type) throw new Error(`種類の分からないファイルがある: ${full}`);
    // assets/ の名前には中身のハッシュが入るので、ずっと使い回せる。
    const cache = path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    app.get(path, async (c) => c.body(new Uint8Array(await readFile(full)), 200, { "content-type": type, "cache-control": cache }));
  }
}

const TYPES: Record<string, string> = {
  ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json",
};

export async function page(c: Context, screen: string, base: string): Promise<Response> {
  c.header("cache-control", "no-cache");
  return c.html((await readFile(new URL(`../dist/${screen}/${screen}.html`, import.meta.url), "utf8")).replaceAll("/__BASE__", base));
}

/** JSON だけを受ける。別サイトのフォームからは送れない形にして、なりすまし送信を防ぐ。 */
export async function body(c: Context): Promise<Record<string, unknown>> {
  if (!c.req.header("content-type")?.startsWith("application/json")) return {};
  const v: unknown = await c.req.json().catch(() => null);
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

export function str(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null;
}
