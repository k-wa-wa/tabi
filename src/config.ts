import { resolve } from "node:path";

export type Config = {
  port: number;
  adminPort: number;
  /** 一般画面の URL（末尾のスラッシュ無し）。 */
  publicUrl: string;
  /** 一般画面の置き場所。例: /tabi */
  basePath: string;
  dataDir: string;
  llmBaseUrl: string;
  llmTokenFile: string;
  models: string[];
  /** atelier の agent-runner。置けば 1 番手として使い、応じなければ models に替える。 */
  runner?: { url: string; tokenFile: string };
  searxngUrl: string;
};

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`環境変数 ${name} が必要である`);
    return v;
  };
  const port = (name: string): number => {
    const n = Number(need(name));
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${name} が不正である`);
    return n;
  };
  const publicUrl = need("PUBLIC_URL").replace(/\/+$/, "");
  const basePath = new URL(publicUrl).pathname;
  if (!/^\/[a-z0-9-]+$/.test(basePath)) throw new Error("PUBLIC_URL には /tabi のような 1 段のパスが必要である");
  const models = need("AGENT_MODELS").split(",").map((m) => m.trim()).filter(Boolean);
  if (!models.length) throw new Error("AGENT_MODELS が空である");
  const runnerUrl = env.RUNNER_URL?.trim().replace(/\/+$/, "");
  return {
    port: port("PORT"),
    adminPort: port("ADMIN_PORT"),
    publicUrl,
    basePath,
    dataDir: resolve(need("DATA_DIR")),
    llmBaseUrl: need("LLM_BASE_URL"),
    llmTokenFile: resolve(need("LLM_TOKEN_FILE")),
    models,
    runner: runnerUrl ? { url: runnerUrl, tokenFile: resolve(need("RUNNER_TOKEN_FILE")) } : undefined,
    searxngUrl: need("SEARXNG_URL"),
  };
}
