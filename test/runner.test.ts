import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Progress } from "../src/agent.ts";
import { runRemote } from "../src/runner.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");

async function setup(events: object[], status = 200) {
  const root = await mkdtemp(join(tmpdir(), "tabi-runner-"));
  const dir = join(root, "work");
  await mkdir(join(dir, "images"), { recursive: true });
  await writeFile(join(dir, "itinerary.md"), "前");
  await writeFile(join(dir, "old.md"), "消える");
  await writeFile(join(dir, "images/a.jpg"), "写真");
  await writeFile(join(root, "token"), "t\n");
  let got: any;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    got = { auth: req.headers.authorization, ...JSON.parse(body) };
    res.writeHead(status).end(events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const progress: Progress[] = [];
  const go = () => runRemote({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, tokenFile: join(root, "token") }, dir, "決まり", "質問", ["https://a.example/"], (p) => progress.push(p), AbortSignal.timeout(5000)).finally(() => server.close());
  return { root, dir, go, progress, got: () => got };
}

test("記録を渡し、直った Markdown だけを写しに戻す", async () => {
  const s = await setup([
    { type: "step", kind: "search", detail: 'site:a.example "兼六園" 時間' },
    { type: "text", step: 1, delta: "調べ" }, { type: "text", step: 5, delta: "開いて" }, { type: "text", step: 5, delta: "います" },
    { type: "done", reply: "[itinerary.md](file:///work/itinerary.md) に入れました。[公式](https://a.example/)", files: ["itinerary.md", "memo/店.md", "../evil.md", "/evil.md", ".hidden.md", "run.sh"].map((path) => ({ path, content: b64("後") })) },
  ]);
  assert.equal(await s.go(), "しおり に入れました。[公式](https://a.example/)");
  assert.equal(s.got().auth, "Bearer t");
  assert.deepEqual(s.got().sources, ["https://a.example/"]);
  assert.deepEqual(s.got().files.map((f: { path: string }) => f.path).sort(), ["images/a.jpg", "itinerary.md", "old.md"]);
  assert.deepEqual(s.progress, [{ activity: "検索中: 兼六園 時間" }, { text: "調べ" }, { text: "開いて" }, { text: "開いています" }]);
  assert.deepEqual((await readdir(s.dir)).sort(), ["images", "itinerary.md", "memo"]);
  assert.equal(await readFile(join(s.dir, "itinerary.md"), "utf8"), "後");
  assert.deepEqual((await readdir(s.root)).sort(), ["token", "work"]);
});

test("断られた・失敗した・途中で切れたときは、記録に触れず失敗にする", async () => {
  for (const [events, status, why] of [[[{ error: "混み合っている" }], 503, /503 混み合っている/], [[{ type: "error", error: "枠切れ" }], 200, /枠切れ/], [[{ type: "text", step: 1, delta: "あ" }], 200, /途中で切れた/]] as const) {
    const s = await setup([...events], status);
    await assert.rejects(s.go(), why);
    assert.equal(await readFile(join(s.dir, "itinerary.md"), "utf8"), "前");
  }
});
