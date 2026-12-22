import type { ActionResult, AddRepoRequest, AuditEntry, CommitInfo, CreateBranchRequest, DeleteRequest, FsListing, MergeRequest, RepoConfig, RepoSnapshot, RepoSummary, RestoreRequest } from "../../shared/types.ts";

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${method} ${url} -> ${res.status}`);
  return data;
}

export const api = {
  repos: () => call<RepoSummary[]>("GET", "/api/repos"),
  snapshot: (id: string, refresh = false, base?: string) => {
    const q = new URLSearchParams();
    if (refresh) q.set("refresh", "1");
    if (base) q.set("base", base);
    const qs = q.toString();
    return call<RepoSnapshot>("GET", `/api/repos/${encodeURIComponent(id)}/snapshot${qs ? "?" + qs : ""}`);
  },
  commits: (id: string, branch: string, line?: string) =>
    call<CommitInfo[]>("GET", `/api/repos/${encodeURIComponent(id)}/commits?branch=${encodeURIComponent(branch)}${line ? `&line=${encodeURIComponent(line)}` : ""}`),
  fetch: (id: string) => call<ActionResult>("POST", `/api/repos/${encodeURIComponent(id)}/fetch`),
  merge: (id: string, req: MergeRequest) => call<ActionResult>("POST", `/api/repos/${encodeURIComponent(id)}/actions/merge`, req),
  delete: (id: string, req: DeleteRequest) => call<ActionResult>("POST", `/api/repos/${encodeURIComponent(id)}/actions/delete`, req),
  branch: (id: string, req: CreateBranchRequest) => call<ActionResult>("POST", `/api/repos/${encodeURIComponent(id)}/actions/branch`, req),
  restore: (id: string, req: RestoreRequest) => call<ActionResult>("POST", `/api/repos/${encodeURIComponent(id)}/actions/restore`, req),
  fsList: (dir?: string) => call<FsListing>("GET", `/api/fs/list${dir ? `?path=${encodeURIComponent(dir)}` : ""}`),
  addRepo: (req: AddRepoRequest) => call<RepoConfig>("POST", "/api/config/repos", req),
  removeRepo: (id: string) => call<{ ok: boolean }>("DELETE", `/api/config/repos/${encodeURIComponent(id)}`),
  audit: (repo?: string) => call<AuditEntry[]>("GET", `/api/audit${repo ? `?repo=${encodeURIComponent(repo)}` : ""}`)
};
