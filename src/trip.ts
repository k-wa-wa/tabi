import { renameSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

export type TripFile = { name: string; body: string };

/**
 * 1 つの旅行の記録（Markdown）。エージェントには写しを触らせ、成功したときだけ本物と入れ替える。
 * 途中で落ちても、本物は前の状態のまま残る。
 */
export class Trip {
  #room: string;
  #dir: string;
  #old: string;
  constructor(roomDir: string) {
    this.#room = roomDir;
    this.#dir = join(roomDir, "trip");
    this.#old = join(roomDir, "trip.old");
  }

  init = () => mkdir(this.#dir, { recursive: true });

  /** 前回の停止で残ったものを片付ける。入れ替えの途中で落ちていたら、前の記録に戻す。 */
  async recover(): Promise<void> {
    const exists = (p: string) => stat(p).then(() => true, (e) => {
      // 読めないだけのものを「無い」とみなすと、残っている記録を消してしまう。
      if (e.code === "ENOENT") return false;
      throw e;
    });
    if (!(await exists(this.#dir)) && (await exists(this.#old))) renameSync(this.#old, this.#dir);
    await rm(this.#old, { recursive: true, force: true });
    for (const n of await readdir(this.#room)) {
      if (n.startsWith("work-")) await rm(join(this.#room, n), { recursive: true, force: true });
    }
    await this.init();
  }

  /** 作業用の写しを作る。image はルームからの相対パスで、写しの同じ場所に置く。 */
  async stage(image?: string): Promise<string> {
    const work = await mkdtemp(join(this.#room, "work-"));
    try {
      await cp(this.#dir, work, { recursive: true });
      if (image) {
        await mkdir(dirname(join(work, image)), { recursive: true });
        await copyFile(join(this.#room, image), join(work, image));
      }
      return work;
    } catch (e) {
      await rm(work, { recursive: true, force: true });
      throw e;
    }
  }

  async commit(work: string, image?: string): Promise<void> {
    if (image) {
      await rm(join(work, image), { force: true });
      await rmdir(dirname(join(work, image))).catch(() => {});
    }
    await rm(this.#old, { recursive: true, force: true });
    // 2 つの rename の間にほかの処理が記録を読まないよう、同期で続けて行う。
    renameSync(this.#dir, this.#old);
    try {
      renameSync(work, this.#dir);
    } catch (e) {
      renameSync(this.#old, this.#dir);
      throw e;
    }
    // 入れ替えは済んでいる。ここで失敗扱いにすると、再実行で二重に記録される。消し残しは次の入れ替えか起動で消える。
    await rm(this.#old, { recursive: true, force: true }).catch((e) => console.error("前の記録を消せなかった", e));
  }

  async files(): Promise<TripFile[]> {
    try {
      return await this.#read();
    } catch (e) {
      // 読んでいる間に入れ替わった。読み直せば新しい方が揃う。
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return this.#read();
    }
  }

  async #read(): Promise<TripFile[]> {
    const names = (await readdir(this.#dir, { recursive: true })).filter((n) => n.endsWith(".md"));
    names.sort((a, b) => Number(b === "itinerary.md") - Number(a === "itinerary.md") || a.localeCompare(b));
    return Promise.all(names.map(async (name) => ({ name, body: await readFile(join(this.#dir, name), "utf8") })));
  }
}
