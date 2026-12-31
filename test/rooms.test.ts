import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Hono } from "hono";
import { createAdminApp } from "../src/admin-app.ts";
import type { Config } from "../src/config.ts";
import { createPublicApp } from "../src/public-app.ts";
import { Rooms, type Item } from "../src/rooms.ts";
import { Admin, Sessions } from "../src/sessions.ts";

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "tabi-"));
  const cfg: Config = {
    port: 1, adminPort: 2, publicUrl: "https://x.example/tabi", basePath: "/tabi", dataDir,
    llmBaseUrl: "", llmTokenFile: "", models: ["m"], searxngUrl: "",
  };
  let active = 0;
  let maxActive = 0;
  const rooms = new Rooms(dataDir, async (dir, prompt) => {
    maxActive = Math.max(maxActive, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (prompt.includes("失敗して")) throw new Error("だめ");
    await writeFile(join(dir, "itinerary.md"), "# 旅");
    return "返答";
  });
  await rooms.load();
  const caller = (app: Hono, base: string) => async (path: string, body?: unknown, cookie = "") => {
    const res = await app.request(base + path, body === undefined ? { headers: { cookie } } :
      { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, type, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? cookie, json: type.includes("json") ? await res.json() as any : null };
  };
  return {
    dataDir, rooms, maxActive: () => maxActive,
    pub: caller(createPublicApp(cfg, rooms, new Sessions(dataDir)), "/tabi"),
    root: caller(createPublicApp(cfg, rooms, new Sessions(dataDir)), ""),
    adm: caller(createAdminApp(cfg, rooms, new Admin(dataDir)), ""),
  };
}

async function hosted() {
  const s = await setup();
  const host = (await s.adm("/api/setup", { passcode: "host-pass" })).cookie;
  const { id } = (await s.adm("/api/rooms", { name: "沖縄", passphrase: "Chura海" }, host)).json;
  const t = (await s.adm(`/api/rooms/${id}/ticket`, { hours: 1 }, host)).json;
  return { ...s, host, id, ticket: t.url.split("#")[1] as string, qr: t };
}

test("admin 画面は合言葉が要り、最初の設定は一度だけ", async () => {
  const { adm } = await setup();
  assert.equal((await adm("/api/rooms", { name: "x", passphrase: "abcd" })).status, 401);
  assert.equal((await adm("/api/login", { passcode: "" })).status, 403);
  assert.equal((await adm("/api/setup", { passcode: "short" })).status, 400);
  assert.equal((await adm("/api/setup", { passcode: "host-pass" })).status, 200);
  assert.equal((await adm("/api/setup", { passcode: "other-pass" })).status, 409);
  assert.equal((await adm("/api/login", { passcode: "other-pass" })).status, 403);
  const { cookie } = await adm("/api/login", { passcode: "host-pass" });
  assert.equal((await adm("/api/state", undefined, cookie)).json.authed, true);
  assert.equal((await adm("/api/state")).json.rooms, undefined);
});

test("一般画面から admin の操作はできず、置き場所の外は 404", async () => {
  const { pub, root, host } = await hosted();
  assert.equal((await pub("/api/rooms", { name: "x", passphrase: "abcd" }, host)).status, 404);
  assert.equal((await pub("/api/state", undefined, host)).status, 404);
  for (const p of ["/", "/api/me", "/admin", "/tabix"]) assert.equal((await root(p)).status, 404, p);
  for (const p of ["/tabi", "/tabi/", "/tabi/join", "/tabi/r/x"]) assert.match((await root(p)).type, /html/, p);
});

test("QR の一時トークンと合言葉の両方が揃うと入れる", async () => {
  const { pub, adm, host, id, ticket, qr, rooms } = await hosted();
  assert.match(qr.url, /^https:\/\/x\.example\/tabi\/join#/);
  assert.match(qr.svg, /<svg/);
  assert.deepEqual((await pub("/api/ticket", { ticket })).json, { joined: null });
  assert.equal((await pub("/api/join", { ticket: "x", passphrase: "Chura海", name: "A" })).status, 410);
  assert.equal((await pub("/api/join", { ticket, passphrase: "違う", name: "A" })).status, 403);
  const ok = await pub("/api/join", { ticket, passphrase: " ｃｈｕｒａ海 ", name: "A" });
  assert.equal(ok.json.id, id);
  assert.equal((await pub("/api/ticket", { ticket }, ok.cookie)).json.joined, id);

  await adm(`/api/rooms/${id}/ticket`, { hours: 24 }, host);
  assert.equal((await pub("/api/ticket", { ticket })).status, 410, "出し直すと古い QR は無効");
  rooms.get(id)!.ticket!.expiresAt = new Date(0).toISOString();
  assert.equal((await pub("/api/ticket", { ticket: rooms.get(id)!.ticket!.token })).status, 410, "期限切れ");
});

test("合言葉を 10 回間違えた QR は使えなくなる", async () => {
  const { rooms, id, ticket } = await hosted();
  const room = rooms.get(id)!;
  for (let i = 0; i < 10; i++) assert.equal(await rooms.checkPassphrase(room, "x"), false);
  assert.equal(rooms.byTicket(ticket), undefined);
});

test("参加者だけが投稿でき、同じルームは 1 件ずつ処理する", async () => {
  const { pub, id, ticket, rooms, maxActive } = await hosted();
  assert.equal((await pub(`/api/rooms/${id}/items`, { kind: "chat", text: "a" })).status, 403);
  const { cookie } = await pub("/api/join", { ticket, passphrase: "chura海", name: "A" });
  const jpeg = Buffer.from("ffd8ffe000", "hex").toString("base64");
  await Promise.all([{ text: "1" }, { text: "", image: jpeg }, { text: "失敗して" }].map((b) => pub(`/api/rooms/${id}/items`, { kind: "chat", ...b }, cookie)));
  assert.equal((await pub(`/api/rooms/${id}/items`, { kind: "post", text: "", image: "PHN2Zz4=" }, cookie)).status, 400);
  const items = rooms.get(id)!.items;
  while (items.some((i: Item) => i.status === "queued" || i.status === "running")) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(items.map((i) => i.status).sort(), ["done", "done", "failed"]);
  assert.equal(items.find((i) => i.status === "failed")!.error, "だめ");
  assert.equal(maxActive(), 1);
  const img = items.find((i) => i.image)!;
  assert.equal((await pub(`/api/rooms/${id}/items/${img.id}/image`, undefined, cookie)).type, "image/jpeg");
  assert.equal((await pub(`/api/rooms/${id}/items/${img.id}/image`)).status, 403);
});

test("再起動で途中だった投稿は失敗として見える", async () => {
  const { dataDir, rooms } = await setup();
  const room = await rooms.create("x", "abcd");
  room.items.push({ id: "a", kind: "chat", author: "A", text: "t", at: "", status: "running" });
  await rooms.join(room, "A");
  const again = new Rooms(dataDir, async () => "");
  await again.load();
  assert.equal(again.get(room.id)!.items[0].status, "failed");
});
