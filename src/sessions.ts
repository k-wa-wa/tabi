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

/** 参加者の端末ごとの状態。入っているルームと、そこでの名前を持つ。 */
export class Sessions {
  #store: Store<Record<string, Record<string, string>>>;
  constructor(dataDir: string) {
    this.#store = new Store(join(dataDir, "sessions.json"), {});
  }
  load = () => this.#store.load();
  get = (sid: string | undefined): Record<string, string> =>
    sid && Object.hasOwn(this.#store.value, sid) ? this.#store.value[sid] : {};
  async enter(sid: string | undefined, roomId: string, name: string): Promise<string> {
    const id = sid && Object.hasOwn(this.#store.value, sid) ? sid : randomBytes(24).toString("base64url");
    (this.#store.value[id] ??= {})[roomId] = name;
    await this.#store.save();
    return id;
  }
}

const derive = promisify(scrypt) as (p: string, salt: string, len: number) => Promise<Buffer>;

/** ホストの認証。合言葉は最初に admin 画面を開いた人が決める（admin 画面は LAN と Tailscale からだけ届く）。 */
export class Admin {
  #store: Store<{ salt?: string; hash?: string; sessions: string[] }>;
  constructor(dataDir: string) {
    this.#store = new Store(join(dataDir, "admin.json"), { sessions: [] });
  }
  load = () => this.#store.load();
  get configured(): boolean {
    return this.#store.value.hash !== undefined;
  }
  has = (sid: string | undefined): boolean => !!sid && this.#store.value.sessions.includes(sid);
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
    this.#store.value.sessions = [...this.#store.value.sessions, sid].slice(-20);
    await this.#store.save();
    return sid;
  }
}
