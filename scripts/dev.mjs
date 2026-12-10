import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const esbuild = path.join(root, "node_modules", ".bin", "esbuild");
const common = ["web/src/main.ts", "--bundle", "--format=esm", "--target=es2022", "--sourcemap", "--outfile=web/dist/main.js"];

const procs = [
  spawn(esbuild, [...common, "--watch"], { cwd: root, stdio: "inherit" }),
  spawn(process.execPath, ["--watch", "server/index.ts"], { cwd: root, stdio: "inherit", env: process.env })
];
const stop = () => procs.forEach((p) => p.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
