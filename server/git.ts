import { execFile } from "node:child_process";

export interface GitTryResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

const BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/+-]+$/;

export function assertBranchName(name: string): string {
  if (!BRANCH_NAME.test(name) || name.endsWith("/") || name.endsWith(".lock")) {
    throw new Error(`Invalid branch name: ${JSON.stringify(name)}`);
  }
  return name;
}

export function gitTry(cwd: string, args: string[], timeoutMs = 120_000): Promise<GitTryResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        timeout: timeoutMs,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }
      },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

export async function git(cwd: string, args: string[], timeoutMs?: number): Promise<string> {
  const r = await gitTry(cwd, args, timeoutMs);
  if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.stderr.trim() || "failed"}`);
  return r.stdout;
}

export function lines(out: string): string[] {
  return out.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length > 0);
}

/** Run `fn` over `items` with bounded concurrency, preserving order. */
export async function pMap<T, R>(items: T[], fn: (item: T) => Promise<R>, concurrency = 8): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}
