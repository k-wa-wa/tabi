import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Hono } from "hono";
import { createAdminApp } from "../src/admin-app.ts";
import type { Config } from "../src/config.ts";
import { createPublicApp, enqueue } from "../src/public-app.ts";
import { Rooms, type Item, type Room, type RoomEvent } from "../src/rooms.ts";
import { Admin, Sessions } from "../src/sessions.ts";

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "tabi-"));
  const cfg: Config = {
    port: 1, adminPort: 2, publicUrl: "https://x.example/tabi", basePath: "/tabi", dataDir,
    llmBaseUrl: "", llmTokenFile: "", models: ["m"], searxngUrl: "",
  };
  let active = 0;
  let maxActive = 0;
  const rooms = new Rooms(dataDir, async ({ prompt, stage }) => {
    maxActive = Math.max(maxActive, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    const dir = await stage();
    const image = /画像が付いている: (\S+)/.exec(prompt)?.[1];
    if (image) await access(join(dir, image));
    if (prompt.includes("失敗して")) {
      await writeFile(join(dir, "half.md"), "書きかけ");
      throw new Error("だめ");
    }
    if (prompt.includes("切り替えて")) {
      await writeFile(join(dir, "half.md"), "書きかけ");
      await writeFile(join(await stage(), "second.md"), "2 番目");
      return "返答";
    }
    await writeFile(join(dir, "itinerary.md"), "# 旅");
    return "返答";
  });
  await rooms.load();
  const caller = (app: Hono, base: string) => async (path: string, body?: unknown, cookie = "") => {
    const res = await app.request(base + path, body === undefined ? { headers: { cookie } } :
      { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    const type = res.headers.get("content-type") ?? "";
    return { res, status: res.status, type, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? cookie, json: type.includes("json") ? await res.json() as any : null };
  };
  const sessions = new Sessions(dataDir);
  return {
    dataDir, rooms, sessions, maxActive: () => maxActive,
    pub: caller(createPublicApp(cfg, rooms, sessions), "/tabi"),
    root: caller(createPublicApp(cfg, rooms, new Sessions(dataDir)), ""),
    adm: caller(createAdminApp(cfg, rooms, sessions, new Admin(dataDir)), ""),
  };
}

async function hosted() {
  const s = await setup();
  const host = (await s.adm("/api/setup", { passcode: "host-pass" })).cookie;
  const { id } = (await s.adm("/api/rooms", { name: "沖縄", passphrase: "Chura海" }, host)).json;
  const t = (await s.adm(`/api/rooms/${id}/ticket`, {}, host)).json;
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
  assert.deepEqual((await pub("/api/ticket", { ticket })).json, { joined: null, name: "" });
  assert.equal((await pub("/api/join", { ticket: "x", passphrase: "Chura海", name: "A" })).status, 410);
  assert.equal((await pub("/api/join", { ticket, passphrase: "違う", name: "A" })).status, 403);
  const ok = await pub("/api/join", { ticket, passphrase: " ｃｈｕｒａ海 ", name: "A" });
  const same = { ticket, passphrase: "chura海", name: "A" };
  const taken = await pub("/api/join", same);
  assert.deepEqual([taken.json, taken.cookie], [{ taken: true }, ""], "同じ名前は確かめるまで入れない");
  assert.equal((await pub("/api/join", { ...same, again: true })).status, 200);
  assert.equal(ok.json.id, id);
  assert.equal((await pub("/api/ticket", { ticket }, ok.cookie)).json.joined, id);

  assert.equal((await adm(`/api/rooms/${id}/ticket`, {}, host)).json.url, qr.url, "使えるうちは同じ QR を見せる");
  await adm(`/api/rooms/${id}/ticket`, { renew: true }, host);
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
  assert.equal((await pub(`/api/rooms/${id}/items`, { text: "a" })).status, 403);
  const { cookie } = await pub("/api/join", { ticket, passphrase: "chura海", name: "A" });
  const jpeg = Buffer.from("ffd8ffe000", "hex").toString("base64");
  await Promise.all([{ text: "1" }, { text: "", image: jpeg }, { text: "失敗して" }].map((b) => pub(`/api/rooms/${id}/items`, b, cookie)));
  assert.equal((await pub(`/api/rooms/${id}/items`, { text: "", image: "PHN2Zz4=" }, cookie)).status, 400);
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
  room.items.push({ id: "a", author: "A", text: "t", at: "", status: "running" });
  await rooms.join(room, "A");
  const again = new Rooms(dataDir, async () => "");
  await again.load();
  assert.equal(again.get(room.id)!.items[0].status, "failed");
});

const settle = async (room: Room) => {
  while (room.items.some((i) => i.status === "queued" || i.status === "running")) await new Promise((r) => setTimeout(r, 5));
};

test("失敗した回の書きかけは残らず、成功した写しだけが記録になる", async () => {
  const { rooms, dataDir } = await setup();
  const room = await rooms.create("x", "abcd");
  await rooms.join(room, "A");
  const jpeg = Buffer.from("ffd8ff", "hex");
  // status は写しを消す前に変わる。消した後に出る files の通知を 3 件分待つ。
  let left = 3;
  const cleaned = new Promise<void>((r) => rooms.subscribe(room.id, (e) => { if (e.type === "files" && --left === 0) r(); }));
  await rooms.add(room, "A", "予約", jpeg);
  await rooms.add(room, "A", "失敗して");
  await rooms.add(room, "A", "切り替えて");
  await cleaned;
  assert.deepEqual((await rooms.files(room.id)).map((f) => f.name), ["itinerary.md", "second.md"]);
  assert.deepEqual((await readdir(join(dataDir, "rooms", room.id))).sort(), ["images", "room.json", "trip"]);
  assert.deepEqual((await readdir(join(dataDir, "rooms", room.id, "trip"))).sort(), ["itinerary.md", "second.md"]);
});

test("入れ替えや作成の途中で落ちても、次の起動で記録が戻る", async () => {
  const { rooms, dataDir } = await setup();
  const room = await rooms.create("x", "abcd");
  await rooms.join(room, "A");
  await rooms.add(room, "A", "a");
  await settle(room);
  await new Promise((r) => setTimeout(r, 50));
  const dir = join(dataDir, "rooms", room.id);
  await rename(join(dir, "trip"), join(dir, "trip.old"));
  await mkdir(join(dir, "work-zzz"));
  await mkdir(join(dataDir, "rooms", "half", "trip"), { recursive: true });
  const again = new Rooms(dataDir, async () => "");
  await again.load();
  assert.deepEqual(again.list().map((r) => r.id), [room.id]);
  assert.equal((await again.files(room.id))[0].body, "# 旅");
  assert.deepEqual((await readdir(dir)).sort(), ["room.json", "trip"]);
});

test("1 日の上限は、同時の画像投稿でも再実行でも超えない", async () => {
  const { rooms } = await setup();
  const room = await rooms.create("x", "abcd");
  await rooms.join(room, "A");
  room.runs = Array.from({ length: 198 }, () => Date.now());
  const jpeg = Buffer.from("ffd8ff", "hex");
  const got = await Promise.allSettled([1, 2, 3, 4].map(() => rooms.add(room, "A", "失敗して", jpeg)));
  assert.equal(got.filter((r) => r.status === "fulfilled").length, 2);
  await settle(room);
  await assert.rejects(rooms.retry(room, room.items[0].id), /上限/);
  assert.equal(room.items[0].status, "failed");
});

test("セッションはサーバー側でも期限が切れる", async () => {
  const { pub, ticket, dataDir } = await hosted();
  const { cookie } = await pub("/api/join", { ticket, passphrase: "chura海", name: "A" });
  const path = join(dataDir, "sessions.json");
  const all = JSON.parse(await readFile(path, "utf8"));
  const sid = cookie.split("=")[1];
  assert.equal(Object.keys(all).length, 1);
  const s = new Sessions(dataDir);
  await s.load();
  assert.equal(Object.keys(s.get(sid)).length, 1);
  all[sid].expires = Date.now() - 1;
  await writeFile(path, JSON.stringify(all));
  await s.load();
  assert.deepEqual(s.get(sid), {});
});

test("開くたびにログインの期限が延び、次の旅行では前の名前が入る", async () => {
  const { pub, ticket, dataDir, rooms, sessions } = await hosted();
  const { cookie } = await pub("/api/join", { ticket, passphrase: "chura海", name: "花子" });
  const path = join(dataDir, "sessions.json");
  const all = JSON.parse(await readFile(path, "utf8"));
  const sid = cookie.split("=")[1];
  const soon = Date.now() + 86400_000;
  all[sid].expires = soon;
  await writeFile(path, JSON.stringify(all));
  await sessions.load();
  await pub("/api/me", undefined, cookie);
  assert.ok(JSON.parse(await readFile(path, "utf8"))[sid].expires > soon + 390 * 86400_000);
  assert.equal(await sessions.renew(sid), false, "続けて開いても書き直さない");
  assert.equal(await sessions.renew("x"), false);

  const next = await rooms.create("次の旅行", "chura海");
  const { token } = await rooms.ticket(next, true);
  assert.deepEqual((await pub("/api/ticket", { ticket: token }, cookie)).json, { joined: null, name: "花子" });
});

test("外した参加者は投稿できず、溜めた投稿も処理されず、前の QR では戻れない", async () => {
  const { pub, adm, host, id, ticket, rooms } = await hosted();
  const a = (await pub("/api/join", { ticket, passphrase: "chura海", name: "A" })).cookie;
  const b = (await pub("/api/join", { ticket, passphrase: "chura海", name: "B" })).cookie;
  for (const text of ["1", "2", "3"]) await pub(`/api/rooms/${id}/items`, { text }, b);
  const events = await pub(`/api/rooms/${id}/events`, undefined, b);
  assert.equal((await adm(`/api/rooms/${id}/remove`, { name: "B" })).status, 401);
  assert.equal((await adm(`/api/rooms/${id}/remove`, { name: "B" }, host)).status, 200);
  await events.res.text(); // 開いていた画面も切れる。切れなければここで止まる。
  assert.equal((await pub(`/api/rooms/${id}/items`, { text: "x" }, b)).status, 403);
  assert.equal((await pub(`/api/rooms/${id}/items`, { text: "残った人" }, a)).status, 200);
  assert.equal((await pub("/api/join", { ticket, passphrase: "chura海", name: "B" })).status, 410);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(rooms.get(id)!.items.slice(-2).map((i) => i.status), ["failed", "done"]);
});

test("大きな送信は、参加者の投稿だけが受け付ける", async () => {
  const { pub, id, ticket } = await hosted();
  const big = { ticket, text: "あ".repeat(20_000) };
  for (const p of ["/api/ticket", "/api/join", `/api/rooms/${id}/items`]) assert.equal((await pub(p, big)).status, 413, p);
  const { cookie } = await pub("/api/join", { ticket, passphrase: "chura海", name: "A" });
  assert.equal((await pub(`/api/rooms/${id}/items`, big, cookie)).status, 200);
});

test("溜まった途中経過は最新だけが残る", () => {
  const q: RoomEvent[] = [];
  for (const e of [{ activity: "検索" }, { text: "あ" }, { text: "あい" }]) enqueue(q, { type: "progress", id: "1", ...e });
  enqueue(q, { type: "progress", id: "2", text: "別" });
  assert.deepEqual(q.map((e) => (e.type === "progress" ? e.activity ?? e.text : "")), ["検索", "あい", "別"]);
});

test("受信の止まった端末は切り、接続数にも上限がある", async () => {
  const { pub, ticket, id, rooms } = await hosted();
  const { cookie } = await pub("/api/join", { ticket, passphrase: "chura海", name: "A" });
  const offs = Array.from({ length: 100 }, () => rooms.subscribe(id, () => {}));
  assert.equal((await pub(`/api/rooms/${id}/events`, undefined, cookie)).status, 429);
  for (const off of offs) off();
  assert.equal(rooms.watchers(id), 0);
});

test("画面を開いている間は更新が届き、参加の期限が切れたら止まる", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tabi-"));
  const rooms = new Rooms(dataDir, async () => "返答");
  await rooms.load();
  const room = await rooms.create("x", "abcd");
  await rooms.join(room, "A");
  await rooms.join(room, "A");
  let live = true;
  const sessions = { get: () => (live ? { [room.id]: "A" } : {}) } as unknown as Sessions;
  const app = createPublicApp({ publicUrl: "https://x.example/tabi", basePath: "/tabi" } as Config, rooms, sessions);
  const res = await app.request(`/tabi/api/rooms/${room.id}/events`);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value!, /"type":"state"/);
  await rooms.join(room, "B");
  let got = "";
  while (!got.includes('"members":["A","B"]')) got += (await reader.read()).value;
  live = false;
  await rooms.join(room, "C");
  while (!(await reader.read()).done);
  assert.equal(rooms.watchers(room.id), 0);
});
