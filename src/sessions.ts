import { randomBytes, scrypt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { same, writeJson } from "./rooms.ts";

/** JSON ファイル 1 つに置く小さな状態。 */
class Store<T> {
  value: T;
  #path: string;
  #saving: Promise<void> = Promise.resolve();
  constructor(path: string, initial: T) {
    this.#path = path;
    this.value = initial;
  }
  async load(): Promise<void> {
    try {
      this.value = JSON.parse(await readFile(this.#path, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  save(): Promise<void> {
    this.#saving = this.#saving.catch(() => {}).then(() => writeJson(this.#path, this.value));
    return this.#saving;
  }
}

const DAY = 86400_000;
/** 期限は Cookie とサーバーの両方で切る。漏れた Cookie をいつまでも使えないようにする。 */
/** 参加者の期限は開くたびに延ばすので、使い続ける限り切れない。400 日はブラウザが Cookie に許す最長である。 */
export const SESSION_DAYS = 400;
export const ADMIN_SESSION_DAYS = 90;

/** 参加者の端末ごとの状態。入っているルームと、そこでの名前を持つ。 */
export class Sessions {
  #store: Store<Record<string, { expires: number; rooms: Record<string, string> }>>;
  constructor(dataDir: string) {
    this.#store = new Store(join(dataDir, "sessions.json"), {});
  }
  load = () => this.#store.load();
  get = (sid: string | undefined): Record<string, string> =>
    this.#live(sid)?.rooms ?? {};
  #live(sid: string | undefined) {
    const s = sid && Object.hasOwn(this.#store.value, sid) ? this.#store.value[sid] : undefined;
    return s && s.expires > Date.now() ? s : undefined;
  }
  /** 期限を今日から数え直す。書き込みを減らすため 1 日に 1 回までとし、延ばしたときだけ true を返す。 */
  async renew(sid: string | undefined): Promise<boolean> {
    const s = this.#live(sid);
    const expires = Date.now() + SESSION_DAYS * DAY;
    if (!s || expires - s.expires < DAY) return false;
    s.expires = expires;
    await this.#store.save();
    return true;
  }
  /** この名前で入っている端末をすべて、ルームから外す。 */
  async leave(roomId: string, name: string): Promise<void> {
    for (const s of Object.values(this.#store.value)) if (s.rooms[roomId] === name) delete s.rooms[roomId];
    await this.#store.save();
  }
  async enter(sid: string | undefined, roomId: string, name: string): Promise<string> {
    const all = this.#store.value;
    for (const k of Object.keys(all)) if (all[k].expires <= Date.now()) delete all[k];
    const id = sid && this.#live(sid) ? sid : randomBytes(24).toString("base64url");
    all[id] = { expires: Date.now() + SESSION_DAYS * DAY, rooms: { ...all[id]?.rooms, [roomId]: name } };
    await this.#store.save();
    return id;
  }
}

const derive = promisify(scrypt) as (p: string, salt: string, len: number) => Promise<Buffer>;

/** ホストの認証。合言葉は最初に admin 画面を開いた人が決める（admin 画面は LAN と Tailscale からだけ届く）。 */
export class Admin {
  #store: Store<{ salt?: string; hash?: string; sessions: { sid: string; expires: number }[] }>;
  constructor(dataDir: string) {
    this.#store = new Store(join(dataDir, "admin.json"), { sessions: [] });
  }
  load = () => this.#store.load();
  get configured(): boolean {
    return this.#store.value.hash !== undefined;
  }
  has = (sid: string | undefined): boolean => !!sid && this.#store.value.sessions.some((s) => s.sid === sid && s.expires > Date.now());
  async setup(passcode: string): Promise<string | null> {
    if (this.configured) return null;
    const salt = randomBytes(16).toString("hex");
    const hash = (await derive(passcode, salt, 32)).toString("hex");
    if (this.configured) return null;
    Object.assign(this.#store.value, { salt, hash });
    return this.#open();
  }
  async login(passcode: string): Promise<string | null> {
    const { salt, hash } = this.#store.value;
    if (!salt || !hash || !same((await derive(passcode, salt, 32)).toString("hex"), hash)) return null;
    return this.#open();
  }
  async #open(): Promise<string> {
    const sid = randomBytes(24).toString("base64url");
    this.#store.value.sessions = [...this.#store.value.sessions, { sid, expires: Date.now() + ADMIN_SESSION_DAYS * DAY }].slice(-20);
    await this.#store.save();
    return sid;
  }
}
