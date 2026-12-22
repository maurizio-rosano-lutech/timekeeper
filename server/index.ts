import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import type { AddRepoRequest, AppConfig, CommitInfo, CreateBranchRequest, DeleteRequest, FsListing, MergeRequest, RepoConfig, RepoSnapshot, RepoSummary, RestoreRequest } from "../shared/types.ts";
import { RelationCache, analyzeRepo } from "./analyze.ts";
import { Audit, createBranch, deleteBranch, fetchRepo, mergeBranch, restoreBranch } from "./actions.ts";
import { assertBranchName, git, gitTry, lines } from "./git.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_FILE = process.env.TIMEKEEPER_CONFIG ?? path.join(ROOT, "repos.config.json");
const DATA_DIR = process.env.TIMEKEEPER_DATA ?? path.join(ROOT, "data");
const PORT = Number(process.env.PORT ?? 4747);
const WEB_DIR = path.join(ROOT, "web");

function loadConfig(): AppConfig {
  if (!fs.existsSync(CONFIG_FILE)) {
    // First run: start from the example so the UI can add repositories right away.
    fs.copyFileSync(path.join(ROOT, "repos.config.example.json"), CONFIG_FILE);
    const example = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as Record<string, unknown>;
    example.repos = [];
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(example, null, 2) + "\n");
    console.warn(`Creato ${CONFIG_FILE} vuoto: aggiungi i repository dal pulsante "Repository" o modifica il file.`);
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as AppConfig;
  if (!Array.isArray(raw.repos)) throw new Error("repos.config.json: campo repos mancante");
  return { staleDays: raw.staleDays ?? 60, repos: raw.repos };
}

function saveConfigRepos(repos: RepoConfig[]): void {
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) as Record<string, unknown>;
  raw.repos = repos;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(raw, null, 2) + "\n");
}

const audit = new Audit(path.join(DATA_DIR, "audit.jsonl"));
const caches = new Map<string, RelationCache>();
const snapshots = new Map<string, RepoSnapshot>();

function cacheFor(id: string): RelationCache {
  let c = caches.get(id);
  if (!c) {
    c = new RelationCache(path.join(DATA_DIR, "cache", `${id}.json`));
    caches.set(id, c);
  }
  return c;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function repoById(cfg: AppConfig, id: string) {
  const r = cfg.repos.find((x) => x.id === id);
  if (!r) throw new HttpError(404, `Repo sconosciuto: ${id}`);
  return r;
}

function forgetSnapshots(id: string): void {
  for (const k of [...snapshots.keys()]) if (k === id || k.startsWith(`${id}@`)) snapshots.delete(k);
}

async function snapshotFor(cfg: AppConfig, id: string, refresh: boolean, viewBase?: string): Promise<RepoSnapshot> {
  const repo = repoById(cfg, id);
  if (viewBase) assertBranchName(viewBase);
  const key = viewBase ? `${id}@${viewBase}` : id;
  if (!refresh && snapshots.has(key)) return snapshots.get(key)!;
  const snap = await analyzeRepo(repo, cfg.staleDays, cacheFor(id), viewBase);
  snapshots.set(key, snap);
  return snap;
}

async function readJson<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return (text ? JSON.parse(text) : {}) as T;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json"
};

