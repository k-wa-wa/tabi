import { setTimeout as sleep } from "node:timers/promises";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import QRCode from "qrcode";
import type { Config } from "./config.ts";
import type { Rooms } from "./rooms.ts";
import { ADMIN_SESSION_DAYS, type Admin } from "./sessions.ts";
import { body, common, page, str } from "./web.ts";

const COOKIE = "tabi_admin";
const ASSETS: Record<string, [string, string]> = {
  "/admin.js": ["public/admin.js", "text/javascript"],
  "/lib.js": ["public/lib.js", "text/javascript"],
  "/style.css": ["public/style.css", "text/css"],
  "/icon-192.png": ["public/icon-192.png", "image/png"],
};

/** ホストだけが使う画面。別のポートで待ち受け、LAN と Tailscale からだけ届くようにする。 */
export function createAdminApp(cfg: Config, rooms: Rooms, admin: Admin): Hono {
  const app = new Hono();
  common(app, ASSETS, 16 * 1024);
  const authed = (c: Context) => admin.has(getCookie(c, COOKIE));
  const open = (c: Context, sid: string) => {
    setCookie(c, COOKIE, sid, { httpOnly: true, secure: cfg.publicUrl.startsWith("https:"), sameSite: "Strict", path: "/", maxAge: ADMIN_SESSION_DAYS * 86400 });
    return c.json({ ok: true });
  };

  app.get("/healthz", (c) => c.text("ok"));
  app.get("/api/state", (c) => {
    if (!authed(c)) return c.json({ configured: admin.configured, authed: false });
    return c.json({
      configured: true,
      authed: true,
      rooms: rooms.list().map((r) => ({ id: r.id, name: r.name, passphrase: r.passphrase, members: r.members, items: r.items.length })),
    });
  });

  app.post("/api/setup", async (c) => {
    const pass = str((await body(c)).passcode, 200);
    if (!pass || pass.length < 8) return c.json({ error: "8 文字以上にしてください" }, 400);
    const sid = await admin.setup(pass);
    return sid ? open(c, sid) : c.json({ error: "合言葉はすでに決まっています" }, 409);
  });

  app.post("/api/login", async (c) => {
    const sid = await admin.login(str((await body(c)).passcode, 200) ?? "");
    if (sid) return open(c, sid);
    await sleep(1000);
    return c.json({ error: "合言葉が違います" }, 403);
  });

  app.use("/api/rooms/*", async (c, next) => (authed(c) ? next() : c.json({ error: "ログインしてください" }, 401)));
  app.post("/api/rooms", async (c) => {
    const b = await body(c);
    const name = str(b.name, 60);
    const passphrase = str(b.passphrase, 100);
    if (!name) return c.json({ error: "旅行の名前を 60 文字以内で入れてください" }, 400);
    if (!passphrase || passphrase.length < 4) return c.json({ error: "合言葉は 4 文字以上にしてください" }, 400);
    return c.json({ id: (await rooms.create(name, passphrase)).id });
  });

  app.post("/api/rooms/:id/ticket", async (c) => {
    const room = rooms.get(c.req.param("id"));
    if (!room) return c.json({ error: "ルームがありません" }, 404);
    const { hours } = await body(c);
    if (hours !== 1 && hours !== 24) return c.json({ error: "有効期間が不正です" }, 400);
    const ticket = await rooms.issueTicket(room, hours);
    // トークンは # の後ろに置く。サーバーや Cloudflare のログに残さないためである。
    const url = `${cfg.publicUrl}/join#${ticket.token}`;
    return c.json({ url, expiresAt: ticket.expiresAt, svg: await QRCode.toString(url, { type: "svg", errorCorrectionLevel: "M", margin: 2 }) });
  });

  app.all("/api/*", (c) => c.json({ error: "見つかりません" }, 404));
  app.get("/", (c) => page(c, "public/admin.html", ""));
  return app;
}
