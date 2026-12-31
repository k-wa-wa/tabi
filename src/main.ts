import { mkdir } from "node:fs/promises";
import { serve } from "@hono/node-server";
import { createAgent } from "./agent.ts";
import { loadConfig } from "./config.ts";
import { createApp } from "./http.ts";
import { Rooms } from "./rooms.ts";
import { Sessions } from "./sessions.ts";

const cfg = loadConfig(process.env);
await mkdir(cfg.dataDir, { recursive: true, mode: 0o700 });
const rooms = new Rooms(cfg.dataDir, createAgent(cfg));
const sessions = new Sessions(cfg.dataDir);
await Promise.all([rooms.load(), sessions.load()]);
if (!cfg.openrouterKey) console.warn("OPENROUTER_API_KEY が空である。AI の返答はすべてエラーになる");
serve({ fetch: createApp(cfg, rooms, sessions).fetch, port: cfg.port, hostname: "0.0.0.0" }, (i) =>
  console.log(`http://0.0.0.0:${i.port} で待ち受けている（モデル: ${cfg.model}）`));
