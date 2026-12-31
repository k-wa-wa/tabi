import { setTimeout as sleep } from "node:timers/promises";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import type { Config } from "./config.ts";
import { LimitError, type Kind, type Room, type RoomEvent, type Rooms } from "./rooms.ts";
import { SESSION_DAYS, type Sessions } from "./sessions.ts";
import { body, common, page, str } from "./web.ts";

const COOKIE = "tabi_sid";
const MAX_TEXT = 50_000;
const MAX_IMAGE = 3 * 1024 * 1024;

const ASSETS: Record<string, [string, string]> = {
  "/app.js": ["public/app.js", "text/javascript"],
  "/boot.js": ["public/boot.js", "text/javascript"],
  "/lib.js": ["public/lib.js", "text/javascript"],
  "/style.css": ["public/style.css", "text/css"],
  "/manifest.webmanifest": ["public/manifest.webmanifest", "application/manifest+json"],
  "/icon-180.png": ["public/icon-180.png", "image/png"],
  "/icon-192.png": ["public/icon-192.png", "image/png"],
  "/icon-512.png": ["public/icon-512.png", "image/png"],
  "/vendor/marked.js": ["node_modules/marked/lib/marked.esm.js", "text/javascript"],
  "/vendor/purify.js": ["node_modules/dompurify/dist/purify.es.mjs", "text/javascript"],
};

/** 受信の遅い端末のために溜めるイベントの上限。超えたら切り、つなぎ直しで最新の状態を送る。 */
const MAX_QUEUE = 200;
/** 1 ルームで同時に開ける画面の数。 */
const MAX_WATCHERS = 100;

async function limited(c: Context, f: () => Promise<Response>): Promise<Response> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof LimitError) return c.json({ error: e.message }, 429);
    throw e;
  }
}

/** 途中経過は毎回全文を持つので、同じ投稿の古いものは捨てて新しいものだけ残す。 */
export function enqueue(queue: RoomEvent[], e: RoomEvent): void {
  if (e.type === "progress") {
    const i = queue.findIndex((q) => q.type === "progress" && q.id === e.id && (q.text === undefined) === (e.text === undefined));
    if (i >= 0) queue.splice(i, 1);
  }
  queue.push(e);
}

/** 参加者が使う画面。インターネットに公開されるので、ルームを作る操作はここに置かない。 */
export function createPublicApp(cfg: Config, rooms: Rooms, sessions: Sessions): Hono {
  const app = new Hono();
  common(app, ASSETS, Math.ceil(MAX_IMAGE * 1.4) + MAX_TEXT * 4);
  const secure = cfg.publicUrl.startsWith("https:");

  const mine = (c: Context) => sessions.get(getCookie(c, COOKIE));
  const member = (c: Context): { room: Room; name: string } | null => {
    const room = rooms.get(c.req.param("id") ?? "");
    const name = room && mine(c)[room.id];
    return room && name ? { room, name } : null;
  };
  const outsider = (c: Context) => c.json({ error: "このルームに入っていません" }, 403);
  const expired = (c: Context) => c.json({ error: "この QR コードは期限が切れています。ホストに新しいものをもらってください" }, 410);

  app.get("/api/me", (c) => {
    const s = mine(c);
    return c.json({ rooms: rooms.list().filter((r) => s[r.id]).map((r) => ({ id: r.id, name: r.name, members: r.members })) });
  });

  // 合言葉を確かめるまで、ルームの名前も参加者も見せない。
  app.post("/api/ticket", async (c) => {
    const room = rooms.byTicket(str((await body(c)).ticket, 100) ?? "");
    if (!room) return expired(c);
    return c.json({ joined: mine(c)[room.id] ? room.id : null });
  });

  app.post("/api/join", async (c) => {
    const b = await body(c);
    const room = rooms.byTicket(str(b.ticket, 100) ?? "");
    if (!room) return expired(c);
    const name = str(b.name, 20);
    if (!name) return c.json({ error: "名前を 20 文字以内で入れてください" }, 400);
    if (!(await rooms.checkPassphrase(room, str(b.passphrase, 100) ?? ""))) {
      await sleep(500);
      return c.json({ error: "合言葉が違います" }, 403);
    }
    await rooms.join(room, name);
    const sid = await sessions.enter(getCookie(c, COOKIE), room.id, name);
    setCookie(c, COOKIE, sid, { httpOnly: true, secure, sameSite: "Lax", path: cfg.basePath, maxAge: SESSION_DAYS * 86400 });
    return c.json({ id: room.id });
  });

  app.post("/api/rooms/:id/items", async (c) => {
    const m = member(c);
    if (!m) return outsider(c);
    const b = await body(c);
    if (b.kind !== "post" && b.kind !== "chat") return c.json({ error: "種類が不正です" }, 400);
    let jpeg: Buffer | undefined;
    if (b.image !== undefined) {
      jpeg = Buffer.from(typeof b.image === "string" ? b.image : "", "base64");
      if (jpeg.length > MAX_IMAGE || jpeg.subarray(0, 3).toString("hex") !== "ffd8ff") return c.json({ error: "この画像は送れません" }, 400);
    }
    const text = str(b.text, MAX_TEXT) ?? (jpeg && !b.text ? "（画像）" : null);
    if (!text) return c.json({ error: `${MAX_TEXT.toLocaleString()} 文字以内で入れてください` }, 400);
    return limited(c, async () => c.json(await rooms.add(m.room, b.kind as Kind, m.name, text, jpeg)));
  });

  app.get("/api/rooms/:id/items/:item/image", async (c) => {
    const m = member(c);
    if (!m) return outsider(c);
    const image = m.room.items.find((i) => i.id === c.req.param("item"))?.image;
    if (!image) return c.json({ error: "画像がありません" }, 404);
    return c.body(new Uint8Array(await rooms.image(m.room.id, image)), 200, { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" });
  });

  app.post("/api/rooms/:id/items/:item/retry", async (c) => {
    const m = member(c);
    if (!m) return outsider(c);
    await body(c);
    return limited(c, async () => (await rooms.retry(m.room, c.req.param("item"))) ? c.json({ ok: true }) : c.json({ error: "再実行できません" }, 409));
  });

  app.get("/api/rooms/:id/events", (c) => {
    const m = member(c);
    if (!m) return outsider(c);
    const { room, name } = m;
    const sid = getCookie(c, COOKIE);
    if (rooms.watchers(room.id) >= MAX_WATCHERS) return c.json({ error: "開いている画面が多すぎます" }, 429);
    return streamSSE(c, async (stream) => {
      const queue: RoomEvent[] = [];
      let wake = () => {};
      const off = rooms.subscribe(room.id, (e) => {
        enqueue(queue, e);
        if (queue.length > MAX_QUEUE) { off(); queue.length = 0; stream.abort(); }
        wake();
      });
      stream.onAbort(() => { off(); wake(); });
      try {
        await stream.writeSSE({
          data: JSON.stringify({ type: "state", me: name, name: room.name, members: room.members, items: room.items, files: await rooms.files(room.id) }),
        });
        // 開いたままでも、参加の期限が切れたら止める。
        while (!stream.aborted && sessions.get(sid)[room.id]) {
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
  const index = (c: Context) => page(c, "public/index.html", cfg.basePath);
  app.get("/", index);
  app.get("/join", index);
  app.get("/r/:id", index);

  const root = new Hono({ strict: false });
  root.get("/healthz", (c) => c.text("ok"));
  root.route(cfg.basePath, app);
  return root;
}
