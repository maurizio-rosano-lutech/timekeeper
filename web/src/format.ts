import type { BranchInfo, BranchStatus, SuggestedAction } from "../../shared/types.ts";

export function esc(s: unknown): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function fmtDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleDateString("it-IT", { day: "2-digit", month: "short", year: "numeric" });
}

export function fmtAge(days: number): string {
  if (days === 0) return "oggi";
  if (days === 1) return "ieri";
  if (days < 30) return `${days} gg fa`;
  if (days < 365) return `${Math.round(days / 30)} mesi fa`;
  return `${(days / 365).toFixed(1)} anni fa`;
}

export function shortName(name: string): string {
  return name.replace(/^(feature|bugfix|hotfix|release)\//, "");
}

export const STATUS_LABEL: Record<BranchStatus, string> = {
  base: "Sacred timeline",
  release: "Release",
  merged: "Riconvergito",
  active: "Variante attiva",
  stale: "Nexus event · inattivo",
  gone: "Orfano (remoto rimosso)"
};

/** Rubber-stamp wording, TVA style. */
export const ACTION_LABEL: Record<SuggestedAction, string> = {
  delete: "Prune",
  merge: "Merge",
  review: "Review",
  keep: "Keep"
};

export function presence(b: BranchInfo): string {
  if (b.local && b.remote) return "locale + remoto";
  if (b.local) return "solo locale";
  return "solo remoto";
}
