const CLOCK = String.raw`\d{1,2}(?:[:：]\d{2}|時(?!間)(?:\d{1,2}分|半)?)`;
const TIME = new RegExp(String.raw`^\s*((?:午前|午後)?\s?${CLOCK}(?:頃|ごろ)?)(?:\s*([〜～~\-–—])\s*(${CLOCK}(?:頃|ごろ)?)?)?(?:\s*[:：]\s*|\s+)`);
const PART = /^\s*(早朝|朝食?|午前|昼食?|午後|夕方|夕食|夜|深夜|終日|宿泊)\s*[:：]\s*/;

/** 旅程の 1 行の先頭にある時刻か時間帯。length は本文から取り除く文字数。 */
export type When = { start: string; end?: string; clock: boolean; length: number };

export function parseWhen(line: string): When | undefined {
  const t = TIME.exec(line);
  if (t) return { start: t[1].trim() + (t[2] && !t[3] ? "〜" : ""), end: t[3] && `〜${t[3]}`, clock: true, length: t[0].length };
  const p = PART.exec(line);
  return p ? { start: p[1], clock: false, length: p[0].length } : undefined;
}

/** 「14:35 羽田発 — 18:10 石垣着」の 18:10 のように、移動の終わりを表す時刻。営業時間（10:30〜15:30）は含めない。 */
export const ARRIVAL = new RegExp(String.raw`(?<=[^\d\s]\s*[—–→]\s*)${CLOCK}`);
