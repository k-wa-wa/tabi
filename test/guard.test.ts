import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { restore } from "../src/agent.ts";
import { checkTool, isPublicAddress } from "../src/guard.ts";

const base = await mkdtemp(join(tmpdir(), "tabi-"));
const dir = join(base, "trip");
await mkdir(dir);
await writeFile(join(base, "room.json"), "{}");
await symlink(base, join(dir, "link"));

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
    "http://localhost/", "http://2130706433/", "file:///etc/passwd", "https://1.1.1.1:8443/", "x"]) await ng("WebFetch", { url });
  await ok("WebFetch", { url: "https://1.1.1.1/" });
  assert.equal(isPublicAddress("fd00::1"), false);
});

test("巻き戻しは書きかけの記録だけを消し、処理中に届いた画像は残す", async () => {
  const d = await mkdtemp(join(tmpdir(), "tabi-"));
  const backup = await mkdtemp(join(tmpdir(), "tabi-"));
  await writeFile(join(d, "a.md"), "前");
  await cp(d, backup, { recursive: true });
  await writeFile(join(d, "half.md"), "書きかけ");
  await mkdir(join(d, "images"));
  await writeFile(join(d, "images/new.jpg"), "x");
  await restore(backup, d);
  assert.deepEqual((await readdir(d)).sort(), ["a.md", "images"]);
  assert.deepEqual(await readdir(join(d, "images")), ["new.jpg"]);
});
