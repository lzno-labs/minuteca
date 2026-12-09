// Runs minuteca on any machine with Node 22+: SQLite database, audio on disk, and the web app from
// dist/. See README.md and .env.example. The server itself is in serve.ts (shared with the desktop app).
import { fileURLToPath } from "node:url";
import { KeyVault } from "./keys.ts";
import { serve, serveDir } from "./serve.ts";

const DIST = fileURLToPath(new URL("../../dist/", import.meta.url));

/** Files of the built web app (dist/). */
export const serveDist = serveDir(DIST);

async function main() {
  const env = process.env;
  const port = Number(env.PORT) || 8787;
  const host = env.HOST || "127.0.0.1";
  const vault = KeyVault.fromEnv(env.MINUTECA_KEY_ENCRYPTION_KEY);
  if (!vault) console.log("minuteca: MINUTECA_KEY_ENCRYPTION_KEY is not set, so nobody can save a provider key (see .env.example).");
  if (!(env.MINUTECA_ADMIN_EMAILS || "").trim()) console.log("minuteca: MINUTECA_ADMIN_EMAILS is empty, so nobody can sign in yet (see .env.example).");
  const { deps } = await serve({
    env,
    port,
    host,
    dbPath: env.MINUTECA_DB || "./data/minuteca.sqlite",
    filesDir: env.MINUTECA_FILES_DIR || "./data/files",
    distDir: DIST,
    vault,
  });
  console.log(`minuteca: listening on ${deps.config.origin} (${host}:${port})`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
