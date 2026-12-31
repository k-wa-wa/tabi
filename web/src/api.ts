export type Item = {
  id: string; author: string; text: string; image?: string; at: string;
  status: "queued" | "running" | "done" | "failed"; reply?: string; repliedAt?: string; error?: string;
};
export type TripFile = { name: string; body: string };
export type State = { name: string; me: string; members: string[]; items: Item[]; files: TripFile[] };
export type Progress = { id: string; activity?: string; text?: string };
export type RoomEvent =
  | ({ type: "state" } & State)
  | { type: "item"; item: Item }
  | { type: "members"; members: string[] }
  | { type: "files"; files: TripFile[] }
  | ({ type: "progress" } & Progress);

/** 画面の置き場所（例: /tabi）。サーバーが HTML に埋め込む。 */
export const BASE = document.documentElement.dataset.base ?? "";

export async function api<T>(path: string, body?: unknown): Promise<T> {
  // 写真は遅い回線だと時間がかかるので、長めに待つ。
  const signal = AbortSignal.timeout((body as { image?: string } | undefined)?.image ? 60_000 : 15_000);
  const res = await fetch(`${BASE}/api${path}`, body === undefined ? { signal } : {
    signal,
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => { throw new Error("サーバーにつながりません。通信を確かめてください"); });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `エラーが起きました (${res.status})`);
  return json as T;
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
