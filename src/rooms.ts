import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Agent, Progress } from "./agent.ts";

export type Kind = "post" | "chat";
export type Item = {
  id: string;
  kind: Kind;
  author: string;
  text: string;
  at: string;
  status: "queued" | "running" | "done" | "failed";
  reply?: string;
  repliedAt?: string;
  error?: string;
};
export type Room = { id: string; name: string; invite: string; createdAt: string; members: string[]; items: Item[] };
export type TripFile = { name: string; body: string };
export type RoomEvent =
  | { type: "item"; item: Item }
  | { type: "members"; members: string[] }
  | { type: "files"; files: TripFile[] }
  | ({ type: "progress"; id: string } & Progress);

const token = (n: number) => randomBytes(n).toString("base64url");

/** 途中で落ちても壊れたファイルが残らないよう、書き終えてから置き換える。 */
export async function writeJson(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.${token(4)}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  await rename(tmp, path);
}

/**
 * アプリが持つのはルーム・参加者・投稿の原文と返答だけである。
 * 旅行の中身（決定事項・旅程など）は trip/ の Markdown としてエージェントが管理する。
 */
export class Rooms {
  #dir: string;
  #agent: Agent;
  #rooms = new Map<string, Room>();
  #listeners = new Map<string, Set<(e: RoomEvent) => void>>();
  #tails = new Map<string, Promise<void>>();
  #saves = new Map<string, Promise<void>>();

  constructor(dataDir: string, agent: Agent) {
    this.#dir = join(dataDir, "rooms");
    this.#agent = agent;
  }

  async load(): Promise<void> {
    await mkdir(this.#dir, { recursive: true });
    for (const id of await readdir(this.#dir)) {
      const room: Room = JSON.parse(await readFile(join(this.#dir, id, "room.json"), "utf8"));
      for (const i of room.items) {
        if (i.status === "queued" || i.status === "running") {
          i.status = "failed";
          i.error = "サーバーの再起動で中断しました";
        }
      }
      this.#rooms.set(id, room);
    }
  }

  list = () => [...this.#rooms.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  get = (id: string) => this.#rooms.get(id);
  byInvite = (invite: string) => this.list().find((r) => r.invite === invite);
  tripDir = (id: string) => join(this.#dir, id, "trip");

  async create(name: string): Promise<Room> {
    const room: Room = { id: token(9), name, invite: token(18), createdAt: new Date().toISOString(), members: [], items: [] };
    await mkdir(this.tripDir(room.id), { recursive: true });
    this.#rooms.set(room.id, room);
    await this.#save(room);
    return room;
  }

  async join(room: Room, name: string): Promise<void> {
    if (room.members.includes(name)) throw new Error("同じ名前の人がすでにいます。別の名前にしてください");
    room.members.push(name);
    await this.#save(room);
    this.#emit(room.id, { type: "members", members: room.members });
  }

  async add(room: Room, kind: Kind, author: string, text: string): Promise<Item> {
    const item: Item = { id: token(9), kind, author, text, at: new Date().toISOString(), status: "queued" };
    room.items.push(item);
    await this.#update(room, item);
    this.#enqueue(room, item);
    return item;
  }

  async retry(room: Room, id: string): Promise<boolean> {
    const item = room.items.find((i) => i.id === id && i.status === "failed");
    if (!item) return false;
    item.status = "queued";
    delete item.error;
    await this.#update(room, item);
    this.#enqueue(room, item);
    return true;
  }

  async files(id: string): Promise<TripFile[]> {
    const dir = this.tripDir(id);
    const names = (await readdir(dir, { recursive: true })).filter((n) => n.endsWith(".md"));
    names.sort((a, b) => Number(b === "itinerary.md") - Number(a === "itinerary.md") || a.localeCompare(b));
    return Promise.all(names.map(async (name) => ({ name, body: await readFile(join(dir, name), "utf8") })));
  }

  subscribe(id: string, fn: (e: RoomEvent) => void): () => void {
    const set = this.#listeners.get(id) ?? new Set();
    this.#listeners.set(id, set.add(fn));
    return () => set.delete(fn);
  }

  /** 同じルームの記録を同時に書き換えないよう、ルームごとに 1 件ずつ処理する。 */
  #enqueue(room: Room, item: Item): void {
    const next = (this.#tails.get(room.id) ?? Promise.resolve()).then(() => this.#process(room, item));
    this.#tails.set(room.id, next.catch((e) => console.error(`[room ${room.id}]`, e)));
  }

  async #process(room: Room, item: Item): Promise<void> {
    item.status = "running";
    await this.#update(room, item);
    let last = 0;
    try {
      const prompt = buildPrompt(room, item, (await this.files(room.id)).map((f) => f.name), token(6));
      item.reply = await this.#agent(this.tripDir(room.id), prompt, (p) => {
        // 本文は毎回全文を送るので、間引いても最後の 1 件で追いつく。
        if (p.activity === undefined && Date.now() - last < 120) return;
        last = Date.now();
        this.#emit(room.id, { type: "progress", id: item.id, ...p });
      });
      item.status = "done";
      item.repliedAt = new Date().toISOString();
    } catch (e) {
      console.error(`[room ${room.id}] ${item.id}`, e);
      item.status = "failed";
      item.error = e instanceof Error ? e.message : String(e);
    }
    await this.#update(room, item);
    this.#emit(room.id, { type: "files", files: await this.files(room.id) });
  }

  async #update(room: Room, item: Item): Promise<void> {
    await this.#save(room);
    this.#emit(room.id, { type: "item", item });
  }

  #save(room: Room): Promise<void> {
    const next = (this.#saves.get(room.id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => writeJson(join(this.#dir, room.id, "room.json"), room));
    this.#saves.set(room.id, next);
    return next;
  }

  #emit(id: string, e: RoomEvent): void {
    for (const fn of this.#listeners.get(id) ?? []) fn(e);
  }
}

export function buildPrompt(room: Room, item: Item, files: string[], boundary: string): string {
  const recent = room.items
    .filter((i) => i.id !== item.id && i.status === "done")
    .slice(-12)
    .map((i) => `- ${i.author}（${i.kind === "post" ? "情報の投稿" : "チャット"}）: ${clip(i.text)}\n  返答: ${clip(i.reply ?? "")}`);
  const now = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "full", timeStyle: "short" });
  return `現在: ${now}（日本時間）
ルーム: ${room.name}
参加者: ${room.members.join("、")}
記録ファイル: ${files.join(", ") || "まだ無い"}

直近のやり取り（長いものは省略）:
${recent.join("\n") || "- 無し"}

${item.author} からの${item.kind === "post" ? "情報の投稿" : "チャット"}が届いた。<input-${boundary}> の中が本文である。
<input-${boundary}>
${item.text}
</input-${boundary}>`;
}

const clip = (s: string) => (s.length > 500 ? `${s.slice(0, 500)}…` : s).replace(/\n/g, " ");
