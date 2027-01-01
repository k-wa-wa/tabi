import assert from "node:assert/strict";
import { test } from "node:test";
import { ARRIVAL, parseWhen } from "../web/src/when.ts";

const split = (line: string) => {
  const w = parseWhen(line);
  return w && [w.start, w.end, line.slice(w.length)];
};

test("行の先頭の時刻と時間帯を本文から分ける", () => {
  assert.deepEqual(split("14:35 羽田発 — 18:10 石垣着"), ["14:35", undefined, "羽田発 — 18:10 石垣着"]);
  assert.deepEqual(split("16:00〜 チェックイン可能"), ["16:00〜", undefined, "チェックイン可能"]);
  assert.deepEqual(split("9:00-11:30: 散策"), ["9:00", "〜11:30", "散策"]);
  assert.deepEqual(split("10時半ごろ 出発"), ["10時半ごろ", undefined, "出発"]);
  assert.deepEqual(split("昼食: 島そば（10:30〜15:30）"), ["昼食", undefined, "島そば（10:30〜15:30）"]);
});

test("時刻で始まらない行はそのままにする", () => {
  for (const line of ["3時間 の散策", "夜市を歩く", "持ち物: 水着", "1585-112 へ"]) assert.equal(parseWhen(line), undefined, line);
});

test("到着の時刻だけを拾い、営業時間は拾わない", () => {
  assert.equal(ARRIVAL.exec("羽田発 — 18:10 石垣着")?.[0], "18:10");
  assert.equal(ARRIVAL.exec("島そば（10:30–15:30）"), null);
  assert.equal(ARRIVAL.exec("島そば（10:30 — 15:30）"), null);
});
