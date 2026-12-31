import { resolve } from "node:path";

export type Config = {
  port: number;
  dataDir: string;
  hostPasscode: string;
  /** 空なら AI は動かず、投稿ごとにエラーを表示する。 */
  openrouterKey: string;
  openrouterBaseUrl: string;
  model: string;
};

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`環境変数 ${name} が必要である`);
    return v;
  };
  const port = Number(need("PORT"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT が不正である");
  return {
    port,
    dataDir: resolve(need("DATA_DIR")),
    hostPasscode: need("HOST_PASSCODE"),
    openrouterKey: env.OPENROUTER_API_KEY?.trim() ?? "",
    openrouterBaseUrl: env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api",
    model: need("AGENT_MODEL"),
  };
}
