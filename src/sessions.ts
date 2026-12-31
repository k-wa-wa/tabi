import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeJson } from "./rooms.ts";

export type Session = { host: boolean; rooms: Record<string, string> };

/** 端末ごとのログイン状態。ホストかどうかと、入っているルームでの名前を持つ。 */
export class Sessions {
  #path: string;
  #map: Record<string, Session> = {};
  #saving: Promise<void> = Promise.resolve();
  constructor(dataDir: string) {
    this.#path = join(dataDir, "sessions.json");
  }
  async load(): Promise<void> {
    try {
      this.#map = JSON.parse(await readFile(this.#path, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  get = (sid: string | undefined): Session | undefined =>
    sid && Object.hasOwn(this.#map, sid) ? this.#map[sid] : undefined;
  async update(sid: string | undefined, fn: (s: Session) => void): Promise<string> {
    const id = this.get(sid) ? sid! : randomBytes(24).toString("base64url");
    fn((this.#map[id] ??= { host: false, rooms: {} }));
    this.#saving = this.#saving.catch(() => {}).then(() => writeJson(this.#path, this.#map));
    await this.#saving;
    return id;
  }
}

export function samePasscode(a: string, b: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(a), h(b));
}
