import { lookup } from "node:dns/promises";
import { realpath } from "node:fs/promises";
import { BlockList, isIP } from "node:net";
import { dirname, isAbsolute, relative, resolve } from "node:path";

export const SEARCH_TOOL = "mcp__web__search";

/**
 * エージェントのツール呼び出しを 1 件ずつ検査する。
 * 投稿されたメールや取得したページには第三者の指示が混ざりうるため、
 * モデルの判断に頼らず、触れる範囲をここで決める。拒否するときは理由を返す。
 */
export async function checkTool(dir: string, tool: string, input: unknown): Promise<string | null> {
  const i = (input ?? {}) as Record<string, unknown>;
  switch (tool) {
    case "Read":
      return inside(dir, i.file_path);
    case "Write":
    case "Edit":
      if (!String(i.file_path).endsWith(".md")) return "書けるのは .md ファイルだけである";
      return inside(dir, i.file_path);
    case "Glob":
    case "Grep": {
      const pattern = String((tool === "Glob" ? i.pattern : i.glob) ?? "");
      if (isAbsolute(pattern) || pattern.includes("..")) return "ルームの外は検索できない";
      return i.path === undefined ? null : inside(dir, i.path);
    }
    case "WebFetch":
      return publicUrl(i.url);
    case SEARCH_TOOL:
      return null;
    default:
      return `${tool} は使えない`;
  }
}

async function inside(dir: string, p: unknown): Promise<string | null> {
  if (typeof p !== "string" || !p) return "パスが無い";
  const root = await realpath(dir);
  // まだ無いファイルは、存在する一番近い親までさかのぼって実体を確かめる。
  let probe = resolve(dir, p);
  const target = probe;
  for (;;) {
    try {
      const real = resolve(await realpath(probe), relative(probe, target));
      const rel = relative(root, real);
      return rel.startsWith("..") || isAbsolute(rel) ? "ルームの外のファイルには触れない" : null;
    } catch {
      if (dirname(probe) === probe) return "パスを確かめられない";
      probe = dirname(probe);
    }
  }
}

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) blocked.addSubnet(net, bits, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  return v === 6 && globalV6.check(ip, "ipv6");
}

async function publicUrl(raw: unknown): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    return "URL が不正である";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "http(s) 以外は開けない";
  if (url.port) return "ポートを指定した URL は開けない";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  try {
    const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
    return addrs.length > 0 && addrs.every(isPublicAddress) ? null : "内部ネットワークのアドレスは開けない";
  } catch {
    return "ホスト名を解決できない";
  }
}
