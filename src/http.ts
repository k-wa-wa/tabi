import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import type { Config } from "./config.ts";
import type { Room, RoomEvent, Rooms } from "./rooms.ts";
import { samePasscode, type Sessions } from "./sessions.ts";

const COOKIE = "tabi_sid";
const MAX_TEXT = 50_000;

const ASSETS: Record<string, [string, string]> = {
  "/app.js": ["public/app.js", "text/javascript"],
  "/style.css": ["public/style.css", "text/css"],
  "/manifest.webmanifest": ["public/manifest.webmanifest", "application/manifest+json"],
  "/icon-180.png": ["public/icon-180.png", "image/png"],
  "/icon-192.png": ["public/icon-192.png", "image/png"],
  "/icon-512.png": ["public/icon-512.png", "image/png"],
  "/vendor/marked.js": ["node_modules/marked/lib/marked.esm.js", "text/javascript"],
  "/vendor/purify.js": ["node_modules/dompurify/dist/purify.es.mjs", "text/javascript"],
};

export function createApp(cfg: Config, rooms: Rooms, sessions: Sessions): Hono {
  const app = new Hono();
  // 画像を外から読ませない。返答に仕込まれた画像 URL で旅行の内容が漏れるのを防ぐ。
  app.use(secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], imgSrc: ["'self'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] },
    referrerPolicy: "no-referrer",
    strictTransportSecurity: false,
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
  }));
  app.use("/api/*", bodyLimit({ maxSize: 256 * 1024 }));
  app.onError((e, c) => {
    console.error(e);
    return c.json({ error: "サーバーでエラーが起きました" }, 500);
  });

  const session = (c: Context) => sessions.get(getCookie(c, COOKIE));
  const update = async (c: Context, fn: Parameters<Sessions["update"]>[1]) => {
    const sid = await sessions.update(getCookie(c, COOKIE), fn);
    setCookie(c, COOKIE, sid, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 180 * 86400 });
  };
  const field = async (c: Context<any, any>, name: string, max: number): Promise<string | null> => {
    if (!c.req.header("content-type")?.startsWith("application/json")) return null;
    const v = ((await c.req.json().catch(() => null)) as Record<string, unknown> | null)?.[name];
    return typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null;
  };
  const member = (c: Context): { room: Room; name: string } | null => {
    const room = rooms.get(c.req.param("id") ?? "");
    const name = room && session(c)?.rooms[room.id];
    return room && name ? { room, name } : null;
  };

  app.get("/api/me", (c) => {
    const s = session(c);
    const mine = rooms.list().filter((r) => s?.host || s?.rooms[r.id]);
    return c.json({
      host: s?.host ?? false,
      aiReady: cfg.openrouterKey !== "",
      rooms: mine.map((r) => ({ id: r.id, name: r.name, members: r.members, joined: !!s?.rooms[r.id], invite: s?.host ? r.invite : undefined })),
    });
  });

  app.post("/api/host", async (c) => {
    const pass = await field(c, "passcode", 200);
    if (!pass || !samePasscode(pass, cfg.hostPasscode)) {
      await sleep(1000);
      return c.json({ error: "合言葉が違います" }, 403);
    }
    await update(c, (s) => { s.host = true; });
    return c.json({ ok: true });
  });

  app.post("/api/rooms", async (c) => {
    if (!session(c)?.host) return c.json({ error: "ルームを作れるのはホストだけです" }, 403);
    const name = await field(c, "name", 60);
    if (!name) return c.json({ error: "旅行の名前を 60 文字以内で入れてください" }, 400);
    const room = await rooms.create(name);
    return c.json({ id: room.id, invite: room.invite });
  });

  app.get("/api/invites/:invite", (c) => {
    const room = rooms.byInvite(c.req.param("invite"));
    if (!room) return c.json({ error: "この招待リンクは使えません" }, 404);
    return c.json({ id: room.id, name: room.name, members: room.members, joined: !!session(c)?.rooms[room.id] });
  });

  app.post("/api/invites/:invite/join", async (c) => {
    const room = rooms.byInvite(c.req.param("invite"));
    if (!room) return c.json({ error: "この招待リンクは使えません" }, 404);
    if (session(c)?.rooms[room.id]) return c.json({ id: room.id });
    const name = await field(c, "name", 20);
    if (!name) return c.json({ error: "名前を 20 文字以内で入れてください" }, 400);
    if (room.members.includes(name)) return c.json({ error: "同じ名前の人がすでにいます。別の名前にしてください" }, 409);
    await rooms.join(room, name);
    await update(c, (s) => { s.rooms[room.id] = name; });
    return c.json({ id: room.id });
  });

  app.post("/api/rooms/:id/items", async (c) => {
    const m = member(c);
    if (!m) return c.json({ error: "このルームに入っていません" }, 403);
    const kind = c.req.query("kind");
    if (kind !== "post" && kind !== "chat") return c.json({ error: "種類が不正です" }, 400);
    const text = await field(c, "text", MAX_TEXT);
    if (!text) return c.json({ error: `${MAX_TEXT.toLocaleString()} 文字以内で入れてください` }, 400);
    return c.json(await rooms.add(m.room, kind, m.name, text));
  });

  app.post("/api/rooms/:id/items/:item/retry", async (c) => {
    const m = member(c);
    if (!m) return c.json({ error: "このルームに入っていません" }, 403);
    return (await rooms.retry(m.room, c.req.param("item"))) ? c.json({ ok: true }) : c.json({ error: "再実行できません" }, 409);
  });

  app.get("/api/rooms/:id/events", (c) => {
    const m = member(c);
    if (!m) return c.json({ error: "このルームに入っていません" }, 403);
    const { room, name } = m;
    return streamSSE(c, async (stream) => {
      const queue: RoomEvent[] = [];
      let wake = () => {};
      const off = rooms.subscribe(room.id, (e) => { queue.push(e); wake(); });
      stream.onAbort(() => { off(); wake(); });
      try {
        await stream.writeSSE({
          data: JSON.stringify({
            type: "state", me: name, name: room.name, members: room.members, items: room.items,
            files: await rooms.files(room.id), aiReady: cfg.openrouterKey !== "",
            invite: session(c)?.host ? room.invite : undefined,
          }),
        });
        while (!stream.aborted) {
          const e = queue.shift();
          if (e) { await stream.writeSSE({ data: JSON.stringify(e) }); continue; }
          let timer: NodeJS.Timeout | undefined;
          const idle = await new Promise<boolean>((r) => { wake = () => r(false); timer = setTimeout(() => r(true), 20_000); });
          clearTimeout(timer);
          if (idle) await stream.writeSSE({ event: "ping", data: "" });
        }
      } finally {
        off();
      }
    });
  });

  app.all("/api/*", (c) => c.json({ error: "見つかりません" }, 404));
  const root = new URL("..", import.meta.url);
  for (const [path, [file, type]] of Object.entries(ASSETS)) {
    app.get(path, async (c) => c.body(await readFile(new URL(file, root)), 200, { "content-type": type, "cache-control": "no-cache" }));
  }
  const page = async (c: Context) => {
    c.header("cache-control", "no-cache");
    return c.html(await readFile(new URL("public/index.html", root), "utf8"));
  };
  app.get("/", page);
  app.get("/r/:id", page);
  app.get("/join/:invite", page);
  return app;
}
