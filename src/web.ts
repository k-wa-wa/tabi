import { readFile } from "node:fs/promises";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";

/** 一般画面と admin 画面に共通の守りと、静的ファイルの配信。 */
export function common(app: Hono, assets: Record<string, [string, string]>, maxBody: number): void {
  // 画像を外から読ませない。返答に仕込まれた画像 URL で旅行の内容が漏れるのを防ぐ。
  app.use(secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], imgSrc: ["'self'", "blob:", "data:"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] },
    referrerPolicy: "no-referrer",
    strictTransportSecurity: false,
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
  }));
  app.use("/api/*", bodyLimit({ maxSize: maxBody, onError: (c) => c.json({ error: "大きすぎます" }, 413) }));
  app.onError((e, c) => {
    console.error(e);
    return c.json({ error: "サーバーでエラーが起きました" }, 500);
  });
  for (const [path, [file, type]] of Object.entries(assets)) {
    app.get(path, async (c) => c.body(await asset(file), 200, { "content-type": type, "cache-control": "no-cache" }));
  }
}

const root = new URL("..", import.meta.url);
export const asset = async (file: string): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await readFile(new URL(file, root)));

export async function page(c: Context, file: string, base: string): Promise<Response> {
  c.header("cache-control", "no-cache");
  return c.html(new TextDecoder().decode(await asset(file)).replaceAll("__BASE__", base));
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
