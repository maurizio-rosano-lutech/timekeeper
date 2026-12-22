import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ActionPlan, ActionResult, AuditEntry, CreateBranchRequest, DeleteRequest, MergeRequest, RepoConfig, RepoSnapshot, RestoreRequest } from "../shared/types.ts";
import { assertBranchName, git, gitTry, lines } from "./git.ts";
import { globToRegExp } from "./analyze.ts";

export class Audit {
  private file: string;
  constructor(file: string) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  append(entry: AuditEntry): void {
    fs.appendFileSync(this.file, JSON.stringify(entry) + "\n");
  }
  list(limit = 200): AuditEntry[] {
    try {
      const all = lines(fs.readFileSync(this.file, "utf8")).map((l) => JSON.parse(l) as AuditEntry);
      return all.slice(-limit).reverse();
    } catch {
      return [];
    }
  }
}

function isProtected(cfg: RepoConfig, name: string): boolean {
  return cfg.protectedPatterns.some((p) => globToRegExp(p).test(name));
}

function fmt(args: string[]): string {
  return "git " + args.map((a) => (/[\s"'$]/.test(a) ? JSON.stringify(a) : a)).join(" ");
}

/** Execute a sequence of git commands in order, collecting output. Stops at the first failure. */
async function runAll(cwd: string, steps: string[][], output: string[]): Promise<string | undefined> {
  for (const args of steps) {
    output.push(`$ ${fmt(args)}`);
    const r = await gitTry(cwd, args);
    const text = (r.stdout + r.stderr).trim();
    if (text) output.push(text);
    if (!r.ok) return `Comando fallito: ${fmt(args)}`;
  }
  return undefined;
}

export async function fetchRepo(cfg: RepoConfig, audit: Audit): Promise<ActionResult> {
  const plan: ActionPlan = { title: `Sincronizza ${cfg.name}`, commands: ["git fetch --prune --all"], warnings: [] };
  const output: string[] = [];
  const error = await runAll(cfg.path, [["fetch", "--prune", "--all"]], output);
  audit.append({ ts: new Date().toISOString(), repo: cfg.id, action: "fetch", params: {}, ok: !error, summary: error ?? "fetch --prune ok" });
  return { ok: !error, dryRun: false, plan, output, error };
}

export async function deleteBranch(cfg: RepoConfig, snap: RepoSnapshot, req: DeleteRequest, audit: Audit): Promise<ActionResult> {
  const name = assertBranchName(req.branch);
  const info = snap.branches.find((b) => b.name === name);
  const plan: ActionPlan = { title: `Pota il branch ${name}`, commands: [], warnings: [] };
  const fail = (error: string): ActionResult => ({ ok: false, dryRun: !!req.dryRun, plan, output: [], error });

  if (!info) return fail(`Branch sconosciuto: ${name}. Ricarica l'analisi.`);
  if (info.isBase || isProtected(cfg, name)) return fail(`${name} è un branch protetto: non può essere eliminato da qui.`);
  if (info.isLine) return fail(`${name} è la linea in vista: torna a develop o scegli un'altra linea prima di eliminarlo.`);
  if (name === snap.headBranch && req.scope !== "remote") return fail(`${name} è il branch attualmente in checkout nel repository: cambia branch prima di eliminarlo.`);

  const steps: string[][] = [];
  const wantLocal = (req.scope === "local" || req.scope === "both") && !!info.local;
  const wantRemote = (req.scope === "remote" || req.scope === "both") && !!info.remote && !!snap.remote;
  if (!wantLocal && !wantRemote) return fail("Nulla da eliminare con lo scope richiesto.");

  const merged = info.relations.some((r) => r.merged);
  if (!merged && !req.force) {
    plan.warnings.push(`Il branch ha ${info.primary?.ahead ?? "?"} commit non confluiti in ${info.primary?.base ?? snap.primaryBase}. Serve l'opzione "forza" per eliminarlo.`);
    if (wantLocal) plan.commands.push(fmt(["branch", "-d", name]) + "  # verrà rifiutato da git");
    if (wantRemote) plan.commands.push(fmt(["push", snap.remote!, "--delete", name]));
    return { ok: false, dryRun: !!req.dryRun, plan, output: [], error: "Branch non confluito: conferma con l'opzione forza." };
  }
  if (!merged && req.force) plan.warnings.push(`ATTENZIONE: ${info.primary?.ahead ?? "?"} commit andranno persi (recuperabili dal reflog per un periodo limitato).`);
  if (info.localVsRemote && info.localVsRemote.ahead > 0 && wantLocal) {
    plan.warnings.push(`La copia locale ha ${info.localVsRemote.ahead} commit non presenti sul remoto.`);
  }
  if (wantLocal) steps.push(["branch", req.force ? "-D" : "-d", name]);
  if (wantRemote) steps.push(["push", snap.remote!, "--delete", name]);
  plan.commands = steps.map(fmt);

  if (req.dryRun) return { ok: true, dryRun: true, plan, output: [] };

  const output: string[] = [];
  const error = await runAll(cfg.path, steps, output);
  audit.append({
    ts: new Date().toISOString(),
    repo: cfg.id,
    action: "delete",
    // The tips are what makes a prune reversible (see restoreBranch).
    params: { branch: name, scope: req.scope, force: !!req.force, localSha: wantLocal ? info.local?.sha : undefined, remoteSha: wantRemote ? info.remote?.sha : undefined },
    ok: !error,
    summary: error ?? `deleted ${name} (${req.scope})`
  });
  return { ok: !error, dryRun: false, plan, output, error };
}

/**
 * Merge `branch` into `into` without touching the user's working copy: the merge is performed in a
 * temporary detached worktree based on the remote tip of `into`, then pushed (optional) and the local
 * `into` ref is fast-forwarded when safe.
 */
export async function mergeBranch(cfg: RepoConfig, snap: RepoSnapshot, req: MergeRequest, audit: Audit): Promise<ActionResult> {
  const name = assertBranchName(req.branch);
  const into = assertBranchName(req.into);
  const src = snap.branches.find((b) => b.name === name);
  const dst = snap.branches.find((b) => b.name === into);
  const plan: ActionPlan = { title: `Riconverge ${name} in ${into}`, commands: [], warnings: [] };
  const fail = (error: string): ActionResult => ({ ok: false, dryRun: !!req.dryRun, plan, output: [], error });

  if (!src || !dst) return fail("Branch sorgente o destinazione sconosciuto. Ricarica l'analisi.");
  if (name === into) return fail("Sorgente e destinazione coincidono.");
  // Any branch can receive a merge; for the sacred bases the analysis already knows whether it is merged,
  // for the others we ask git directly.
  const rel = src.relations.find((r) => r.base === into);
  const already = rel ? rel.merged : (await gitTry(cfg.path, ["merge-base", "--is-ancestor", src.tip.sha, dst.tip.sha])).ok;
  if (already) return fail(`${name} è già confluito in ${into}.`);
  // The view line is a temporary trunk: merging into it is treated like merging into a sacred base.
  const trunk = snap.bases.includes(into) || into === snap.viewBase;
  if (!trunk) plan.warnings.push(`${into} non è una timeline di base: il merge resta su quella variante finché lei stessa non confluisce.`);

  // Optional prune of the source once it has reached the chosen sacred line.
  const pruneSteps: string[][] = [];
  if (req.deleteAfter) {
    if (!trunk) return fail("L'eliminazione automatica è disponibile solo per il merge in una timeline di base o nella linea in vista.");
    if (src.isBase || isProtected(cfg, name)) return fail(`${name} è un branch protetto: non può essere eliminato dopo il merge.`);
    if (!req.push) return fail("L'eliminazione automatica richiede il push: senza push il merge esisterebbe solo in locale.");
    if (src.local) {
      if (name === snap.headBranch) plan.warnings.push(`${name} è in checkout: la copia locale non verrà eliminata.`);
      else if (src.localVsRemote && src.localVsRemote.ahead > 0) plan.warnings.push(`La copia locale di ${name} ha commit non pushati: non verrà eliminata.`);
      else pruneSteps.push(["branch", "-D", name]);
    }
    if (src.remote && snap.remote) pruneSteps.push(["push", snap.remote, "--delete", name]);
    if (pruneSteps.length === 0) plan.warnings.push(`Nessuna copia di ${name} da eliminare dopo il merge.`);
  }

  const remote = snap.remote;
  const srcRef = src.remote && remote ? `${remote}/${name}` : name;
  const dstRef = dst.remote && remote ? `${remote}/${into}` : into;
  if (req.push && (!remote || !dst.remote)) return fail(`Impossibile fare push: ${into} non ha un remoto.`);
  if (src.localVsRemote && src.localVsRemote.ahead > 0) {
    plan.warnings.push(`La copia locale di ${name} ha ${src.localVsRemote.ahead} commit non pushati: verrà mergiata la versione remota (${srcRef}).`);
  }
  if (dst.local && dst.localVsRemote && dst.localVsRemote.ahead > 0) {
    plan.warnings.push(`La copia locale di ${into} ha commit non pushati: non verrà aggiornata automaticamente.`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "timekeeper-"));
  const message = `Merge branch '${name}' into ${into}`;
  const inTmp = (args: string[]): string[] => ["-C", tmp, ...args];
  const steps: string[][] = [
    ["worktree", "add", "--detach", tmp, dstRef],
    inTmp(["merge", "--no-ff", "--no-edit", "-m", message, srcRef])
  ];
  if (req.push) steps.push(inTmp(["push", remote!, `HEAD:refs/heads/${into}`]));
  plan.commands = steps.map((s) => fmt(s).replace(tmp, "<tmp-worktree>"));
  plan.commands.push(
    dst.local
      ? `# aggiorna ${into} locale in fast-forward (solo se sicuro)`
      : `# ${into} non esiste in locale: nessun aggiornamento locale`
  );
  plan.commands.push("git worktree remove --force <tmp-worktree>");
  if (pruneSteps.length) plan.commands.push(`# solo se merge e push riescono: pota ${name}`, ...pruneSteps.map(fmt));
  if (!req.push) plan.warnings.push("Senza push il merge resta solo nel repository locale: ricordati di pubblicarlo.");

  if (req.dryRun) {
    fs.rmSync(tmp, { recursive: true, force: true });
    return { ok: true, dryRun: true, plan, output: [] };
  }

  const output: string[] = [];
  let error: string | undefined;
  try {
    error = await runAll(cfg.path, steps.slice(0, 2), output);
    if (error) {
      const conflicts = await gitTry(tmp, ["diff", "--name-only", "--diff-filter=U"]);
      if (conflicts.stdout.trim()) {
        error = `Conflitti di merge in: ${lines(conflicts.stdout).join(", ")}`;
        output.push("Conflitti: " + lines(conflicts.stdout).join(", "));
      }
      await gitTry(tmp, ["merge", "--abort"]);
    } else {
      const newSha = (await git(tmp, ["rev-parse", "HEAD"])).trim();
      output.push(`Merge commit: ${newSha}`);
      if (req.push) error = await runAll(cfg.path, [steps[2]], output);
      if (!error && dst.local) {
        const base = dst.local.sha;
        const isAncestor = await gitTry(cfg.path, ["merge-base", "--is-ancestor", base, newSha]);
        if (!isAncestor.ok) {
          output.push(`${into} locale non è fast-forwardabile: aggiornalo manualmente (git pull).`);
        } else if (snap.headBranch === into) {
          if (snap.dirty) output.push(`${into} è in checkout con modifiche locali: aggiornalo con git pull quando hai finito.`);
          else {
            const ff = await runAll(cfg.path, [["merge", "--ff-only", newSha]], output);
            if (ff) output.push(`Fast-forward locale fallito: ${ff}`);
          }
        } else {
          const up = await runAll(cfg.path, [["update-ref", `refs/heads/${into}`, newSha, base]], output);
          if (!up) output.push(`${into} locale aggiornato a ${newSha.slice(0, 10)}`);
        }
      }
    }
  } finally {
    await gitTry(cfg.path, ["worktree", "remove", "--force", tmp]);
    fs.rmSync(tmp, { recursive: true, force: true });
    await gitTry(cfg.path, ["worktree", "prune"]);
  }

  // Prune only after a successful, pushed merge; a failure here does not undo the merge.
  let pruned = false;
  if (!error && pruneSteps.length) {
    const pruneError = await runAll(cfg.path, pruneSteps, output);
    if (pruneError) output.push(`Merge riuscito, ma eliminazione di ${name} fallita: ${pruneError}`);
    else {
      pruned = true;
      output.push(`${name} potato dopo il merge.`);
    }
  }

  audit.append({
    ts: new Date().toISOString(),
    repo: cfg.id,
    action: "merge",
    params: {
      branch: name,
      into,
      push: req.push,
      deleteAfter: !!req.deleteAfter,
      localSha: pruned && pruneSteps.some((st) => st[0] === "branch") ? src.local?.sha : undefined,
      remoteSha: pruned && pruneSteps.some((st) => st[0] === "push") ? src.remote?.sha : undefined
    },
    ok: !error,
    summary: error ?? `merged ${name} into ${into}${req.push ? " (pushed)" : ""}${pruned ? ", branch pruned" : ""}`
  });
  return { ok: !error, dryRun: false, plan, output, error };
}

/** Recreate a pruned branch at a recorded SHA (the "undo" of a prune), optionally publishing it again. */
export async function restoreBranch(cfg: RepoConfig, snap: RepoSnapshot, req: RestoreRequest, audit: Audit): Promise<ActionResult> {
  const name = assertBranchName(req.branch);
  const sha = String(req.sha ?? "").trim().toLowerCase();
  const plan: ActionPlan = { title: `Ripristina ${name}`, commands: [], warnings: [] };
  const fail = (error: string): ActionResult => ({ ok: false, dryRun: !!req.dryRun, plan, output: [], error });

  if (!/^[0-9a-f]{7,40}$/.test(sha)) return fail("SHA non valido.");
  if (snap.branches.some((b) => b.name === name)) return fail(`Esiste già un branch chiamato ${name}: il nome è stato riutilizzato, ripristino annullato.`);
  const exists = await gitTry(cfg.path, ["cat-file", "-e", `${sha}^{commit}`]);
  if (!exists.ok) return fail(`Il commit ${sha.slice(0, 10)} non è più presente nel repository locale (probabilmente rimosso da git gc): ripristino impossibile da qui.`);
  if (req.push && !snap.remote) return fail("Nessun remoto configurato: impossibile pubblicare il branch ripristinato.");

  const steps: string[][] = [["branch", "--no-track", name, sha]];
  if (req.push) steps.push(["push", snap.remote!, `${sha}:refs/heads/${name}`]);
  plan.commands = steps.map(fmt);
  if (!req.push) plan.warnings.push("Il branch verrà ricreato solo in locale.");
  if (req.dryRun) return { ok: true, dryRun: true, plan, output: [] };

  const output: string[] = [];
  const error = await runAll(cfg.path, steps, output);
  audit.append({
    ts: new Date().toISOString(),
    repo: cfg.id,
    action: "restore",
    params: { branch: name, sha, push: req.push },
    ok: !error,
    summary: error ?? `restored ${name} at ${sha.slice(0, 10)}${req.push ? " (pushed)" : ""}`
  });
  return { ok: !error, dryRun: false, plan, output, error };
}

/** Create a new branch from any existing branch (remote tip preferred), optionally push and check it out. */
export async function createBranch(cfg: RepoConfig, snap: RepoSnapshot, req: CreateBranchRequest, audit: Audit): Promise<ActionResult> {
  const name = assertBranchName(req.name);
  const from = assertBranchName(req.from);
  const src = snap.branches.find((b) => b.name === from);
  const plan: ActionPlan = { title: `Nuova variante ${name} da ${from}`, commands: [], warnings: [] };
  const fail = (error: string): ActionResult => ({ ok: false, dryRun: !!req.dryRun, plan, output: [], error });

  if (!src) return fail(`Branch di partenza sconosciuto: ${from}. Ricarica l'analisi.`);
  if (snap.branches.some((b) => b.name === name)) return fail(`Esiste già un branch chiamato ${name}.`);
  const remote = snap.remote;
  const fromRef = src.remote && remote ? `${remote}/${from}` : from;
  if (req.push && !remote) return fail("Impossibile fare push: il repository non ha un remoto.");
  if (src.localVsRemote && src.localVsRemote.ahead > 0) plan.warnings.push(`La copia locale di ${from} ha ${src.localVsRemote.ahead} commit non pushati: si parte dalla versione remota (${fromRef}).`);
  if (req.checkout && snap.dirty) plan.warnings.push("Il repository ha modifiche locali: il checkout verrà saltato.");

  const steps: string[][] = [["branch", "--no-track", name, fromRef]];
  if (req.push) steps.push(["push", "-u", remote!, name]);
  const doCheckout = req.checkout && !snap.dirty;
  if (doCheckout) steps.push(["checkout", name]);
  plan.commands = steps.map(fmt);
  if (req.dryRun) return { ok: true, dryRun: true, plan, output: [] };

  const output: string[] = [];
  const error = await runAll(cfg.path, steps, output);
  audit.append({
    ts: new Date().toISOString(),
    repo: cfg.id,
    action: "branch",
    params: { name, from, push: req.push, checkout: doCheckout },
    ok: !error,
    summary: error ?? `created ${name} from ${fromRef}${req.push ? " (pushed)" : ""}${doCheckout ? " (checked out)" : ""}`
  });
  return { ok: !error, dryRun: false, plan, output, error };
}
