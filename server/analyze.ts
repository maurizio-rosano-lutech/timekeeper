import fs from "node:fs";
import path from "node:path";
import type {
  BaseRelation,
  BranchInfo,
  BranchStatus,
  LocalRefInfo,
  RefInfo,
  RepoConfig,
  RepoSnapshot,
  RepoStats,
  SuggestedAction
} from "../shared/types.ts";
import { git, gitTry, lines, pMap } from "./git.ts";

interface RelCacheEntry {
  forkSha: string;
  ahead: number;
  behind: number;
  commits: number;
  mergeSha: string | null;
}

/** Persistent cache of expensive per-(base,tip) computations. Keys never change meaning, so entries never expire. */
export class RelationCache {
  private rel = new Map<string, RelCacheEntry>();
  private dates = new Map<string, string>();
  private dirty = false;
  private file: string;

  constructor(file: string) {
    this.file = file;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { rel: [string, RelCacheEntry][]; dates: [string, string][] };
      this.rel = new Map(raw.rel);
      this.dates = new Map(raw.dates);
    } catch {
      /* fresh cache */
    }
  }

  getRel(baseSha: string, tipSha: string): RelCacheEntry | undefined {
    return this.rel.get(`${baseSha}:${tipSha}`);
  }
  setRel(baseSha: string, tipSha: string, e: RelCacheEntry): void {
    this.rel.set(`${baseSha}:${tipSha}`, e);
    this.dirty = true;
  }
  getPair(a: string, b: string): string | undefined {
    return this.dates.get(`pair:${a}:${b}`);
  }
  setPair(a: string, b: string, mb: string): void {
    this.dates.set(`pair:${a}:${b}`, mb);
    this.dirty = true;
  }
  getAncestor(a: string, b: string): boolean | undefined {
    const v = this.dates.get(`anc:${a}:${b}`);
    return v === undefined ? undefined : v === "1";
  }
  setAncestor(a: string, b: string, yes: boolean): void {
    this.dates.set(`anc:${a}:${b}`, yes ? "1" : "0");
    this.dirty = true;
  }
  getDate(sha: string): string | undefined {
    return this.dates.get(sha);
  }
  setDate(sha: string, d: string): void {
    this.dates.set(sha, d);
    this.dirty = true;
  }
  save(): void {
    if (!this.dirty) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ rel: [...this.rel], dates: [...this.dates] }));
    this.dirty = false;
  }
}

const SEP = "\u001f";

interface RawRef {
  refname: string;
  sha: string;
  date: string;
  author: string;
  subject: string;
  upstream: string;
  track: string;
  symref: string;
}

async function listRefs(cwd: string): Promise<RawRef[]> {
  const fmt = ["%(refname)", "%(objectname)", "%(committerdate:iso-strict)", "%(authorname)", "%(subject)", "%(upstream:short)", "%(upstream:track)", "%(symref)"].join("%1f");
  const out = await git(cwd, ["for-each-ref", `--format=${fmt}`, "refs/heads", "refs/remotes"]);
  return lines(out).map((l) => {
    const [refname, sha, date, author, subject, upstream, track, symref] = l.split(SEP);
    return { refname, sha, date, author, subject, upstream, track, symref };
  });
}

