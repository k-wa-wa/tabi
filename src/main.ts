import { mkdir } from "node:fs/promises";
import { serve } from "@hono/node-server";
import { createAdminApp } from "./admin-app.ts";
import { createAgent } from "./agent.ts";
import { loadConfig } from "./config.ts";
import { createPublicApp } from "./public-app.ts";
import { Rooms } from "./rooms.ts";
import { Admin, Sessions } from "./sessions.ts";

const cfg = loadConfig(process.env);
await mkdir(cfg.dataDir, { recursive: true, mode: 0o700 });
const rooms = new Rooms(cfg.dataDir, createAgent(cfg));
const sessions = new Sessions(cfg.dataDir);
const admin = new Admin(cfg.dataDir);
await Promise.all([rooms.load(), sessions.load(), admin.load()]);

const servers = [
  serve({ fetch: createPublicApp(cfg, rooms, sessions).fetch, port: cfg.port, hostname: "0.0.0.0" }),
  serve({ fetch: createAdminApp(cfg, rooms, sessions, admin).fetch, port: cfg.adminPort, hostname: "0.0.0.0" }),
];
console.log(`一般画面: ${cfg.publicUrl} (:${cfg.port}) / admin 画面: :${cfg.adminPort} / モデル: ${cfg.models.join(" → ")}`);

// 開きっぱなしの SSE を待たずに止まる。途中だった投稿は次の起動時に失敗として見せる。
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    for (const s of servers) s.close();
    process.exit(0);
  });
}
