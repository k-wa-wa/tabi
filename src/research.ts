import { convert } from "html-to-text";
import { checkUrl, type KnownUrls } from "./guard.ts";

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
/** 1 ページから一度に渡す文字数。続きは from で読める。 */
const PAGE_CHARS = 12_000;
/** 検索と同時に開くページの数と、1 ページの文字数・待ち時間。 */
const PEEK = { pages: 4, chars: 4_000, ms: 8_000 };

export type Hit = { title: string; url: string; content?: string };

/**
 * 言い換えた言葉をまとめて検索し、上位のページは本文まで開いて渡す。
 * モデルを呼ぶ回数を増やさずに当たりを広げ、抜粋だけを見て答えるのを防ぐためである。
 * opened には開いたページを覚え、同じものを二度渡さない。
 */
export async function search(base: string, queries: string[], urls: KnownUrls, opened: Set<string>): Promise<string> {
  const seen = new Set<string>();
  const found = await Promise.all(queries.map(async (q) => {
    const url = new URL("/search", base);
    url.search = new URLSearchParams({ q, format: "json", language: "ja" }).toString();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { q, hits: ((await res.json()) as { results: Hit[] }).results.slice(0, 10) };
    } catch (e) {
      return { q, error: e instanceof Error ? e.message : String(e) };
    }
  }));
  if (found.every((f) => f.error)) throw new Error(`検索に失敗した (${found[0].error})`);
  const list = found.map(({ q, hits, error }) => {
    const rows = (hits ?? []).filter((r) => !seen.has(r.url) && seen.add(r.url)).map((r) => {
      urls.add(r.url);
      return `- ${r.title}\n  ${r.url}\n  ${(r.content ?? "").slice(0, 300)}`;
    });
    return `## ${q}\n${error ? `検索に失敗した: ${error}` : rows.join("\n") || "新しい結果なし"}`;
  }).join("\n\n");
  const picked = pick(found.map((f) => f.hits ?? []), opened);
  const pages = await Promise.all(picked.map((u) => read(u, 0, urls, PEEK)));
  // 開けなかったページは一覧に残っているので、ここには並べない。
  const bodies = pages.filter((p) => !p.startsWith(FAILED));
  return bodies.length ? `${list}\n\n# 上位のページの本文\n\n${bodies.join("\n\n----\n\n")}` : list;
}

/** 検索語ごとの上位から順に、まだ開いていないページを選ぶ。1 つのサイトに偏らせない。 */
export function pick(results: Hit[][], opened: Set<string>): string[] {
  const picked: string[] = [];
  const hosts = new Set<string>();
  for (let rank = 0; rank < 10; rank++) {
    for (const hits of results) {
      const url = hits[rank]?.url;
      const host = url && URL.parse(url)?.host;
      if (!host || hosts.has(host) || opened.has(url)) continue;
      hosts.add(host);
      opened.add(url);
      if (picked.push(url) === PEEK.pages) return picked;
    }
  }
  return picked;
}

const FAILED = "開けない: ";

/** ページの本文を文字で返す。要約はせず、判断は呼び出したモデルに任せる。 */
export async function read(raw: string, from: number, urls: KnownUrls, { chars, ms } = { chars: PAGE_CHARS, ms: 20_000 }): Promise<string> {
  const denied = await checkUrl(raw, urls);
  if (denied) return `${FAILED}${denied}`;
  try {
    const { url, type, body } = await get(raw, urls, ms);
    if (!/html|text|json|xml/.test(type)) return `${FAILED}文章のページではない (${type || "種類が不明"})`;
    const text = toText(decode(body, type), type);
    const part = text.slice(from, from + chars);
    if (!part.trim()) return `${url}\n（本文が無い。JavaScript で表示するページの可能性がある。別のページを探す）`;
    const rest = text.length - from - part.length;
    return `${url}\n${part}${rest > 0 ? `\n（続きが ${rest} 文字ある。from=${from + part.length} で読める）` : ""}`;
  } catch (e) {
    return `${FAILED}${e instanceof Error ? e.message : String(e)}`;
  }
}

/** 転送先は 1 つずつ検査する。開いたリンクの持ち主が決めたものなので、続けて開いてよい。 */
async function get(start: string, urls: KnownUrls, ms: number): Promise<{ url: string; type: string; body: Buffer }> {
  let url = start;
  const signal = AbortSignal.timeout(ms);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const res = await fetch(url, {
      redirect: "manual", signal,
      headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36", "accept-language": "ja,en;q=0.8", accept: "text/html,*/*;q=0.8" },
    });
    const to = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && to) {
      await res.body?.cancel();
      url = new URL(to, url).href;
      urls.add(url);
      const denied = await checkUrl(url, urls);
      if (denied) throw new Error(`転送先を${denied}`);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const c of res.body ?? []) {
      chunks.push(c);
      if ((size += c.length) > MAX_BYTES) break;
    }
    return { url, type: res.headers.get("content-type") ?? "", body: Buffer.concat(chunks) };
  }
  throw new Error("転送が多すぎる");
}

/** 日本の古いサイトには Shift_JIS や EUC-JP が残っている。 */
export function decode(body: Buffer, type: string): string {
  const name = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 4096).toString("latin1"))?.[1] ?? "utf-8";
  try {
    return new TextDecoder(name).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

export function toText(src: string, type: string): string {
  if (!/html/.test(type)) return src;
  const title = /<title[^>]*>([^<]*)/i.exec(src)?.[1].trim() ?? "";
  // 営業時間や料金は、画面を JavaScript で描くページでも構造化データに入っていることが多い。
  const data = [...src.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].replace(/\s+/g, " ").trim().slice(0, 2000));
  const text = convert(src, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
      { selector: "nav", format: "skip" },
      ...["h1", "h2", "h3", "h4"].map((selector) => ({ selector, options: { uppercase: false } })),
      { selector: "table", format: "dataTable", options: { uppercaseHeaderCells: false, maxColumnWidth: 60 } },
    ],
  }).replace(/[ \t]{3,}/g, "  ").replace(/\n{3,}/g, "\n\n").trim();
  return [title, text, data.length && `構造化データ:\n${data.join("\n")}`].filter(Boolean).join("\n\n");
}
