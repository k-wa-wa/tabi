import { lookup } from "node:dns/promises";
import { realpath } from "node:fs/promises";
import { BlockList, isIP } from "node:net";
import { dirname, isAbsolute, relative, resolve } from "node:path";

export const SEARCH_TOOL = "mcp__web__search";
export const READ_TOOL = "mcp__web__read";

/**
 * 開いてよい URL の一覧。参加者が投稿したリンクと、検索で見つかったページだけを載せる。
 * モデルが組み立てた URL を許すと、悪意のあるページの指示で、記録の中身を URL に載せて外へ送れてしまう。
 */
export class KnownUrls {
  #keys = new Set<string>();
  add(text: string): void {
    // URL の終わりは文章からは決めきれない（空白なしで文が続く、パスに日本語が入る、括弧で囲まれる）。
    // そこで切り方の候補をすべて載せる。どの候補も、渡された文章にある文字だけでできている。
    const starts = [...text.matchAll(/https?:\/\//gi)].map((m) => m.index);
    for (const s of starts) {
      const raw = /^[^\s<>"]+/.exec(text.slice(s, s + 2000))![0];
      const nested = raw.slice(8).search(/https?:\/\//i);
      for (const u of nested < 0 ? [raw] : [raw, raw.slice(0, nested + 8)]) {
        for (const v of [u, u.replace(/[^\x21-\x7e].*$/, ""), u.replace(/[（）「」『』【】、。，．・].*$/, "")]) {
          for (const w of [v, v.replace(/[)\]},.!?'*;:]+$/, "")]) {
            const k = key(w);
            if (k) this.#keys.add(k);
          }
        }
      }
    }
  }
  has = (url: string): boolean => this.#keys.has(key(url) ?? "");
}

function key(raw: string): string | null {
  const u = URL.parse(raw);
  return u?.host ? `${u.host}${u.pathname}${u.search}` : null;
}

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
    case SEARCH_TOOL:
    // 開く URL は、転送先も含めて読む側（research.ts）が checkUrl で 1 つずつ検査する。
    case READ_TOOL:
      return null;
    default:
      return `${tool} は使えない`;
  }
}

export async function checkUrl(url: string, urls: KnownUrls): Promise<string | null> {
  if (!urls.has(url)) return "開けるのは、参加者が投稿したリンクと、検索で見つかったページだけである。検索してから開く";
  return publicUrl(url);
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
