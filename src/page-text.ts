import { buffer } from "node:stream/consumers";
import { convert } from "html-to-text";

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
      { selector: "title", format: "skip" },
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
      { selector: "nav", format: "skip" },
      ...["h1", "h2", "h3", "h4"].map((selector) => ({ selector, options: { uppercase: false } })),
      { selector: "table", format: "dataTable", options: { uppercaseHeaderCells: false, maxColumnWidth: 60 } },
    ],
  }).replace(/[ \t]{3,}/g, "  ").replace(/\n{3,}/g, "\n\n").trim();
  return [title, text, data.length && `構造化データ:\n${data.join("\n")}`].filter(Boolean).join("\n\n");
}

// research.ts の extract が別プロセスとして動かす。
if (import.meta.main) process.stdout.write(toText(decode(await buffer(process.stdin), process.argv[2]), process.argv[2]));
