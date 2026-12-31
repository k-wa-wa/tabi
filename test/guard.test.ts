import assert from "node:assert/strict";
import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkTool, checkUrl, KnownUrls, isPublicAddress } from "../src/guard.ts";
import { decode, toText } from "../src/page-text.ts";
import { extract, pick, read } from "../src/research.ts";

const base = await mkdtemp(join(tmpdir(), "tabi-"));
const dir = join(base, "trip");
await mkdir(dir);
await writeFile(join(base, "room.json"), "{}");
await symlink(base, join(dir, "link"));

const urls = new KnownUrls();
const ok = async (t: string, i: unknown) => assert.equal(await checkTool(dir, t, i), null, JSON.stringify(i));
const ng = async (t: string, i: unknown) => assert.notEqual(await checkTool(dir, t, i), null, JSON.stringify(i));

test("ルームの中のファイルだけ触れる", async () => {
  await ok("Write", { file_path: join(dir, "itinerary.md") });
  await ok("Read", { file_path: "sub/new.md" });
  await ng("Read", { file_path: "../room.json" });
  await ng("Read", { file_path: "/etc/passwd" });
  await ng("Read", { file_path: join(dir, "link/room.json") });
  await ng("Write", { file_path: join(dir, "link/x.md") });
  await ng("Write", { file_path: join(dir, "x.sh") });
  await ng("Read", {});
  await ng("Glob", { pattern: "/etc/*" });
  await ng("Grep", { pattern: "a", path: ".." });
  await ok("Grep", { pattern: "a" });
  await ng("Bash", { command: "ls" });
});

test("内部ネットワークの URL は開けない", async () => {
  for (const url of ["http://127.0.0.1/", "http://192.168.5.1/", "http://10.20.1.1/", "http://[::1]/", "http://[::ffff:10.0.0.1]/",
    "http://localhost/", "http://2130706433/", "file:///etc/passwd", "https://1.1.1.1:8443/", "x"]) {
    urls.add(url);
    assert.notEqual(await checkUrl(url, urls), null, url);
  }
  urls.add("https://1.1.1.1/");
  assert.equal(await checkUrl("https://1.1.1.1/", urls), null);
  assert.notEqual(await checkUrl("https://1.0.0.1/", urls), null);
  assert.equal(isPublicAddress("fd00::1"), false);
});

test("投稿と検索結果にある URL だけ開ける", () => {
  const k = new KnownUrls();
  k.add("ここ→https://a.example/x?id=1を見て。(https://b.example/y) https://ja.example/wiki/京都、http://c.example/z.");
  for (const u of ["https://a.example/x?id=1", "https://b.example/y", "https://ja.example/wiki/京都", "https://c.example/z", "https://c.example/z#top"]) assert.ok(k.has(u), u);
  for (const u of ["https://a.example/", "https://a.example/x?id=1&d=himitsu", "https://evil.example/", "x"]) assert.ok(!k.has(u), u);
});

test("公開のページから内部へ転送されても読まない", async (t) => {
  const k = new KnownUrls();
  k.add("https://1.1.1.1/a");
  const opened: string[] = [];
  t.mock.method(globalThis, "fetch", async (u: string) => {
    opened.push(String(u));
    return new Response(null, { status: 302, headers: { location: "http://10.0.0.1/secret" } });
  });
  assert.match(await read("https://1.1.1.1/a", 0, k), /内部ネットワーク/);
  assert.deepEqual(opened, ["https://1.1.1.1/a"]);
});

test("古い文字コードと構造化データを読める", () => {
  const sjis = Buffer.concat([Buffer.from('<meta charset="Shift_JIS"><p>'), Buffer.from("93fa967b", "hex"), Buffer.from("</p>")]);
  assert.match(toText(decode(sjis, "text/html"), "text/html"), /日本/);
  assert.match(toText('<title>店</title><script type="application/ld+json">{"openingHours":"Mo 11:00"}</script><div id="root"></div>', "text/html"), /店[\s\S]*11:00/);
});

test("検索と同時に開くページは、サイトが偏らず、一度開いたものを選ばない", () => {
  const hit = (url: string) => ({ title: "", url });
  const opened = new Set<string>();
  const results = [[hit("https://a.jp/1"), hit("https://a.jp/2"), hit("https://c.jp/")], [hit("https://a.jp/1"), hit("https://b.jp/")]];
  assert.deepEqual(pick(results, opened), ["https://a.jp/1", "https://b.jp/", "https://c.jp/"]);
  assert.deepEqual(pick(results, opened), ["https://a.jp/2"]);
});

test("わざと重く作ったページは、時間かメモリの上限で諦め、本体を止めない", async () => {
  const pages = ["<title".repeat(200_000), `<table>${"<tr><td rowspan=9000 colspan=9000>a</td></tr>".repeat(9)}</table>`];
  let last = Date.now();
  let gap = 0;
  const beat = setInterval(() => { gap = Math.max(gap, Date.now() - last); last = Date.now(); }, 20);
  const results = await Promise.allSettled(pages.map((p) => extract(Buffer.from(p), "text/html")));
  clearInterval(beat);
  assert.deepEqual(results.map((r) => r.status), ["rejected", "rejected"]);
  assert.ok(gap < 1000, `本体が ${gap}ms 止まった`);
  assert.equal(await extract(Buffer.from("<title>宿</title><p>大人 900円</p>"), "text/html"), "宿\n\n大人 900円");
});
