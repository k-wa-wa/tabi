import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Agent, Progress } from "./agent.ts";
import { Trip, type TripFile } from "./trip.ts";

export type Item = {
  id: string;
  author: string;
  text: string;
  /** ルームのディレクトリからの相対パス。 */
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
  /** AI の処理を始めた時刻（直近 24 時間分）。再実行も数える。 */
  runs: number[];
};
const MAX_FAILURES = 10;
const TICKET_HOURS = 24;
const usable = (t: Ticket | undefined): t is Ticket => !!t && Date.parse(t.expiresAt) > Date.now() && t.failures < MAX_FAILURES;
/** 1 日に処理する件数の上限。招待リンクが漏れても AI を使い続けられないようにする。 */
const MAX_RUNS_PER_DAY = 200;
/** 全ルームを合わせた 1 日の上限。 */
const MAX_RUNS_TOTAL = 400;
/** 1 ルームに置ける画像の数。1 枚は最大 3 MB である。 */
const MAX_IMAGES = 200;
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

/** 上限に達した。message はそのまま画面に出す。 */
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
      let json: string;
      try {
        json = await readFile(join(this.#dir, id, "room.json"), "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        // 作成の途中で落ちたルーム。1 つのために全体の起動を止めない。
        console.error(`[room ${id}] room.json が無いので読み込まない`);
        continue;
      }
      const room: Room = JSON.parse(json);
      await this.#trip(id).recover();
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
  byTicket = (t: string) => this.list().find((r) => usable(r.ticket) && same(r.ticket.token, t));
  #trip = (id: string) => new Trip(join(this.#dir, id));
  files = (id: string): Promise<TripFile[]> => this.#trip(id).files();
  image = (id: string, path: string): Promise<Buffer> => readFile(join(this.#dir, id, path));

  async create(name: string, passphrase: string): Promise<Room> {
    const room: Room = { id: token(9), name, passphrase, createdAt: new Date().toISOString(), members: [], items: [], runs: [] };
    await this.#trip(room.id).init();
    await this.#save(room);
    this.#rooms.set(room.id, room);
    return room;
  }

  /** 使える QR コードがあればそれを、無ければ新しいものを返す。renew なら必ず作り直し、前のものは使えなくなる。 */
  async ticket(room: Room, renew: boolean): Promise<Ticket> {
    if (!renew && usable(room.ticket)) return room.ticket;
    room.ticket = { token: token(24), expiresAt: new Date(Date.now() + TICKET_HOURS * 3600_000).toISOString(), failures: 0 };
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

  /** 参加者から外す。QR コードも作り直すので、前のリンクでは戻れない。 */
  async remove(room: Room, name: string): Promise<void> {
    room.members = room.members.filter((m) => m !== name);
    await this.ticket(room, true);
    this.#emit(room.id, { type: "members", members: room.members });
  }

  async add(room: Room, author: string, text: string, jpeg?: Buffer): Promise<Item> {
    if (jpeg && room.items.filter((i) => i.image).length >= MAX_IMAGES) throw new LimitError("このルームに置ける画像の上限に達しました");
    this.#reserve(room);
    const item: Item = { id: token(9), author, text, at: new Date().toISOString(), status: "queued" };
    if (jpeg) {
      item.image = `images/${item.id}.jpg`;
    }
    try {
      if (jpeg && item.image) {
        await mkdir(join(this.#dir, room.id, "images"), { recursive: true });
        await writeFile(join(this.#dir, room.id, item.image), jpeg);
      }
      // 画像を書き終えてから並べる。先に並べると、別の保存で画像の無い投稿が残りうる。
      room.items.push(item);
      await this.#save(room);
    } catch (e) {
      room.items = room.items.filter((i) => i !== item);
      if (item.image) await rm(join(this.#dir, room.id, item.image), { force: true });
      throw e;
    }
    this.#emit(room.id, { type: "item", item });
    this.#enqueue(room, item);
    return item;
  }

  async retry(room: Room, id: string): Promise<boolean> {
    const item = room.items.find((i) => i.id === id && i.status === "failed");
    if (!item) return false;
    this.#reserve(room);
    item.status = "queued";
    delete item.error;
    try {
      await this.#update(room, item);
    } catch (e) {
      item.status = "failed";
      item.error = "保存できませんでした";
      throw e;
    }
    this.#enqueue(room, item);
    return true;
  }

  /** 1 日の上限を確かめて 1 件分を取る。同時に届いても超えないよう、待ちを挟まない。 */
  #reserve(room: Room): void {
    const now = Date.now();
    room.runs = room.runs.filter((t) => t > now - 86400_000);
    const total = this.list().reduce((n, r) => n + r.runs.filter((t) => t > now - 86400_000).length, 0);
    if (room.runs.length >= MAX_RUNS_PER_DAY || total >= MAX_RUNS_TOTAL) throw new LimitError("今日の投稿の上限に達しました。明日また送ってください");
    room.runs.push(now);
  }

  watchers = (id: string): number => this.#listeners.get(id)?.size ?? 0;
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
    const trip = this.#trip(room.id);
    const works: string[] = [];
    let last = 0;
    try {
      // 外された人が溜めた投稿で、AI を動かし続けない。
      if (!room.members.includes(item.author)) throw new Error("参加者から外れたため処理しませんでした");
      item.status = "running";
      await this.#update(room, item);
      const prompt = buildPrompt(room, item, (await this.files(room.id)).map((f) => f.name), token(6));
      const stage = async () => {
        works.push(await trip.stage(item.image));
        return works.at(-1)!;
      };
      const reply = await this.#agent({ prompt, sources: room.items.map((i) => i.text), stage }, (p) => {
        // 本文は毎回全文を送るので、間引いても最後の 1 件で追いつく。
        if (p.activity === undefined && Date.now() - last < 120) return;
        last = Date.now();
        this.#emit(room.id, { type: "progress", id: item.id, ...p });
      });
      const work = works.at(-1);
      if (work) await trip.commit(work, item.image);
      item.reply = reply;
      item.status = "done";
      item.repliedAt = new Date().toISOString();
    } catch (e) {
      console.error(`[room ${room.id}] ${item.id}`, e);
      item.status = "failed";
      item.error = e instanceof Error ? e.message : String(e);
    } finally {
      for (const w of works) await rm(w, { recursive: true, force: true });
    }
    await this.#update(room, item);
    this.#emit(room.id, { type: "files", files: await this.files(room.id) });
  }

  async #update(room: Room, item: Item): Promise<void> {
    // 保存に失敗しても、画面には今の状態を見せる。
    try {
      await this.#save(room);
    } finally {
      this.#emit(room.id, { type: "item", item });
    }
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
    .map((i) => `- ${i.author}: ${clip(i.text)}\n  返答: ${clip(i.reply ?? "")}`);
  const now = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "full", timeStyle: "short" });
  return `現在: ${now}（日本時間）
ルーム: ${room.name}
参加者: ${room.members.join("、")}
記録ファイル: ${files.join(", ") || "まだ無い"}

直近のやり取り（長いものは省略）:
${recent.join("\n") || "- 無し"}

${item.author} からの投稿が届いた。<input-${boundary}> の中が本文である。${item.image ? `画像が付いている: ${item.image}` : ""}
<input-${boundary}>
${item.text}
</input-${boundary}>`;
}

const clip = (s: string) => (s.length > 500 ? `${s.slice(0, 500)}…` : s).replace(/\n/g, " ");
