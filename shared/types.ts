/** Shared contracts between server and web client. */

export interface RepoConfig {
  id: string;
  name: string;
  path: string;
  /** Candidate base branches in priority order; the first one that exists is the "sacred timeline". */
  baseBranches: string[];
  /** Glob-like patterns (only `*` supported) of branches that must never be deleted from the UI. */
  protectedPatterns: string[];
  staleDays?: number;
}

export interface AppConfig {
  staleDays: number;
  repos: RepoConfig[];
}

export interface RefInfo {
  sha: string;
  date: string; // ISO 8601
  author: string;
  subject: string;
}

export interface LocalRefInfo extends RefInfo {
  upstream?: string;
  upstreamGone?: boolean;
}

export interface BaseRelation {
  base: string;
  baseRef: string;
  merged: boolean;
  ahead: number; // commits on branch not in base
  behind: number; // commits on base not in branch
  commits: number; // commits authored on the branch since its fork point
  forkSha: string;
  forkDate: string;
  mergeSha?: string;
  mergeDate?: string;
  /** For a non-sacred view base: false when the branch only shares the base's ancestry (never forked from it nor merged into it). */
  related?: boolean;
}

export type BranchStatus = "base" | "release" | "merged" | "active" | "stale" | "gone";
export type SuggestedAction = "delete" | "merge" | "review" | "keep";

export interface BranchInfo {
  name: string;
  isBase: boolean;
  isProtected: boolean;
  local?: LocalRefInfo;
  remote?: RefInfo;
  /** Source of truth for analysis: remote tip when present, otherwise local. */
  tip: RefInfo;
  /** Divergence of the local branch versus its remote counterpart, when both exist. */
  localVsRemote?: { ahead: number; behind: number };
  relations: BaseRelation[];
  /** Relation used for status and suggestion: the sacred primary base, or the view line for branches on it. */
  primary?: BaseRelation;
  /** This branch is the variant currently used as temporary trunk (view line). */
  isLine?: boolean;
  /** With a view line: the branch was born from it or merged into it, so it is judged against the line. */
  onLine?: boolean;
  /** Nearest branch this one grew out of (same fork point from the base, shared history beyond it). */
  parent?: { name: string; forkSha: string; forkDate: string };
  status: BranchStatus;
  ageDays: number;
  lifetimeDays: number;
  suggestion: { action: SuggestedAction; reason: string };
}

export interface RepoStats {
  total: number;
  merged: number;
  stale: number;
  active: number;
  gone: number;
  release: number;
  localOnly: number;
}

export interface RepoSnapshot {
  repo: RepoConfig;
  generatedAt: string;
  headBranch: string;
  dirty: boolean;
  /** git user.name configured for this repository: used by the "my branches" filter. */
  me?: string;
  remote: string | null;
  bases: string[];
  primaryBase: string;
  /** Extra branch (not sacred) the relations were also computed against, when requested. */
  viewBase?: string;
  staleDays: number;
  branches: BranchInfo[];
  stats: RepoStats;
  timingMs: number;
}

export interface RepoSummary {
  id: string;
  name: string;
  path: string;
  exists: boolean;
}

export interface CommitInfo {
  sha: string;
  date: string;
  author: string;
  subject: string;
}

export interface ActionPlan {
  title: string;
  commands: string[];
  warnings: string[];
}

export interface ActionResult {
  ok: boolean;
  dryRun: boolean;
  plan: ActionPlan;
  output: string[];
  error?: string;
}

export interface MergeRequest {
  branch: string;
  into: string;
  push: boolean;
  /** Prune the source branch (local + remote) once the merge into a sacred base has been pushed. */
  deleteAfter?: boolean;
  /** View line in use: merging into it behaves like merging into a sacred base. */
  line?: string;
  dryRun?: boolean;
}

export interface DeleteRequest {
  branch: string;
  scope: "local" | "remote" | "both";
  force?: boolean;
  /** View line in use: a branch merged into it counts as merged. */
  line?: string;
  dryRun?: boolean;
}

/** Recreate a pruned branch at the SHA recorded in the audit log. */
export interface RestoreRequest {
  branch: string;
  sha: string;
  push: boolean;
  dryRun?: boolean;
}

export interface CreateBranchRequest {
  name: string;
  from: string;
  push: boolean;
  checkout: boolean;
  dryRun?: boolean;
}

export interface FsEntry {
  name: string;
  path: string;
  isGit: boolean;
}

export interface FsListing {
  path: string;
  parent: string | null;
  isGit: boolean;
  entries: FsEntry[];
}

export interface AddRepoRequest {
  path: string;
  name?: string;
  id?: string;
  baseBranches?: string[];
  protectedPatterns?: string[];
}

export interface AuditEntry {
  ts: string;
  repo: string;
  action: "merge" | "delete" | "fetch" | "branch" | "restore";
  params: Record<string, unknown>;
  ok: boolean;
  summary: string;
}
