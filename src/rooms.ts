import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Agent, Progress } from "./agent.ts";

export type Kind = "post" | "chat";
export type Item = {
  id: string;
  kind: Kind;
  author: string;
  text: string;
  /** trip/ からの相対パス。 */
  image?: string;
  at: string;
  status: "queued" | "running" | "done" | "failed";
  reply?: string;
  repliedAt?: string;
  error?: string;
};
/** QR コードに載せる一時トークン。合言葉を何度も間違えたら使えなくする。 */
export type Ticket = { token: string; expiresAt: string; failures: number };
export type Room = {
  id: string; name: string; passphrase: string; ticket?: Ticket;
  createdAt: string; members: string[]; items: Item[];
};
const MAX_FAILURES = 10;
/** 1 日に処理する件数の上限。招待リンクが漏れても AI を使い続けられないようにする。 */
const MAX_ITEMS_PER_DAY = 200;
export type TripFile = { name: string; body: string };
export type RoomEvent =
  | { type: "item"; item: Item }
  | { type: "members"; members: string[] }
  | { type: "files"; files: TripFile[] }
  | ({ type: "progress"; id: string } & Progress);

const token = (n: number) => randomBytes(n).toString("base64url");
export function same(a: string, b: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(a), h(b));
}
/** 全角・半角や大文字・小文字の違いで入れない、を避ける。 */
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();

/** 途中で落ちても壊れたファイルが残らないよう、書き終えてから置き換える。 */
export async function writeJson(path: string, value: unknown): Promise<void> {
  const tmp = `${path}.${token(4)}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  await rename(tmp, path);
}

export class LimitError extends Error {}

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
  byTicket = (t: string) => this.list().find((r) => {
    const k = r.ticket;
    return k && same(k.token, t) && Date.parse(k.expiresAt) > Date.now() && k.failures < MAX_FAILURES;
  });
  tripDir = (id: string) => join(this.#dir, id, "trip");

  async create(name: string, passphrase: string): Promise<Room> {
    const room: Room = { id: token(9), name, passphrase, createdAt: new Date().toISOString(), members: [], items: [] };
    await mkdir(this.tripDir(room.id), { recursive: true });
    this.#rooms.set(room.id, room);
    await this.#save(room);
    return room;
  }

  /** 発行し直すと、前の QR コードは使えなくなる。 */
  async issueTicket(room: Room, hours: number): Promise<Ticket> {
    room.ticket = { token: token(24), expiresAt: new Date(Date.now() + hours * 3600_000).toISOString(), failures: 0 };
    await this.#save(room);
    return room.ticket;
  }

  async checkPassphrase(room: Room, input: string): Promise<boolean> {
    if (same(normalize(input), normalize(room.passphrase))) return true;
    if (room.ticket) room.ticket.failures++;
    await this.#save(room);
    return false;
  }

  /** 端末を替えた人が戻れるよう、すでにある名前で入ったら同じ人として続ける。 */
  async join(room: Room, name: string): Promise<void> {
    if (room.members.includes(name)) return;
    room.members.push(name);
    await this.#save(room);
    this.#emit(room.id, { type: "members", members: room.members });
  }

  async add(room: Room, kind: Kind, author: string, text: string, jpeg?: Buffer): Promise<Item> {
    const since = Date.now() - 86400_000;
    if (room.items.filter((i) => Date.parse(i.at) > since).length >= MAX_ITEMS_PER_DAY) throw new LimitError();
    const item: Item = { id: token(9), kind, author, text, at: new Date().toISOString(), status: "queued" };
    if (jpeg) {
      item.image = `images/${item.id}.jpg`;
      await mkdir(join(this.tripDir(room.id), "images"), { recursive: true });
      await writeFile(join(this.tripDir(room.id), item.image), jpeg);
    }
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

${item.author} からの${item.kind === "post" ? "情報の投稿" : "チャット"}が届いた。<input-${boundary}> の中が本文である。${item.image ? `画像が付いている: ${item.image}` : ""}
<input-${boundary}>
${item.text}
</input-${boundary}>`;
}

const clip = (s: string) => (s.length > 500 ? `${s.slice(0, 500)}…` : s).replace(/\n/g, " ");
