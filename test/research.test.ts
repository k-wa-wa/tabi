import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { KnownUrls } from "../src/guard.ts";
import { search } from "../src/research.ts";

/** 検索語ごとに決めた返事をする SearXNG の代わり。 */
async function engine(replies: Record<string, unknown>) {
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(replies[new URL(req.url!, "http://x").searchParams.get("q")!]));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
const refused = { results: [], unresponsive_engines: [["duckduckgo", "CAPTCHA"]] };
const none = { results: [], unresponsive_engines: [] };

test("検索元に断られたときは、見つからなかったことにせず失敗として返す", async () => {
  const { base, close } = await engine({ a: refused, b: none });
  try {
    await assert.rejects(search(base, ["a"], new KnownUrls(), new Set()), /検索元が応じない: duckduckgo CAPTCHA/);
    const got = await search(base, ["a", "b"], new KnownUrls(), new Set());
    assert.match(got, /## a\n検索に失敗した/);
    assert.match(got, /## b\n新しい結果なし/);
  } finally {
    close();
  }
});