export function globToRegExp(pattern: string): RegExp {
  const esc = pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${esc}$`);
}

function daysBetween(a: string, b: string): number {
  return Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86_400_000));
}

function classify(b: Omit<BranchInfo, "status" | "suggestion">, staleDays: number, primaryBase: string): { status: BranchStatus; suggestion: BranchInfo["suggestion"] } {
  const mergedInto = b.relations.filter((r) => r.merged).map((r) => r.base);
  const isRelease = /^(release|hotfix)\//.test(b.name);

  if (b.isBase) {
    return { status: "base", suggestion: { action: "keep", reason: "Timeline di base." } };
  }

  let status: BranchStatus;
  if (b.primary?.merged) status = "merged";
  else if (b.local?.upstreamGone && !b.remote) status = "gone";
  else if (isRelease) status = "release";
  else if (b.ageDays > staleDays) status = "stale";
  else status = "active";

  let action: SuggestedAction = "keep";
  let reason = "In lavorazione: ultimo commit recente.";

  if (status === "merged") {
    action = "delete";
    const when = b.primary?.mergeDate ? ` il ${b.primary.mergeDate.slice(0, 10)}` : "";
    reason = `Già confluito in ${mergedInto.join(", ")}${when}: può essere potato.`;
  } else if (status === "gone") {
    action = "delete";
    reason = "Il branch remoto è stato eliminato: resta solo la copia locale.";
  } else if (status === "release") {
    if (mergedInto.length > 0) {
      action = "review";
      reason = `Release confluita in ${mergedInto.join(", ")} ma non in ${primaryBase}: verificare il back-merge.`;
    } else {
      action = "keep";
      reason = "Timeline di release ancora aperta.";
    }
  } else if (status === "stale") {
    const ahead = b.primary?.ahead ?? 0;
    action = ahead > 0 ? "review" : "delete";
    reason =
      ahead > 0
        ? `Inattivo da ${b.ageDays} giorni con ${ahead} commit non confluiti: decidere se mergiare o eliminare.`
        : `Inattivo da ${b.ageDays} giorni e senza commit propri.`;
  } else if (status === "active") {
    const behind = b.primary?.behind ?? 0;
    if (behind > 100) {
      action = "review";
      reason = `Attivo ma ${behind} commit indietro rispetto a ${primaryBase}: conviene riallineare.`;
    }
  }

  if (b.isProtected && action === "delete") {
    action = "review";
    reason += " (branch protetto: eliminazione manuale)";
  }
  return { status, suggestion: { action, reason } };
}

export async function analyzeRepo(cfg: RepoConfig, defaultStaleDays: number, cache: RelationCache, viewBase?: string): Promise<RepoSnapshot> {
  const t0 = Date.now();
  const cwd = cfg.path;
  const staleDays = cfg.staleDays ?? defaultStaleDays;

  const inside = await gitTry(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok) throw new Error(`${cfg.path} non è un repository git`);

  const [headOut, statusOut, remotesOut, refs, userOut] = await Promise.all([
    gitTry(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]),
    git(cwd, ["status", "--porcelain"]),
    git(cwd, ["remote"]),
    listRefs(cwd),
    gitTry(cwd, ["config", "user.name"])
  ]);
  const headBranch = headOut.ok ? headOut.stdout.trim() : "HEAD";
  const me = userOut.ok ? userOut.stdout.trim() || undefined : undefined;
  const dirty = statusOut.trim().length > 0;
  const remotes = lines(remotesOut);
  const remote = remotes.includes("origin") ? "origin" : remotes[0] ?? null;

  const toRef = (r: RawRef): RefInfo => ({ sha: r.sha, date: r.date, author: r.author, subject: r.subject });
  const byName = new Map<string, { local?: LocalRefInfo; remote?: RefInfo }>();
  for (const r of refs) {
    if (r.symref) continue;
    if (r.refname.startsWith("refs/heads/")) {
      const name = r.refname.slice("refs/heads/".length);
      const e = byName.get(name) ?? {};
      e.local = { ...toRef(r), upstream: r.upstream || undefined, upstreamGone: r.track === "[gone]" };
      byName.set(name, e);
    } else if (remote && r.refname.startsWith(`refs/remotes/${remote}/`)) {
      const name = r.refname.slice(`refs/remotes/${remote}/`.length);
      const e = byName.get(name) ?? {};
      e.remote = toRef(r);
      byName.set(name, e);
    }
  }

  const bases = cfg.baseBranches.filter((b) => byName.has(b));
  if (bases.length === 0) throw new Error(`Nessuna base tra [${cfg.baseBranches.join(", ")}] esiste in ${cfg.name}`);
  const primaryBase = bases[0];
  // Any branch can be looked at as if it were the sacred line; only the configured bases stay sacred.
  const view = viewBase && byName.has(viewBase) && !bases.includes(viewBase) ? viewBase : undefined;
  const relBases = view ? [...bases, view] : bases;
  const baseRefOf = (b: string): string => (byName.get(b)?.remote ? `${remote}/${b}` : b);
  const baseShaOf = (b: string): string => (byName.get(b)!.remote ?? byName.get(b)!.local!).sha;

  // Bulk merged detection per base.
  const mergedSets = new Map<string, Set<string>>();
  await Promise.all(
    relBases.map(async (b) => {
      const out = await git(cwd, ["for-each-ref", "--merged", baseRefOf(b), "--format=%(objectname)", "refs/heads", "refs/remotes"]);
      mergedSets.set(b, new Set(lines(out)));
    })
  );

  const protectedRes = cfg.protectedPatterns.map(globToRegExp);
  const names = [...byName.keys()].sort();

  const partials = await pMap(
    names,
    async (name) => {
      const e = byName.get(name)!;
      const tip = e.remote ?? e.local!;
      const relations: BaseRelation[] = [];
      for (const b of relBases) {
        if (b === name) continue;
        const baseRef = baseRefOf(b);
        const baseSha = baseShaOf(b);
        let rel = cache.getRel(baseSha, tip.sha);
        if (!rel) {
          const mb = await gitTry(cwd, ["merge-base", baseSha, tip.sha]);
          let forkSha = mb.ok ? mb.stdout.trim() : "";
          const cnt = await git(cwd, ["rev-list", "--left-right", "--count", `${baseSha}...${tip.sha}`]);
          const [behind, ahead] = cnt.trim().split(/\s+/).map(Number);
          let mergeSha: string | null = null;
          if (mergedSets.get(b)!.has(tip.sha) || ahead === 0) {
            // Oldest merge commit descending from the tip = the commit that brought the branch into the base line.
            const mc = await gitTry(cwd, ["rev-list", "--ancestry-path", "--merges", "--reverse", `${tip.sha}..${baseSha}`]);
            mergeSha = mc.ok ? lines(mc.stdout)[0] ?? null : null;
            if (mergeSha) {
              // The real fork point is where the base line (first parent of the merge) and the tip diverged.
              const fp = await gitTry(cwd, ["merge-base", `${mergeSha}^1`, tip.sha]);
              if (fp.ok && fp.stdout.trim()) forkSha = fp.stdout.trim();
            }
          }
          const own = forkSha ? await gitTry(cwd, ["rev-list", "--count", `${forkSha}..${tip.sha}`]) : undefined;
          rel = { forkSha, ahead, behind, mergeSha, commits: own?.ok ? Number(own.stdout.trim()) : ahead };
          cache.setRel(baseSha, tip.sha, rel);
        }
        const merged = mergedSets.get(b)!.has(tip.sha) || rel.ahead === 0;
        relations.push({
          base: b,
          baseRef,
          merged,
          ahead: rel.ahead,
          behind: rel.behind,
          commits: rel.commits,
          forkSha: rel.forkSha,
          forkDate: "",
          mergeSha: rel.mergeSha ?? undefined
        });
      }
      let localVsRemote: BranchInfo["localVsRemote"];
      if (e.local && e.remote && e.local.sha !== e.remote.sha) {
        const cnt = await git(cwd, ["rev-list", "--left-right", "--count", `${e.remote.sha}...${e.local.sha}`]);
        const [behind, ahead] = cnt.trim().split(/\s+/).map(Number);
        localVsRemote = { ahead, behind };
      } else if (e.local && e.remote) {
        localVsRemote = { ahead: 0, behind: 0 };
      }
      return { name, e, tip, relations, localVsRemote };
    },
    8
  );

  // Parent detection: branches sharing the same fork point from the primary base may descend from one another.
  const parentOf = new Map<string, { name: string; forkSha: string }>();
  const groups = new Map<string, typeof partials>();
  for (const p of partials) {
    const rel = p.relations.find((r) => r.base === primaryBase);
    if (!rel?.forkSha || bases.includes(p.name)) continue;
    const g = groups.get(rel.forkSha) ?? [];
    g.push(p);
    groups.set(rel.forkSha, g);
  }
  for (const [forkSha, g] of groups) {
    if (g.length < 2 || g.length > 25) continue;
    const pairs: [typeof partials[number], typeof partials[number]][] = [];
    for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) pairs.push([g[i], g[j]]);
    const mbs = await pMap(
      pairs,
      async ([a, b]) => {
        let mb = cache.getPair(a.tip.sha, b.tip.sha);
        if (mb === undefined) {
          const r = await gitTry(cwd, ["merge-base", a.tip.sha, b.tip.sha]);
          mb = r.ok ? r.stdout.trim() : "";
          cache.setPair(a.tip.sha, b.tip.sha, mb);
        }
        return mb;
      },
      8
    );
    const commitsOf = (p: typeof partials[number]): number => p.relations.find((r) => r.base === primaryBase)?.commits ?? 0;
    const best = new Map<string, { parent: string; mb: string; score: number }>();
    pairs.forEach(([a, b], i) => {
      const mb = mbs[i];
      if (!mb || mb === forkSha) return; // no shared history beyond the base fork point
      // The parent is the branch whose tip is the shared commit, otherwise the longer-lived one.
      let parent = a, child = b;
      if (mb === b.tip.sha || (mb !== a.tip.sha && commitsOf(b) > commitsOf(a))) {
        parent = b;
        child = a;
      }
      const score = commitsOf(parent);
      const cur = best.get(child.name);
      if (!cur || score < cur.score) best.set(child.name, { parent: parent.name, mb, score });
    });
    for (const [child, v] of best) parentOf.set(child, { name: v.parent, forkSha: v.mb });
  }
  // Break accidental cycles (A parent of B and B parent of A).
  for (const [child, v] of parentOf) if (parentOf.get(v.name)?.name === child) parentOf.delete(child);

  // For a view base, tell the branches that really belong to its life (forked from its own commits, or merged
  // into it after it was born) from the ones that merely share the trunk history before its fork point.
  if (view) {
    const viewRel = partials.find((p) => p.name === view)?.relations.find((r) => r.base === primaryBase);
    const viewFork = viewRel?.forkSha ?? "";
    const viewMerge = viewRel?.merged ? viewRel.mergeSha ?? null : null;
    const isAncestor = async (anc: string, sha: string): Promise<boolean> => {
      let v = cache.getAncestor(anc, sha);
      if (v === undefined) {
        v = (await gitTry(cwd, ["merge-base", "--is-ancestor", anc, sha])).ok;
        cache.setAncestor(anc, sha, v);
      }
      return v;
    };
    await pMap(
      partials.filter((p) => p.name !== view),
      async (p) => {
        const r = p.relations.find((x) => x.base === view);
        if (!r) return;
        if (bases.includes(p.name)) {
          r.related = false; // a sacred line is never a child of a variant
          return;
        }
        if (!viewFork) {
          r.related = true; // the view base has no fork point from the trunk: everything is on its line
          return;
        }
        if (!viewMerge) {
          // Long-lived line still open (e.g. a project trunk that keeps merging the latest RCs): its fork point from
          // the trunk moves forward at every alignment, so it cannot date the line's birth. A branch belongs to the
          // line when it shares commits that exist only on the line, or was merged into it outside the trunk.
          const trunkTip = baseShaOf(primaryBase);
          const lineOnly = async (sha: string | null | undefined): Promise<boolean> => !!sha && !(await isAncestor(sha, trunkTip));
          r.related = (await lineOnly(r.forkSha)) || (r.merged && (await lineOnly(r.mergeSha)));
          return;
        }
        const after = async (sha: string | null | undefined): Promise<boolean> => !!sha && sha !== viewFork && (await isAncestor(viewFork, sha));
        // Once the view base is merged into the trunk, branches cut from the trunk afterwards inherit its
        // commits without ever having been created from it.
        const trunkFork = p.relations.find((x) => x.base === primaryBase)?.forkSha;
        const viaTrunk = !!viewMerge && !!trunkFork && (await isAncestor(viewMerge, trunkFork));
        r.related = ((await after(r.forkSha)) && !viaTrunk) || (r.merged && (await after(r.mergeSha)));
      },
      8
    );
  }

  // Resolve commit dates (fork points and merge commits) in one batch.
  const wanted = new Set<string>();
  for (const v of parentOf.values()) if (!cache.getDate(v.forkSha)) wanted.add(v.forkSha);
  for (const p of partials) for (const r of p.relations) {
    if (r.forkSha && !cache.getDate(r.forkSha)) wanted.add(r.forkSha);
    if (r.mergeSha && !cache.getDate(r.mergeSha)) wanted.add(r.mergeSha);
  }
  if (wanted.size > 0) {
    const out = await git(cwd, ["log", "--no-walk=unsorted", "--format=%H%x1f%cI", ...wanted]);
    for (const l of lines(out)) {
      const [sha, d] = l.split(SEP);
      cache.setDate(sha, d);
    }
  }
  cache.save();

  const now = new Date().toISOString();
  const branches: BranchInfo[] = partials.map((p) => {
    for (const r of p.relations) {
      r.forkDate = cache.getDate(r.forkSha) ?? p.tip.date;
      r.mergeDate = r.mergeSha ? cache.getDate(r.mergeSha) : r.merged ? p.tip.date : undefined;
    }
    const isBase = bases.includes(p.name);
    // With a view line the line acts as a temporary trunk: branches on it are judged against it, like develop.
    const lineRel = view ? p.relations.find((r) => r.base === view) : undefined;
    const onLine = !!lineRel && lineRel.related === true && !isBase;
    const primary = onLine ? lineRel : p.relations.find((r) => r.base === primaryBase);
    const end = primary?.mergeDate ?? p.tip.date;
    const partial = {
      name: p.name,
      isBase,
      isProtected: protectedRes.some((re) => re.test(p.name)),
      local: p.e.local,
      remote: p.e.remote,
      tip: p.tip,
      localVsRemote: p.localVsRemote,
      relations: p.relations,
      primary,
      isLine: p.name === view || undefined,
      onLine: onLine || undefined,
      parent: parentOf.has(p.name) ? { ...parentOf.get(p.name)!, forkDate: cache.getDate(parentOf.get(p.name)!.forkSha) ?? p.tip.date } : undefined,
      ageDays: daysBetween(p.tip.date, now),
      lifetimeDays: primary ? daysBetween(primary.forkDate, end) : 0
    };
    const { status, suggestion } = classify(partial, staleDays, onLine ? view! : primaryBase);
    return { ...partial, status, suggestion };
  });

  // Counters describe what is in view: the whole repository, or only the branches on the view line.
  const pool = branches.filter((b) => !b.isBase && (view ? b.onLine : true));
  const stats: RepoStats = {
    total: pool.length,
    merged: pool.filter((b) => b.status === "merged").length,
    stale: pool.filter((b) => b.status === "stale").length,
    active: pool.filter((b) => b.status === "active").length,
    gone: pool.filter((b) => b.status === "gone").length,
    release: pool.filter((b) => b.status === "release").length,
    localOnly: pool.filter((b) => b.local && !b.remote).length
  };

  return {
    repo: cfg,
    generatedAt: now,
    headBranch,
    dirty,
    me,
    remote,
    bases,
    primaryBase,
    viewBase: view,
    staleDays,
    branches,
    stats,
    timingMs: Date.now() - t0
  };
}
