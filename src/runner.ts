import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import type { Progress } from "./agent.ts";

/** atelier の agent-runner（nuage-cluster の nix/pkgs/agent-runner）が返す出来事。 */
type Event =
  | { type: "step"; kind: "search" | "open" | "read" | "write"; detail: string }
  | { type: "text"; step: number; delta: string }
  | { type: "done"; reply: string; files: { path: string; content: string }[] }
  | { type: "error"; error: string };
export type Runner = { url: string; tokenFile: string };

const LABEL: Record<string, (detail: string) => string> = {
  // 1 行に収まらなければ末尾が切れるので、何をしているかを先に書く。検索の記法は参加者には要らない。
  search: (d) => `検索中: ${d.replace(/\b(?:site|inurl|intitle):\S+|"| OR /g, " ").replace(/\s+/g, " ").trim() || d}`,
  open: (d) => `読んでいます: ${d}`,
  read: () => "これまでの記録を確認しています",
  write: () => "記録をまとめています",
};
/** 記録として受け取るのは Markdown だけである。隠しファイルと、作業場所の外を指すものは受け取らない。 */
const isRecord = (p: string) => /^(?:[^./\\\0][^/\\\0]*\/)*[^./\\\0][^/\\\0]*\.md$/.test(p);

const list = async (dir: string) => (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1));

/** 記録の写しを agent-runner に渡し、直ったものを写しに戻す。 */
export async function runRemote(r: Runner, dir: string, instructions: string, prompt: string, sources: string[], onProgress: (p: Progress) => void, signal: AbortSignal): Promise<string> {
  const paths = await list(dir);
  const files = await Promise.all(paths.map(async (path) => ({ path, content: (await readFile(join(dir, path))).toString("base64") })));
  const token = (await readFile(r.tokenFile, "utf8")).trim();
  const res = await fetch(`${r.url}/v1/runs`, {
    method: "POST", signal, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ instructions, prompt, sources, files }),
  });
  if (!res.ok) throw new Error(`agent-runner が応じない: HTTP ${res.status} ${((await res.json().catch(() => ({}))) as { error?: string }).error ?? ""}`);
  let step = -1;
  let text = "";
  for await (const line of createInterface({ input: Readable.fromWeb(res.body as ReadableStream) })) {
    const e = JSON.parse(line) as Event;
    if (e.type === "step") onProgress({ activity: LABEL[e.kind]?.(e.detail) ?? "考えています" });
    if (e.type === "text") {
      if (e.step !== step) text = "";
      step = e.step;
      onProgress({ text: (text += e.delta) });
    }
    if (e.type === "error") throw new Error(e.error);
    if (e.type === "done") {
      const next = e.files.filter((f) => isRecord(f.path));
      const kept = new Set(next.map((f) => f.path));
      for (const p of paths) if (isRecord(p) && !kept.has(p)) await rm(join(dir, p));
      for (const f of next) {
        await mkdir(join(dir, dirname(f.path)), { recursive: true });
        await writeFile(join(dir, f.path), Buffer.from(f.content, "base64"));
      }
      // agy は触ったファイルを file:/// のリンクで書く。参加者には開けないので、名前だけを残す。
      return e.reply.replace(/\[([^\]]*)\]\(file:\/\/[^)]*\)/g, (_, name: string) => (basename(name) === "itinerary.md" ? "しおり" : name));
    }
  }
  throw new Error("agent-runner との接続が途中で切れた");
}