function serveStatic(urlPath: string, res: http.ServerResponse): void {
  const rel = urlPath === "/" ? "/index.html" : urlPath;
  const file = path.normalize(path.join(WEB_DIR, rel));
  if (!file.startsWith(WEB_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
  fs.createReadStream(file).pipe(res);
}

type Handler = (ctx: { cfg: AppConfig; params: Record<string, string>; url: URL; req: http.IncomingMessage }) => Promise<unknown>;
const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];
function route(method: string, pattern: string, handler: Handler): void {
  const keys: string[] = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
  routes.push({ method, pattern: re, keys, handler });
}

route("GET", "/api/config", async ({ cfg }) => ({ staleDays: cfg.staleDays, repos: cfg.repos.map((r) => ({ ...r, path: r.path })) }));

route("GET", "/api/repos", async ({ cfg }) =>
  cfg.repos.map<RepoSummary>((r) => ({ id: r.id, name: r.name, path: r.path, exists: fs.existsSync(path.join(r.path, ".git")) }))
);

route("GET", "/api/repos/:id/snapshot", async ({ cfg, params, url }) =>
  snapshotFor(cfg, params.id, url.searchParams.get("refresh") === "1", url.searchParams.get("base") || undefined)
);

route("GET", "/api/repos/:id/commits", async ({ cfg, params, url }) => {
  const repo = repoById(cfg, params.id);
  const snap = await snapshotFor(cfg, params.id, false, url.searchParams.get("line") || undefined);
  const name = assertBranchName(url.searchParams.get("branch") ?? "");
  const b = snap.branches.find((x) => x.name === name);
  if (!b) throw new HttpError(404, "branch sconosciuto");
  const baseRef = b.primary?.baseRef;
  const range = baseRef && !b.isBase ? `${baseRef}..${b.tip.sha}` : b.tip.sha;
  const out = await git(repo.path, ["log", "-n", "30", "--format=%H%x1f%cI%x1f%an%x1f%s", range]);
  return lines(out).map<CommitInfo>((l) => {
    const [sha, date, author, subject] = l.split("\u001f");
    return { sha, date, author, subject };
  });
});

route("POST", "/api/repos/:id/fetch", async ({ cfg, params }) => {
  const repo = repoById(cfg, params.id);
  const res = await fetchRepo(repo, audit);
  forgetSnapshots(params.id);
  return res;
});

route("POST", "/api/repos/:id/actions/merge", async ({ cfg, params, req }) => {
  const repo = repoById(cfg, params.id);
  const body = await readJson<MergeRequest>(req);
  // Actions are judged against the line the user is looking at (sacred base or variant used as trunk).
  const snap = await snapshotFor(cfg, params.id, false, body.line || undefined);
  const res = await mergeBranch(repo, snap, body, audit);
  if (!res.dryRun) forgetSnapshots(params.id);
  return res;
});

route("POST", "/api/repos/:id/actions/delete", async ({ cfg, params, req }) => {
  const repo = repoById(cfg, params.id);
  const body = await readJson<DeleteRequest>(req);
  // Actions are judged against the line the user is looking at (sacred base or variant used as trunk).
  const snap = await snapshotFor(cfg, params.id, false, body.line || undefined);
  const res = await deleteBranch(repo, snap, body, audit);
  if (!res.dryRun) forgetSnapshots(params.id);
  return res;
});

route("POST", "/api/repos/:id/actions/branch", async ({ cfg, params, req }) => {
  const repo = repoById(cfg, params.id);
  const body = await readJson<CreateBranchRequest>(req);
  const snap = await snapshotFor(cfg, params.id, false);
  const res = await createBranch(repo, snap, body, audit);
  if (!res.dryRun) forgetSnapshots(params.id);
  return res;
});

route("POST", "/api/repos/:id/actions/restore", async ({ cfg, params, req }) => {
  const repo = repoById(cfg, params.id);
  const body = await readJson<RestoreRequest>(req);
  const snap = await snapshotFor(cfg, params.id, false);
  const res = await restoreBranch(repo, snap, body, audit);
  if (!res.dryRun) forgetSnapshots(params.id);
  return res;
});

// Directory browser for picking repositories to add (directories only, hidden and dependency folders skipped).
route("GET", "/api/fs/list", async ({ url, cfg }) => {
  const requested = url.searchParams.get("path") || (cfg.repos[0] ? path.dirname(cfg.repos[0].path) : os.homedir());
  const dir = path.resolve(requested);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new HttpError(404, `Cartella non trovata: ${dir}`);
  const skip = new Set(["node_modules", "Library", ".git", "Pods", "DerivedData"]);
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !skip.has(e.name))
    .map((e) => {
      const full = path.join(dir, e.name);
      return { name: e.name, path: full, isGit: fs.existsSync(path.join(full, ".git")) };
    })
    .sort((a, b) => Number(b.isGit) - Number(a.isGit) || a.name.localeCompare(b.name));
  const parent = path.dirname(dir);
  const listing: FsListing = { path: dir, parent: parent === dir ? null : parent, isGit: fs.existsSync(path.join(dir, ".git")), entries };
  return listing;
});

route("POST", "/api/config/repos", async ({ cfg, req }) => {
  const body = await readJson<AddRepoRequest>(req);
  const dir = path.resolve(body.path ?? "");
  if (!dir || !fs.existsSync(path.join(dir, ".git"))) throw new HttpError(400, `${dir} non è un repository git`);
  const inside = await gitTry(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok) throw new HttpError(400, `${dir} non è un repository git valido`);
  if (cfg.repos.some((r) => path.resolve(r.path) === dir)) throw new HttpError(409, "Repository già configurato");
  const name = (body.name?.trim() || path.basename(dir)).slice(0, 80);
  let id = (body.id?.trim() || name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "repo";
  while (cfg.repos.some((r) => r.id === id)) id += "-2";
  const repo: RepoConfig = {
    id,
    name,
    path: dir,
    baseBranches: body.baseBranches?.length ? body.baseBranches : ["develop", "devel", "master", "main"],
    protectedPatterns: body.protectedPatterns ?? ["develop", "devel", "master", "main", "release/*", "hotfix/*"]
  };
  saveConfigRepos([...cfg.repos, repo]);
  return repo;
});

route("DELETE", "/api/config/repos/:id", async ({ cfg, params }) => {
  const repo = repoById(cfg, params.id);
  saveConfigRepos(cfg.repos.filter((r) => r.id !== repo.id));
  forgetSnapshots(repo.id);
  return { ok: true };
});

route("GET", "/api/audit", async ({ url }) => {
  const repo = url.searchParams.get("repo");
  const all = audit.list(300);
  return repo ? all.filter((e) => e.repo === repo) : all;
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      const cfg = loadConfig();
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.pattern.exec(url.pathname);
        if (!m) continue;
        const params: Record<string, string> = {};
        r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
        const body = await r.handler({ cfg, params, url, req });
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(body));
        return;
      }
      throw new HttpError(404, `Nessuna route per ${req.method} ${url.pathname}`);
    }
    serveStatic(url.pathname, res);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[${new Date().toISOString()}] ${req.method} ${url.pathname} -> ${status}: ${message}`);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: message }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`⏳ Timekeeper listening on http://127.0.0.1:${PORT}  (config: ${CONFIG_FILE})`);
});
