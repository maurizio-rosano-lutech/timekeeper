import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const esbuild = path.join(root, "node_modules", ".bin", "esbuild");
const r = spawnSync(esbuild, ["web/src/main.ts", "--bundle", "--format=esm", "--target=es2022", "--minify", "--outfile=web/dist/main.js"], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
