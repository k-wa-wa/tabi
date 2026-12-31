import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { createApp } from "../src/http.ts";
import { Rooms, type Item } from "../src/rooms.ts";
import { Sessions } from "../src/sessions.ts";

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "tabi-"));
  const cfg: Config = { port: 1, dataDir, hostPasscode: "pw", llmBaseUrl: "", llmApiKey: "k", searxngUrl: "", model: "m" };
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
  const app = createApp(cfg, rooms, new Sessions(dataDir));
  const call = async (path: string, body?: unknown, cookie = "") => {
    const res = await app.request(path, body === undefined ? { headers: { cookie } } :
      { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? cookie, json: await res.json() as any };
  };
  return { dataDir, rooms, call, maxActive: () => maxActive };
}

test("ルームを作れるのはホストだけで、投稿できるのは参加者だけ", async () => {
  const { call, rooms, maxActive } = await setup();
  assert.equal((await call("/api/rooms", { name: "沖縄" })).status, 403);
  assert.equal((await call("/api/host", { passcode: "x" })).status, 403);
  const host = (await call("/api/host", { passcode: "pw" })).cookie;
  const { id, invite } = (await call("/api/rooms", { name: "沖縄" }, host)).json;

  assert.equal((await call(`/api/rooms/${id}/items?kind=chat`, { text: "a" }, host)).status, 403);
  assert.equal((await call(`/api/invites/xxx/join`, { name: "A" })).status, 404);
  const guest = (await call(`/api/invites/${invite}/join`, { name: "A" })).cookie;
  assert.equal((await call(`/api/invites/${invite}/join`, { name: "A" })).status, 409);
  assert.equal((await call("/api/rooms", { name: "x" }, guest)).status, 403);
  assert.equal((await call("/api/me", undefined, guest)).json.rooms[0].invite, undefined);

  await Promise.all(["1", "2", "失敗して"].map((text) => call(`/api/rooms/${id}/items?kind=chat`, { text }, guest)));
  const items = rooms.get(id)!.items;
  while (items.some((i: Item) => i.status === "queued" || i.status === "running")) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(items.map((i) => i.status).sort(), ["done", "done", "failed"]);
  assert.equal(items.find((i) => i.status === "failed")!.error, "だめ");
  assert.equal(maxActive(), 1);
  assert.equal((await rooms.files(id))[0].name, "itinerary.md");
});

test("再起動で途中だった投稿は失敗として見える", async () => {
  const { dataDir, rooms } = await setup();
  const room = await rooms.create("x");
  room.items.push({ id: "a", kind: "chat", author: "A", text: "t", at: "", status: "running" });
  await rooms.join(room, "A");
  const again = new Rooms(dataDir, async () => "");
  await again.load();
  assert.equal(again.get(room.id)!.items[0].status, "failed");
});
