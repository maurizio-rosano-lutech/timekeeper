import type { ActionResult, AuditEntry, BranchInfo, CommitInfo, DeleteRequest, RepoSnapshot, RepoSummary, SuggestedAction } from "../../shared/types.ts";
import { api } from "./api.ts";
import { ACTION_LABEL, STATUS_LABEL, esc, fmtAge, fmtDate, presence, shortName } from "./format.ts";
import { initMascot, mood, say } from "./mascot.ts";
import { markPruning, renderTimeline } from "./timeline.ts";

type StatusFilter = "active" | "stale" | "gone";
type Filter = "all" | SuggestedAction | "merged" | "mine" | StatusFilter;
const STATUS_FILTERS: Record<StatusFilter, string> = { active: "Attive", stale: "Nexus", gone: "Orfane" };
type Range = "30" | "90" | "180" | "365" | "all" | "custom";
type Sort = "name" | "recent" | "oldest" | "commits" | "behind";

/** Local calendar day as YYYY-MM-DD (the value format of date inputs). */
function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface State {
  repos: RepoSummary[];
  repoId: string | null;
  snap: RepoSnapshot | null;
  selected: string | null;
  filter: Filter;
  search: string;
  range: Range;
  sort: Sort;
  /** Custom period (YYYY-MM-DD), used when range is "custom". */
  from: string;
  to: string;
  base: string | null;
  checked: Set<string>;
  commits: CommitInfo[] | null;
  loading: boolean;
}

const state: State = {
  repos: [],
  repoId: localStorage.getItem("tk.repo"),
  snap: null,
  selected: null,
  filter: "all",
  search: "",
  range: (localStorage.getItem("tk.range") as Range) || "180",
  sort: (localStorage.getItem("tk.sort") as Sort) || "name",
  from: localStorage.getItem("tk.from") || isoDay(new Date(Date.now() - 30 * 86_400_000)),
  to: localStorage.getItem("tk.to") || isoDay(new Date()),
  base: null,
  checked: new Set(),
  commits: null,
  loading: false
};

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const headerEl = $("header-dyn");
const listEl = $("list");
const timelineEl = $("timeline");
const drawerEl = $("drawer");
const modalEl = $("modal");
const toastsEl = $("toasts");

/* ------------------------------------------------------------------ helpers */

function toast(msg: string, kind: "ok" | "err" = "ok"): void {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.textContent = msg;
  toastsEl.appendChild(t);
  setTimeout(() => t.remove(), kind === "err" ? 9000 : 5000);
  if (kind === "err") mood("dizzy", 1600);
  say(msg, kind === "err" ? 6000 : 3600);
}

/** Branches whose last author is the git user configured in the repository. */
function isMine(b: BranchInfo): boolean {
  const me = state.snap?.me?.toLowerCase();
  return !!me && b.tip.author.toLowerCase() === me;
}

function setFilter(f: Filter): void {
  state.filter = f;
  renderHeader();
  renderList();
  renderTimelineView();
}

function matchesFilter(b: BranchInfo): boolean {
  if (!inPool(b)) return false;
  if (state.search) {
    const q = state.search.toLowerCase();
    if (!b.name.toLowerCase().includes(q) && !b.tip.author.toLowerCase().includes(q)) return false;
  }
  if (state.filter === "all") return true;
  if (state.filter === "merged") return b.status === "merged";
  if (state.filter === "mine") return isMine(b);
  if (state.filter in STATUS_FILTERS) return b.status === state.filter;
  return b.suggestion.action === state.filter;
}

function rangeDates(): { from: Date; to: Date } {
  if (state.range === "custom") {
    // Whole days in local time; a reversed period is read the right way round.
    let [a, b] = [state.from, state.to].sort();
    if (!a) a = b;
    const from = new Date(`${a}T00:00:00`);
    const to = new Date(`${b}T23:59:59`);
    if (!isNaN(from.getTime()) && !isNaN(to.getTime())) return { from, to };
  }
  const to = new Date();
  to.setDate(to.getDate() + 4);
  const from = new Date();
  if (state.range === "all" && state.snap) {
    const min = Math.min(...state.snap.branches.filter((b) => b.primary).map((b) => new Date(b.primary!.forkDate).getTime()));
    from.setTime(isFinite(min) ? min : from.getTime() - 365 * 86_400_000);
    from.setDate(from.getDate() - 7);
  } else {
    from.setDate(from.getDate() - Number(state.range === "all" || state.range === "custom" ? 365 : state.range));
  }
  return { from, to };
}

function canPrune(b: BranchInfo): boolean {
  return !b.isBase && !b.isProtected && !b.isLine;
}

/** Branches the registry works on: all of them, or only those on the variant used as trunk (view line). */
function inPool(b: BranchInfo): boolean {
  if (b.isBase || b.isLine) return false;
  return state.snap?.viewBase ? !!b.onLine : true;
}

/** The variant used as temporary trunk, when one is in view. */
function lineName(): string | undefined {
  const s = state.snap;
  return s?.viewBase && currentBase() === s.viewBase ? s.viewBase : undefined;
}

/* ------------------------------------------------------------------ render */

function renderHeader(): void {
  const s = state.snap;
  headerEl.innerHTML = `
    <div class="tabs">${state.repos
      .map((r) => `<div class="tab ${r.id === state.repoId ? "active" : ""}" data-repo="${esc(r.id)}" title="${esc(r.path)}">${esc(r.name)}${r.exists ? "" : " ⚠"}</div>`)
      .join("")}</div>
    <div class="spacer"></div>
    ${
      s
        ? `<div class="stats">
            <span class="chip"><span class="dot base"></span>${esc(s.primaryBase)}${s.bases.length > 1 ? ` <span class="meta">+ ${esc(s.bases.slice(1).join(", "))}</span>` : ""}</span>
            ${s.viewBase && currentBase() === s.viewBase ? `<span class="chip view" title="Linea in vista: non è una base sacra"><span class="dot active"></span>vista <b>${esc(shortName(s.viewBase))}</b></span>` : ""}
            <span class="chip filterable ${state.filter === "active" ? "on" : ""}" data-chip-filter="active" role="button" tabindex="0" aria-pressed="${state.filter === "active"}" title="Varianti attive · clic per filtrare la lista"><span class="dot active"></span>attive <b>${s.stats.active}</b></span>
            <span class="chip filterable ${state.filter === "merged" ? "on" : ""}" data-chip-filter="merged" role="button" tabindex="0" aria-pressed="${state.filter === "merged"}" title="Già riconvergite nella sacred timeline · clic per filtrare la lista"><span class="dot merged"></span>riconvergite <b>${s.stats.merged}</b></span>
            <span class="chip filterable ${state.filter === "stale" ? "on" : ""}" data-chip-filter="stale" role="button" tabindex="0" aria-pressed="${state.filter === "stale"}" title="Nexus event: inattive e non confluite · clic per filtrare la lista"><span class="dot stale"></span>nexus <b>${s.stats.stale}</b></span>
            <span class="chip filterable ${state.filter === "gone" ? "on" : ""}" data-chip-filter="gone" role="button" tabindex="0" aria-pressed="${state.filter === "gone"}" title="Solo locali con remoto rimosso · clic per filtrare la lista"><span class="dot gone"></span>orfane <b>${s.stats.gone}</b></span>
            <span class="chip filterable ${state.filter === "all" ? "on" : ""}" data-chip-filter="all" role="button" tabindex="0" aria-pressed="${state.filter === "all"}" title="Tutte le varianti · clic per filtrare la lista">varianti <b>${s.stats.total}</b></span>
          </div>
          <div class="meta">HEAD <b style="color:var(--fg)">${esc(s.headBranch)}</b>${s.dirty ? ' · <span class="warn">modifiche locali</span>' : ""} · analisi ${new Date(s.generatedAt).toLocaleTimeString("it-IT")} (${s.timingMs} ms)</div>`
        : ""
    }
    <div class="controls">
      ${
        s
          ? `<label class="meta" style="display:inline-flex;align-items:center;gap:6px">Linea <select id="base" title="Quale branch usare come linea centrale: le basi sacre, o qualsiasi variante per vedere cosa è nato da lei o confluito in lei">
              <optgroup label="Sacred">${s.bases.map((b) => `<option value="${esc(b)}" ${currentBase() === b ? "selected" : ""}>${esc(b)}</option>`).join("")}</optgroup>
              <optgroup label="Varianti">${s.branches
                .filter((b) => !b.isBase)
                .map((b) => `<option value="${esc(b.name)}" ${currentBase() === b.name ? "selected" : ""}>${esc(b.name)}</option>`)
                .join("")}</optgroup>
            </select></label>`
          : ""
      }
      <select id="range" title="Intervallo temporale">
        <option value="30" ${state.range === "30" ? "selected" : ""}>30 giorni</option>
        <option value="90" ${state.range === "90" ? "selected" : ""}>90 giorni</option>
        <option value="180" ${state.range === "180" ? "selected" : ""}>6 mesi</option>
        <option value="365" ${state.range === "365" ? "selected" : ""}>1 anno</option>
        <option value="all" ${state.range === "all" ? "selected" : ""}>Tutto</option>
        <option value="custom" ${state.range === "custom" ? "selected" : ""}>Personalizzato…</option>
      </select>
      ${
        state.range === "custom"
          ? `<span class="period" role="group" aria-label="Periodo personalizzato">
              <input type="date" id="range-from" value="${esc(state.from)}" max="${isoDay(new Date())}" aria-label="Dal" title="Dal" />
              <span class="meta">→</span>
              <input type="date" id="range-to" value="${esc(state.to)}" max="${isoDay(new Date())}" aria-label="Al" title="Al" />
            </span>`
          : ""
      }
      <button id="btn-fetch" title="git fetch --prune --all">⟳ Sync</button>
      <button id="btn-reload" title="Rianalizza i branch">Rianalizza</button>
      <button id="btn-audit" title="Registro delle azioni eseguite">Registro</button>
      <button id="btn-repos" title="Aggiungi o rimuovi repository">Repository</button>
    </div>`;
  headerEl.querySelectorAll<HTMLElement>(".tab").forEach((t) => t.addEventListener("click", () => void selectRepo(t.dataset.repo!)));
  $("range").addEventListener("change", (e) => {
    state.range = (e.target as HTMLSelectElement).value as Range;
    localStorage.setItem("tk.range", state.range);
    renderHeader(); // shows or hides the date fields
    renderTimelineView();
    syncUrl();
    if (state.range === "custom") document.getElementById("range-from")?.focus();
  });
  for (const id of ["range-from", "range-to"] as const) {
    document.getElementById(id)?.addEventListener("change", (e) => {
      const v = (e.target as HTMLInputElement).value;
      if (!v) return;
      if (id === "range-from") state.from = v;
      else state.to = v;
      localStorage.setItem("tk.from", state.from);
      localStorage.setItem("tk.to", state.to);
      renderTimelineView();
      syncUrl();
    });
  }
  document.getElementById("base")?.addEventListener("change", (e) => {
    state.base = (e.target as HTMLSelectElement).value;
    state.checked.clear();
    // Sacred bases are in every snapshot, but a snapshot computed for a view line judges branches against that
    // line: going back to a sacred base needs the plain analysis (cached server-side, so it is instant).
    if (state.snap?.bases.includes(state.base) && !state.snap.viewBase) renderAll();
    else void loadSnapshot(false);
  });
  headerEl.querySelectorAll<HTMLElement>("[data-chip-filter]").forEach((c) => {
    const f = c.dataset.chipFilter as Filter;
    // A second click on the active counter clears the filter.
    const apply = (): void => setFilter(state.filter === f && f !== "all" ? "all" : f);
    c.addEventListener("click", apply);
    c.addEventListener("keydown", (ev) => {
      const { key: pressed } = ev;
      if (pressed === "Enter" || pressed === " ") {
        ev.preventDefault();
        apply();
      }
    });
  });
  $("btn-fetch").addEventListener("click", () => void doFetch());
  $("btn-reload").addEventListener("click", () => void loadSnapshot(true));
  $("btn-audit").addEventListener("click", () => void showAudit());
  $("btn-repos").addEventListener("click", () => void showRepos());
}

const SORT_LABEL: Record<Sort, string> = {
  name: "Nome",
  recent: "Ultimo commit (recenti)",
  oldest: "Ultimo commit (vecchi)",
  commits: "Commit propri",
  behind: "Ritardo sulla base"
};

function sortRows(rows: BranchInfo[]): BranchInfo[] {
  const by: Record<Sort, (a: BranchInfo, b: BranchInfo) => number> = {
    name: (a, b) => a.name.localeCompare(b.name),
    recent: (a, b) => a.ageDays - b.ageDays,
    oldest: (a, b) => b.ageDays - a.ageDays,
    commits: (a, b) => (b.primary?.commits ?? 0) - (a.primary?.commits ?? 0),
    behind: (a, b) => (b.primary?.behind ?? 0) - (a.primary?.behind ?? 0)
  };
  return [...rows].sort((a, b) => by[state.sort](a, b) || a.name.localeCompare(b.name));
}

/** Markdown report of the registry as currently filtered, grouped by suggestion: ready to paste in chat or a ticket. */
function buildReport(rows: BranchInfo[]): string {
  const s = state.snap!;
  const order: SuggestedAction[] = ["delete", "review", "merge", "keep"];
  const title: Record<SuggestedAction, string> = { delete: "Da potare", review: "Da rivedere", merge: "Da riconvergere", keep: "In corso" };
  const special: Partial<Record<Filter, string>> = { all: "tutte", merged: "riconvergite", mine: `miei (${s.me ?? "?"})`, active: "attive", stale: "nexus", gone: "orfane" };
  const filterLabel = special[state.filter] ?? title[state.filter as SuggestedAction].toLowerCase();
  const out = [
    `## Timekeeper · ${s.repo.name}`,
    "",
    `Analisi del ${new Date(s.generatedAt).toLocaleString("it-IT")} · ${lineName() ? `linea ${lineName()}` : `base ${s.primaryBase}`} · filtro: ${filterLabel}${state.search ? ` · ricerca "${state.search}"` : ""} · ${rows.length} branch`,
    ""
  ];
  for (const a of order) {
    const group = rows.filter((b) => b.suggestion.action === a);
    if (!group.length) continue;
    out.push(`### ${title[a]} (${group.length})`, "");
    for (const b of group) {
      out.push(`- \`${b.name}\` · ${b.tip.author} · ultimo commit ${fmtAge(b.ageDays)} · ${b.primary?.commits ?? 0} commit, ${b.primary?.behind ?? 0} indietro — ${b.suggestion.reason}`);
    }
    out.push("");
  }
  return out.join("\n").trimEnd() + "\n";
}

async function copyReport(rows: BranchInfo[]): Promise<void> {
  const md = buildReport(rows);
  try {
    await navigator.clipboard.writeText(md);
    toast(`Report di ${rows.length} branch copiato negli appunti`);
  } catch {
    // Clipboard can be denied (e.g. page not focused): show the text so it can be copied by hand.
    openModal({ title: "Report", stamp: "info", stampText: "Report", html: `<div class="note">Copia il testo qui sotto.</div><pre>${esc(md)}</pre>` });
  }
}

function renderList(): void {
  const s = state.snap;
  if (!s) {
    listEl.innerHTML = "";
    return;
  }
  const rows = sortRows(s.branches.filter(matchesFilter));
  const pool = s.branches.filter(inPool);
  const counts: Record<Filter, number> = {
    all: pool.length,
    delete: pool.filter((b) => b.suggestion.action === "delete").length,
    review: pool.filter((b) => b.suggestion.action === "review").length,
    merge: pool.filter((b) => b.suggestion.action === "merge").length,
    keep: pool.filter((b) => b.suggestion.action === "keep").length,
    merged: s.stats.merged,
    mine: pool.filter((b) => isMine(b)).length,
    active: s.stats.active,
    stale: s.stats.stale,
    gone: s.stats.gone
  };
  const filters: [Filter, string][] = [
    ["all", "Tutte"],
    ["delete", "Da potare"],
    ["review", "Da rivedere"],
    ["keep", "In corso"],
    ["merged", "Riconvergite"]
  ];
  if (counts.mine > 0) filters.push(["mine", "Miei"]);
  // Status filters come from the header counters: shown as a removable pill only while active.
  if (state.filter in STATUS_FILTERS) filters.push([state.filter, STATUS_FILTERS[state.filter as StatusFilter]]);
  const prunable = rows.filter((b) => b.suggestion.action === "delete" && canPrune(b));
  // Rebuilding the markup resets the scroll of the registry: keep the position across renders.
  const prevScroll = listEl.querySelector<HTMLElement>(".rows")?.scrollTop ?? 0;
  listEl.innerHTML = `
    <div class="toolbar">
      <span class="eyebrow">Variant registry · ${esc(s.repo.name)}</span>
      <input type="text" id="search" placeholder="cerca variante o autore…  ( / )" aria-label="Cerca per nome del branch o autore" value="${esc(state.search)}" />
      <div class="filters" role="group" aria-label="Filtra per suggerimento">${filters.map(([f, l]) => `<span class="filter ${state.filter === f ? "active" : ""}" data-filter="${f}" role="button" tabindex="0" aria-pressed="${state.filter === f}"${f in STATUS_FILTERS ? ' title="Clic per togliere il filtro"' : ""}>${l} ${counts[f]}${f in STATUS_FILTERS ? " ✕" : ""}</span>`).join("")}</div>
      <div class="sortbar">
        <label class="meta">Ordina <select id="sort" aria-label="Ordina la lista">${(Object.keys(SORT_LABEL) as Sort[]).map((k) => `<option value="${k}" ${state.sort === k ? "selected" : ""}>${SORT_LABEL[k]}</option>`).join("")}</select></label>
        <span class="sortbar-actions">
          <button class="small" id="btn-report" title="Copia negli appunti un report Markdown della lista filtrata" ${rows.length ? "" : "disabled"}>Report</button>
          <button class="small" id="btn-keys" title="Scorciatoie da tastiera (?)" aria-label="Scorciatoie da tastiera">?</button>
        </span>
      </div>
    </div>
    <div class="rows" role="listbox" aria-label="Varianti (frecce o j/k per spostarsi, spazio per spuntare)">${s.branches
      .filter((b) => b.isBase || b.isLine)
      .sort((a, b) => Number(!!b.isLine) - Number(!!a.isLine))
      .map(
        (b) => `<div class="row base ${b.isLine ? "line" : ""} ${state.selected === b.name ? "selected" : ""}" data-name="${esc(b.name)}" title="${b.isLine ? "Linea in vista: tronco temporaneo" : "Timeline di base"}" role="option" tabindex="${state.selected === b.name ? 0 : -1}" aria-selected="${state.selected === b.name}">
          <span class="dot ${b.isLine ? "active" : "base"}"></span>
          <span class="name">${esc(b.isLine ? shortName(b.name) : b.name)}<small>${esc(fmtAge(b.ageDays))} · ${esc(b.tip.author)}</small></span>
          <span class="stamp status-base">${b.isLine ? "Linea" : "Sacred"}</span>
        </div>`
      )
      .join("")}${rows
      .map((b) => {
        const p = b.primary;
        const meta = `${p?.commits ?? 0} commit · ${fmtAge(b.ageDays)} · ${b.local && b.remote ? "L+R" : b.local ? "L" : "R"}`;
        const checkable = b.suggestion.action === "delete" && canPrune(b);
        return `<div class="row ${b.status} ${state.selected === b.name ? "selected" : ""}" data-name="${esc(b.name)}" role="option" tabindex="${state.selected === b.name ? 0 : -1}" aria-selected="${state.selected === b.name}">
          <input type="checkbox" data-check="${esc(b.name)}" tabindex="-1" aria-label="Seleziona ${esc(b.name)} per la potatura" ${checkable ? "" : "disabled"} ${state.checked.has(b.name) ? "checked" : ""} />
          <span class="name" title="${esc(b.name)}">${esc(shortName(b.name))}<small>${esc(meta)}</small></span>
          <span class="stamp ${b.suggestion.action}">${ACTION_LABEL[b.suggestion.action]}</span>
        </div>`;
      })
      .join("")}</div>
    <div class="footer">
      <button id="btn-check-all" ${prunable.length ? "" : "disabled"}>Seleziona (${prunable.length})</button>
      <button id="btn-prune-selected" class="danger" ${state.checked.size ? "" : "disabled"}>Prune (${state.checked.size})</button>
    </div>`;
  syncUrl();
  const rowsEl = listEl.querySelector<HTMLElement>(".rows");
  if (rowsEl) {
    rowsEl.scrollTop = prevScroll;
    // A branch picked on the monitor may sit outside the visible part of the registry.
    rowsEl.querySelector(".row.selected")?.scrollIntoView({ block: "nearest" });
  }
  const search = $("search") as HTMLInputElement;
  search.addEventListener("input", () => {
    state.search = search.value;
    const pos = search.selectionStart;
    renderList();
    renderTimelineView();
    const again = $("search") as HTMLInputElement;
    again.focus();
    again.setSelectionRange(pos, pos);
  });
  listEl.querySelectorAll<HTMLElement>(".filter").forEach((f) => {
    const apply = (): void => {
      const f2 = f.dataset.filter as Filter;
      setFilter(f2 in STATUS_FILTERS && state.filter === f2 ? "all" : f2);
      listEl.querySelector<HTMLElement>(`.filter[data-filter="${state.filter}"]`)?.focus();
    };
    f.addEventListener("click", apply);
    f.addEventListener("keydown", (ev) => {
      const { key: pressed } = ev;
      if (pressed === "Enter" || pressed === " ") {
        ev.preventDefault();
        apply();
      }
    });
  });
  $("sort").addEventListener("change", (e) => {
    state.sort = (e.target as HTMLSelectElement).value as Sort;
    localStorage.setItem("tk.sort", state.sort);
    renderList();
  });
  $("btn-report").addEventListener("click", () => void copyReport(rows));
  $("btn-keys").addEventListener("click", showShortcuts);
  // If no row is focusable yet (nothing selected), Tab lands on the first one.
  if (rowsEl && !rowsEl.querySelector('.row[tabindex="0"]')) rowsEl.querySelector<HTMLElement>(".row")?.setAttribute("tabindex", "0");
  listEl.querySelectorAll<HTMLElement>(".row").forEach((r) =>
    r.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).tagName === "INPUT") return;
      void select(r.dataset.name!);
    })
  );
  listEl.querySelectorAll<HTMLInputElement>("input[data-check]").forEach((c) =>
    c.addEventListener("change", () => {
      if (c.checked) state.checked.add(c.dataset.check!);
      else state.checked.delete(c.dataset.check!);
      renderList();
    })
  );
  $("btn-check-all").addEventListener("click", () => {
    const allChecked = prunable.every((b) => state.checked.has(b.name));
    prunable.forEach((b) => (allChecked ? state.checked.delete(b.name) : state.checked.add(b.name)));
    renderList();
  });
  $("btn-prune-selected").addEventListener("click", () => void bulkPrune());
}

/** The line currently drawn at the centre of the monitor: a sacred base or the view base the snapshot was computed for. */
function currentBase(): string {
  const s = state.snap;
  if (!s) return state.base ?? "";
  if (state.base && (s.bases.includes(state.base) || s.viewBase === state.base)) return state.base;
  return s.primaryBase;
}

/**
 * Time window of the monitor: the selected range is the upper bound, but the window shrinks to the variants
 * actually in view (filters, search, view line), so a handful of recent branches fills the screen instead of
 * being squeezed against NOW.
 */
function fitRange(base: string, visible: Set<string>): { from: Date; to: Date } {
  const { from, to } = rangeDates();
  const s = state.snap;
  // A custom period is an explicit choice: show exactly that window.
  if (!s || state.range === "custom") return { from, to };
  const t0 = from.getTime();
  const t1 = to.getTime();
  const startOf = (b: BranchInfo): number | undefined => {
    if (b.name === base) return undefined;
    const r = b.relations.find((x) => x.base === base);
    if (!r || (!s.bases.includes(base) && r.related === false)) return undefined;
    const start = new Date(r.forkDate).getTime();
    const end = new Date(r.mergeDate ?? b.tip.date).getTime();
    if (end < t0 || start > t1) return undefined; // outside the selected range anyway
    return Math.max(start, t0);
  };
  let minStart = Infinity;
  // A selected variant takes the whole monitor: the window closes in on its life.
  const sel = state.selected ? s.branches.find((b) => b.name === state.selected) : undefined;
  const selStart = sel && visible.has(sel.name) ? startOf(sel) : undefined;
  if (selStart !== undefined) minStart = selStart;
  else for (const b of s.branches) if (visible.has(b.name)) minStart = Math.min(minStart, startOf(b) ?? Infinity);
  if (!isFinite(minStart)) return { from, to };
  const DAY = 86_400_000;
  const span = Math.max(t1 - minStart, 21 * DAY); // never zoom closer than three weeks
  const padded = Math.max(t0, t1 - span - Math.max(span * 0.08, 3 * DAY));
  return { from: new Date(padded), to };
}

function renderTimelineView(): void {
  if (!state.snap) {
    timelineEl.innerHTML = "";
    return;
  }
  const visible = new Set(state.snap.branches.filter(matchesFilter).map((b) => b.name));
  const base = currentBase();
  const { from, to } = fitRange(base, visible);
  const { scrollLeft, scrollTop } = timelineEl;
  renderTimeline(timelineEl, state.snap, { from, to, base, selected: state.selected, visible, onSelect: (n) => void select(n) });
  timelineEl.scrollLeft = scrollLeft;
  timelineEl.scrollTop = scrollTop;
  const sel = timelineEl.querySelector(".branch.selected");
  sel?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderDrawer(): void {
  const s = state.snap;
  const b = s?.branches.find((x) => x.name === state.selected);
  if (!s || !b) {
    drawerEl.classList.add("hidden");
    drawerEl.innerHTML = "";
    return;
  }
  drawerEl.classList.remove("hidden");
  const p = b.primary;
  const mergeTargets = s.bases.filter((base) => base !== b.name && !b.relations.find((r) => r.base === base)?.merged);
  const isRelease = (n: string): boolean => /^(release|hotfix)\//.test(n) || /^feature\/release_/.test(n);
  const others = s.branches.filter((x) => !x.isBase && x.name !== b.name && x.status !== "merged" && x.status !== "gone").map((x) => x.name);
  const releaseTargets = others.filter(isRelease);
  const variantTargets = others.filter((n) => !isRelease(n));
  const optgroup = (label: string, names: string[]): string => (names.length ? `<optgroup label="${label}">${names.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("")}</optgroup>` : "");
  const line = lineName();
  const lineTarget = line && line !== b.name && !b.relations.find((r) => r.base === line)?.merged ? [line] : [];
  const mergeOptions =
    optgroup("Linea in vista", lineTarget) +
    optgroup("Sacred", mergeTargets) +
    optgroup("Release", releaseTargets.filter((n) => n !== line)) +
    optgroup("Varianti", variantTargets.filter((n) => n !== line));
  const unmerged = !b.relations.some((r) => r.merged);
  drawerEl.innerHTML = `
    <div class="head"><div class="text"><span class="eyebrow">Variant file · ${esc(b.tip.sha.slice(0, 7))}</span><h2>${esc(b.name)}</h2></div><button class="close" id="drawer-close" title="Chiudi">×</button></div>
    <section>
      <div class="stamps">
        <span class="stamp status-${b.status}">${STATUS_LABEL[b.status]}</span>
        ${b.isProtected ? '<span class="stamp protected">Protected</span>' : ""}
      </div>
      <div class="paper"><span class="eyebrow">Analyst note</span>${esc(b.suggestion.reason)}<span class="stamp ${b.suggestion.action}">${ACTION_LABEL[b.suggestion.action]}</span></div>
    </section>
    <section>
      <h3>Ultimo commit</h3>
      <div class="kv">
        <span class="k">Autore</span><span>${esc(b.tip.author)}</span>
        <span class="k">Data</span><span>${esc(fmtDate(b.tip.date))} (${esc(fmtAge(b.ageDays))})</span>
        <span class="k">Messaggio</span><span>${esc(b.tip.subject)}</span>
        <span class="k">SHA</span><span>${esc(b.tip.sha.slice(0, 10))}</span>
        <span class="k">Presenza</span><span>${esc(presence(b))}${b.local?.upstreamGone ? ' · <span style="color:var(--c-gone)">upstream rimosso</span>' : ""}</span>
        ${
          b.localVsRemote && (b.localVsRemote.ahead || b.localVsRemote.behind)
            ? `<span class="k">Locale vs remoto</span><span style="color:var(--c-stale)">+${b.localVsRemote.ahead} / −${b.localVsRemote.behind}</span>`
            : ""
        }
        ${p ? `<span class="k">Vita</span><span>${esc(fmtDate(p.forkDate))} → ${esc(fmtDate(p.mergeDate ?? b.tip.date))} (${b.lifetimeDays} gg, ${p.commits} commit)</span>` : ""}
      </div>
    </section>
    <section>
      <h3>Rapporto con le timeline di base</h3>
      <div class="rel">
        ${b.relations
          .map((r) => {
            const isView = r.base === s.viewBase;
            const relText = !isView ? "" : r.related === false ? " · storia solo condivisa" : r.merged ? "" : " · nata da questa linea";
            return `<span class="base" title="${isView ? "Linea in vista (non sacra)" : "Base sacra"}">${esc(isView ? shortName(r.base) : r.base)}${isView ? ' <small class="meta">vista</small>' : ""}</span>
            <span class="${r.merged ? "ok" : "no"}">${r.merged ? "✓ confluito " + esc(fmtDate(r.mergeDate)) : "non confluito"}${esc(relText)}</span>
            <span class="meta">+${r.ahead} / −${r.behind}</span>`;
          })
          .join("")}
      </div>
    </section>
    <section>
      <h3>Commit propri (non in ${esc(shortName(b.primary?.base ?? s.primaryBase))})</h3>
      <ul class="commits" id="commits">${state.commits ? renderCommits(state.commits) : '<li class="meta">caricamento…</li>'}</ul>
    </section>
    <section class="actions">
      <h3>Azioni</h3>
      <div class="group">
        <div class="title">Nuova variante da questo branch</div>
        <div class="line">
          <input type="text" id="new-branch-name" placeholder="feature/nome" value="${esc(b.isBase ? "feature/" : "")}" style="flex:1;min-width:160px" />
          <button class="primary" id="btn-branch">Crea</button>
        </div>
        <div class="line">
          <label><input type="checkbox" id="new-branch-push" /> push su ${esc(s.remote ?? "remoto")}</label>
          <label title="${s.dirty ? "Il repository ha modifiche locali" : ""}"><input type="checkbox" id="new-branch-checkout" ${s.dirty ? "disabled" : ""} /> checkout</label>
        </div>
        <div class="note">Parte da ${esc(b.remote && s.remote ? `${s.remote}/${b.name}` : b.name)}${s.dirty ? " · checkout disabilitato per modifiche locali" : ""}.</div>
      </div>
      ${
        b.isBase
          ? '<div class="note">Le timeline di base non si mergiano né si potano da qui.</div>'
          : `
      <div class="group">
        <div class="title">Reconvergence · merge --no-ff</div>
        ${mergeTargets.length ? "" : '<div class="note">Già confluito in tutte le timeline di base.</div>'}
        ${
          mergeOptions
            ? `<div class="line">
                <label class="grow">in <select id="merge-into" title="Basi sacre, release o qualsiasi altra variante aperta">${mergeOptions}</select></label>
              </div>
              <div class="line">
                <label><input type="checkbox" id="merge-push" /> push su ${esc(s.remote ?? "remoto")}</label>
                ${
                  canPrune(b)
                    ? `<label id="merge-prune-wrap" title="Dopo merge e push riusciti elimina il branch in locale e sul remoto. Solo per il merge in una timeline di base."><input type="checkbox" id="merge-prune" /> elimina il branch dopo il merge</label>`
                    : ""
                }
                <button class="primary" id="btn-merge">Merge</button>
              </div>
              <div class="note">Il merge avviene in un worktree temporaneo: la tua copia di lavoro non viene toccata.</div>`
            : ""
        }
      </div>
      <div class="group">
        <div class="title">Pruning · elimina</div>
        ${
          b.isLine
            ? '<div class="note">È la linea in vista: per eliminarla torna prima a develop o scegli un\'altra linea.</div>'
            : b.isProtected
            ? '<div class="note">Branch protetto dalla configurazione: eliminazione solo manuale.</div>'
            : `<div class="line">
                ${b.local ? '<label><input type="radio" name="scope" value="local" /> locale</label>' : ""}
                ${b.remote ? '<label><input type="radio" name="scope" value="remote" /> remoto</label>' : ""}
                ${b.local && b.remote ? '<label><input type="radio" name="scope" value="both" checked /> entrambi</label>' : ""}
                ${unmerged ? '<label style="color:var(--c-stale)"><input type="checkbox" id="del-force" /> forza (perde i commit)</label>' : ""}
                <button class="danger" id="btn-delete">Prune</button>
              </div>`
        }
      </div>`
      }
    </section>`;
  $("drawer-close").addEventListener("click", () => void select(null));
  $("btn-branch").addEventListener("click", () => {
    const name = ($("new-branch-name") as HTMLInputElement).value.trim();
    if (!name) {
      toast("Indica il nome della nuova variante", "err");
      return;
    }
    void runCreateBranch(b.name, name, ($("new-branch-push") as HTMLInputElement).checked, ($("new-branch-checkout") as HTMLInputElement).checked);
  });
  // Auto-prune only makes sense towards a sacred line and needs the push (otherwise the merge would live only locally).
  const intoSel = document.getElementById("merge-into") as HTMLSelectElement | null;
  const pushBox = document.getElementById("merge-push") as HTMLInputElement | null;
  const pruneBox = document.getElementById("merge-prune") as HTMLInputElement | null;
  const syncPrune = (): void => {
    if (!intoSel || !pruneBox) return;
    const sacred = s.bases.includes(intoSel.value) || intoSel.value === lineName();
    pruneBox.disabled = !sacred;
    if (!sacred) pruneBox.checked = false;
    document.getElementById("merge-prune-wrap")?.classList.toggle("disabled", !sacred);
  };
  intoSel?.addEventListener("change", syncPrune);
  pruneBox?.addEventListener("change", () => {
    if (pruneBox.checked && pushBox) pushBox.checked = true;
  });
  pushBox?.addEventListener("change", () => {
    if (!pushBox.checked && pruneBox) pruneBox.checked = false;
  });
  syncPrune();
  document.getElementById("btn-merge")?.addEventListener("click", () => {
    const into = ($("merge-into") as HTMLSelectElement).value;
    const push = ($("merge-push") as HTMLInputElement).checked;
    void runMerge(b.name, into, push, !!pruneBox?.checked);
  });
  document.getElementById("btn-delete")?.addEventListener("click", () => {
    const scopeEl = drawerEl.querySelector<HTMLInputElement>('input[name="scope"]:checked');
    const scope = (scopeEl?.value ?? (b.local ? "local" : "remote")) as DeleteRequest["scope"];
    const force = (document.getElementById("del-force") as HTMLInputElement | null)?.checked ?? false;
    void runDelete(b.name, scope, force);
  });
  if (!b.local && !b.remote) return;
  const onlyOne = drawerEl.querySelectorAll('input[name="scope"]');
  if (onlyOne.length === 1) (onlyOne[0] as HTMLInputElement).checked = true;
}

function renderCommits(commits: CommitInfo[]): string {
  if (commits.length === 0) return '<li class="meta">nessun commit proprio</li>';
  return commits
    .map((c) => `<li><span class="sha">${esc(c.sha.slice(0, 8))}</span><span>${esc(c.subject)}<br/><span class="who">${esc(c.author)} · ${esc(fmtDate(c.date))}</span></span></li>`)
    .join("");
}

function renderAll(): void {
  renderHeader();
  renderList();
  renderTimelineView();
  renderDrawer();
}

/* ------------------------------------------------------------------ view state in the URL (P2-a) */

const FILTERS: Filter[] = ["all", "delete", "review", "merge", "keep", "merged", "mine", "active", "stale", "gone"];

/** Mirror repo, line, filter, search and selection in the hash, so a reload (or a bookmark) reopens the same view. */
function syncUrl(): void {
  if (!state.repoId) return;
  const p = new URLSearchParams();
  p.set("repo", state.repoId);
  if (state.base && state.snap && state.base !== state.snap.primaryBase) p.set("line", state.base);
  if (state.filter !== "all") p.set("filter", state.filter);
  if (state.search) p.set("q", state.search);
  if (state.range === "custom") {
    p.set("from", state.from);
    p.set("to", state.to);
  }
  if (state.selected) p.set("branch", state.selected);
  const hash = `#${p.toString()}`;
  if (location.hash !== hash) history.replaceState(null, "", hash);
}

function readUrl(): { repo?: string; line?: string; filter?: Filter; q?: string; branch?: string; from?: string; to?: string } {
  const p = new URLSearchParams(location.hash.slice(1));
  const filter = p.get("filter") as Filter | null;
  return {
    repo: p.get("repo") ?? undefined,
    line: p.get("line") ?? undefined,
    filter: filter && FILTERS.includes(filter) ? filter : undefined,
    q: p.get("q") ?? undefined,
    branch: p.get("branch") ?? undefined,
    from: /^\d{4}-\d{2}-\d{2}$/.test(p.get("from") ?? "") ? p.get("from")! : undefined,
    to: /^\d{4}-\d{2}-\d{2}$/.test(p.get("to") ?? "") ? p.get("to")! : undefined
  };
}

/* ------------------------------------------------------------------ modal */

interface ModalOptions {
  title: string;
  html: string;
  confirmLabel?: string;
  confirmClass?: string;
  stamp?: "delete" | "merge" | "info";
  stampText?: string;
  onConfirm?: () => Promise<void> | void;
}

function openModal(o: ModalOptions): void {
  modalEl.classList.remove("hidden");
  const stamp = o.stamp ?? (o.confirmClass === "danger" ? "delete" : o.onConfirm ? "merge" : "info");
  const stampText = o.stampText ?? (stamp === "delete" ? "Prune order" : stamp === "merge" ? "Reconverge" : "Record");
  modalEl.innerHTML = `<div class="box">
    <div class="head"><svg class="emblem" aria-hidden="true"><use href="#tva-emblem"/></svg><div><div class="form-id">TVA · Form TK-${o.onConfirm ? "01 · Action order" : "02 · Record"}</div><h2>${esc(o.title)}</h2></div></div>
    <span class="big-stamp ${stamp}">${esc(stampText)}</span>
    <div class="body">${o.html}</div>
    <div class="foot">
      <span class="sign">${o.onConfirm ? "Firma dell'analista richiesta per procedere." : `Archiviato ${new Date().toLocaleString("it-IT")}`}</span>
      <div class="btns">
        <button id="modal-cancel">${o.onConfirm ? "Annulla" : "Chiudi"}</button>
        ${o.onConfirm ? `<button id="modal-ok" class="${o.confirmClass ?? "primary"}">${esc(o.confirmLabel ?? "Autorizza")}</button>` : ""}
      </div>
    </div></div>`;
  $("modal-cancel").addEventListener("click", closeModal);
  document.getElementById("modal-ok")?.addEventListener("click", async () => {
    const btn = $("modal-ok") as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = "Elaborazione…";
    await o.onConfirm?.();
  });
}

function closeModal(): void {
  modalEl.classList.add("hidden");
  modalEl.innerHTML = "";
}

function planHtml(r: ActionResult): string {
  return `${r.plan.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join("")}
    <div class="note">Comandi che verranno eseguiti in <b>${esc(state.snap?.repo.path ?? "")}</b>:</div>
    <pre>${esc(r.plan.commands.join("\n"))}</pre>`;
}

function resultHtml(r: ActionResult): string {
  return `<div class="${r.ok ? "ok" : "err"}">${r.ok ? "✓ ESEGUITO · timeline aggiornata" : "✗ RESPINTO · " + esc(r.error ?? "Errore")}</div>
    <pre class="out">${esc(r.output.join("\n") || "(nessun output)")}</pre>`;
}

/* ------------------------------------------------------------------ actions */

async function runMerge(branch: string, into: string, push: boolean, deleteAfter = false): Promise<void> {
  if (!state.repoId) return;
  let dry: ActionResult;
  try {
    dry = await api.merge(state.repoId, { branch, into, push, deleteAfter, line: lineName(), dryRun: true });
  } catch (e) {
    toast(String(e), "err");
    return;
  }
  if (!dry.ok) {
    openModal({ title: "Merge non autorizzabile", stamp: "delete", stampText: "Denied", html: `<div class="err">${esc(dry.error ?? "")}</div>${planHtml(dry)}` });
    return;
  }
  openModal({
    title: dry.plan.title,
    html: planHtml(dry),
    confirmLabel: deleteAfter ? "Autorizza merge + push + pruning" : push ? "Autorizza merge + push" : "Autorizza merge",
    confirmClass: deleteAfter ? "danger" : undefined,
    stamp: "merge",
    stampText: deleteAfter ? "Merge + prune" : undefined,
    onConfirm: async () => {
      const res = await api.merge(state.repoId!, { branch, into, push, deleteAfter, line: lineName(), dryRun: false }).catch((e) => ({ ok: false, dryRun: false, plan: dry.plan, output: [], error: String(e) } as ActionResult));
      const pruned = res.ok && res.output.some((l) => l.includes("potato dopo il merge"));
      toast(res.ok ? `${branch} riconvergito nella timeline ${into}${pruned ? " e potato" : ""}` : `Merge respinto: ${res.error}`, res.ok ? "ok" : "err");
      if (pruned) {
        // Same reset-charge effect as a manual prune, on the monitor, before the record.
        closeModal();
        state.checked.delete(branch);
        if (state.selected === branch) state.selected = null;
        await markPruning(timelineEl, branch);
      } else if (res.ok) mood("happy", 1800);
      openModal({ title: dry.plan.title, stampText: pruned ? "Pruned" : undefined, html: planHtml(dry) + resultHtml(res) });
      await loadSnapshot(true);
    }
  });
}

async function runDelete(branch: string, scope: DeleteRequest["scope"], force: boolean): Promise<void> {
  if (!state.repoId) return;
  let dry: ActionResult;
  try {
    dry = await api.delete(state.repoId, { branch, scope, force, line: lineName(), dryRun: true });
  } catch (e) {
    toast(String(e), "err");
    return;
  }
  if (!dry.ok) {
    openModal({ title: "Pruning non autorizzabile", stamp: "delete", stampText: "Denied", html: `<div class="err">${esc(dry.error ?? "")}</div>${planHtml(dry)}` });
    return;
  }
  openModal({
    title: dry.plan.title,
    html: planHtml(dry),
    confirmLabel: "Autorizza pruning",
    confirmClass: "danger",
    onConfirm: async () => {
      const res = await api.delete(state.repoId!, { branch, scope, force, line: lineName(), dryRun: false }).catch((e) => ({ ok: false, dryRun: false, plan: dry.plan, output: [], error: String(e) } as ActionResult));
      toast(res.ok ? `Variante ${branch} potata dalla timeline` : `Pruning respinto: ${res.error}`, res.ok ? "ok" : "err");
      if (res.ok) {
        // Clear the form first so the reset charge on the monitor is visible, then file the record.
        closeModal();
        mood("shock", 2400);
        state.checked.delete(branch);
        if (state.selected === branch) state.selected = null;
        await markPruning(timelineEl, branch);
      }
      openModal({ title: dry.plan.title, stampText: res.ok ? "Pruned" : undefined, html: planHtml(dry) + resultHtml(res) + (res.ok ? '<div class="note">Errore? Il branch si può ripristinare dal Registro.</div>' : "") });
      await loadSnapshot(true);
    }
  });
}

async function bulkPrune(): Promise<void> {
  if (!state.repoId || !state.snap) return;
  const names = [...state.checked].filter((n) => state.snap!.branches.some((b) => b.name === n));
  if (names.length === 0) return;
  const dries = await Promise.all(names.map((n) => api.delete(state.repoId!, { branch: n, scope: "both", line: lineName(), dryRun: true }).catch((e) => ({ ok: false, dryRun: true, plan: { title: n, commands: [], warnings: [] }, output: [], error: String(e) } as ActionResult))));
  const bad = dries.filter((d) => !d.ok);
  const good = names.filter((_, i) => dries[i].ok);
  openModal({
    title: `Pota ${good.length} varianti`,
    html: `${bad.map((d, i) => `<div class="warn">⚠ ${esc(names[dries.indexOf(d)] ?? "")}: ${esc(d.error ?? "")}</div>`).join("")}
      ${dries.flatMap((d) => d.plan.warnings).map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join("")}
      <div class="note">Comandi (locale + remoto per ogni branch):</div>
      <pre>${esc(dries.filter((d) => d.ok).flatMap((d) => d.plan.commands).join("\n"))}</pre>`,
    confirmLabel: `Autorizza pruning (${good.length})`,
    confirmClass: "danger",
    onConfirm: async () => {
      const results: string[] = [];
      const pruned: string[] = [];
      for (const n of good) {
        const res = await api.delete(state.repoId!, { branch: n, scope: "both", line: lineName(), dryRun: false }).catch((e) => ({ ok: false, error: String(e), output: [] } as unknown as ActionResult));
        results.push(`${res.ok ? "✓" : "✗"} ${n}${res.ok ? "" : " — " + res.error}`);
        if (res.ok) {
          pruned.push(n);
          state.checked.delete(n);
        }
      }
      state.selected = null;
      if (pruned.length > 0) {
        closeModal();
        mood("shock", 2400);
        // Charges go off one after the other, 220 ms apart.
        await Promise.all(pruned.map((n, i) => new Promise<void>((r) => setTimeout(() => void markPruning(timelineEl, n).then(r), i * 220))));
      }
      openModal({ title: "Pruning completato", stampText: "Pruned", html: `<pre>${esc(results.join("\n"))}</pre>${pruned.length ? '<div class="note">Errore? Ogni branch si può ripristinare dal Registro.</div>' : ""}` });
      await loadSnapshot(true);
    }
  });
}

async function runCreateBranch(from: string, name: string, push: boolean, checkout: boolean): Promise<void> {
  if (!state.repoId) return;
  let dry: ActionResult;
  try {
    dry = await api.branch(state.repoId, { name, from, push, checkout, dryRun: true });
  } catch (e) {
    toast(String(e), "err");
    return;
  }
  if (!dry.ok) {
    openModal({ title: "Creazione non autorizzabile", stamp: "delete", stampText: "Denied", html: `<div class="err">${esc(dry.error ?? "")}</div>${planHtml(dry)}` });
    return;
  }
  openModal({
    title: dry.plan.title,
    html: planHtml(dry),
    stampText: "New variant",
    confirmLabel: push ? "Autorizza + push" : "Autorizza",
    onConfirm: async () => {
      const res = await api.branch(state.repoId!, { name, from, push, checkout, dryRun: false }).catch((e) => ({ ok: false, dryRun: false, plan: dry.plan, output: [], error: String(e) } as ActionResult));
      openModal({ title: dry.plan.title, stampText: res.ok ? "Created" : "Denied", stamp: res.ok ? "merge" : "delete", html: planHtml(dry) + resultHtml(res) });
      toast(res.ok ? `Variante ${name} creata da ${from}` : `Creazione respinta: ${res.error}`, res.ok ? "ok" : "err");
      await loadSnapshot(true);
      if (res.ok) await select(name);
    }
  });
}

async function showRepos(dir?: string): Promise<void> {
  let listing: Awaited<ReturnType<typeof api.fsList>> | null = null;
  let listErr = "";
  try {
    listing = await api.fsList(dir);
  } catch (e) {
    listErr = String(e);
  }
  const repos = await api.repos().catch(() => state.repos);
  openModal({
    title: "Repository sotto osservazione",
    stampText: "Registry",
    html: `
      <ul class="repos">${repos
        .map(
          (r) => `<li><span><b>${esc(r.name)}</b><br/><span class="note">${esc(r.path)}${r.exists ? "" : " · <span class='err'>cartella non trovata</span>"}</span></span>
            <button class="danger small" data-remove="${esc(r.id)}" title="Toglie il repository dalla configurazione (non tocca i file)">Rimuovi</button></li>`
        )
        .join("")}</ul>
      <div class="eyebrow" style="color:#a3301c">Aggiungi un repository · sfoglia le cartelle del Mac</div>
      <div class="line" style="display:flex;gap:8px;align-items:center">
        <button class="small" id="fs-up" ${listing?.parent ? "" : "disabled"}>↑ Su</button>
        <input type="text" id="fs-path" value="${esc(listing?.path ?? dir ?? "")}" style="flex:1" placeholder="/percorso/della/cartella" />
        <button class="small" id="fs-go">Vai</button>
      </div>
      ${listErr ? `<div class="warn">${esc(listErr)}</div>` : ""}
      ${
        listing?.isGit
          ? `<div class="line" style="display:flex;gap:8px;align-items:center"><span class="ok">✓ questa cartella è un repository git</span><span class="spacer"></span><button class="primary small" data-add="${esc(listing.path)}">Aggiungi ${esc(listing.path.split("/").pop() ?? "")}</button></div>`
          : ""
      }
      <ul class="fs">${(listing?.entries ?? [])
        .map(
          (e) => `<li><span class="fs-name" data-open="${esc(e.path)}">${e.isGit ? "◆" : "▸"} ${esc(e.name)}</span>${
            e.isGit ? `<button class="primary small" data-add="${esc(e.path)}">Aggiungi</button>` : ""
          }</li>`
        )
        .join("")}</ul>
      <div class="note">◆ = repository git. Il nuovo repository usa come basi develop/main/master (le prime che esistono) e protegge develop, master, main, release/*, hotfix/*; puoi affinare in repos.config.json.</div>`
  });
  modalEl.querySelector("#fs-up")?.addEventListener("click", () => void showRepos(listing?.parent ?? undefined));
  modalEl.querySelector("#fs-go")?.addEventListener("click", () => void showRepos((modalEl.querySelector("#fs-path") as HTMLInputElement).value.trim()));
  modalEl.querySelector("#fs-path")?.addEventListener("keydown", (ev) => {
    const { key: pressed } = ev as KeyboardEvent;
    if (pressed === "Enter") void showRepos((ev.target as HTMLInputElement).value.trim());
  });
  modalEl.querySelectorAll<HTMLElement>("[data-open]").forEach((el) => el.addEventListener("click", () => void showRepos(el.dataset.open)));
  modalEl.querySelectorAll<HTMLElement>("[data-add]").forEach((el) =>
    el.addEventListener("click", async () => {
      try {
        const repo = await api.addRepo({ path: el.dataset.add! });
        toast(`Repository ${repo.name} aggiunto`);
        state.repos = await api.repos();
        closeModal();
        await selectRepo(repo.id);
      } catch (e) {
        toast(String(e), "err");
      }
    })
  );
  modalEl.querySelectorAll<HTMLElement>("[data-remove]").forEach((el) =>
    el.addEventListener("click", () => {
      const id = el.dataset.remove!;
      const r = repos.find((x) => x.id === id);
      openModal({
        title: `Rimuovi ${r?.name ?? id} dall'osservazione`,
        stampText: "Remove",
        confirmLabel: "Rimuovi dalla lista",
        confirmClass: "danger",
        html: `<div class="note">Il repository viene tolto solo dalla configurazione di Timekeeper: nessun file o branch viene toccato.</div>`,
        onConfirm: async () => {
          try {
            await api.removeRepo(id);
            state.repos = await api.repos();
            closeModal();
            toast(`${r?.name ?? id} rimosso dalla lista`);
            if (state.repoId === id) {
              state.repoId = null;
              state.snap = null;
              const next = state.repos[0]?.id;
              if (next) await selectRepo(next);
              else renderAll();
            } else renderHeader();
          } catch (e) {
            toast(String(e), "err");
          }
        }
      });
    })
  );
}

async function doFetch(): Promise<void> {
  if (!state.repoId) return;
  setLoading(true, "Sync in corso");
  try {
    const r = await api.fetch(state.repoId);
    toast(r.ok ? "Remoto sincronizzato (fetch --prune)" : `Fetch fallito: ${r.error}`, r.ok ? "ok" : "err");
  } catch (e) {
    toast(String(e), "err");
  }
  await loadSnapshot(true);
}

async function showAudit(): Promise<void> {
  const entries = await api.audit(state.repoId ?? undefined).catch(() => []);
  const restorable = (e: AuditEntry): { branch: string; sha: string; push: boolean } | null => {
    const p = e.params as { branch?: string; localSha?: string; remoteSha?: string };
    const sha = p.remoteSha ?? p.localSha;
    if (!e.ok || !p.branch || !sha || e.repo !== state.repoId) return null;
    return { branch: p.branch, sha, push: !!p.remoteSha };
  };
  openModal({
    title: "Registro azioni",
    html: entries.length
      ? `<div class="note">Le potature registrate da questa versione in poi si possono annullare con "Ripristina".</div>
        <ul class="audit">${entries
          .map((e, i) => {
            const r = restorable(e);
            const alive = r && state.snap?.branches.some((b) => b.name === r.branch);
            return `<li><span class="meta">${esc(new Date(e.ts).toLocaleString("it-IT"))}</span><span class="${e.ok ? "ok" : "err"}">${esc(e.action)}</span><span>${esc(e.summary)}${
              r ? ` <span class="meta">@ ${esc(r.sha.slice(0, 10))}</span>` : ""
            }</span><span>${r && !alive ? `<button class="small" data-restore="${i}" title="Ricrea il branch allo SHA potato${r.push ? " e ripubblicalo sul remoto" : ""}">Ripristina</button>` : ""}</span></li>`;
          })
          .join("")}</ul>`
      : '<div class="note">Nessuna azione eseguita finora.</div>'
  });
  modalEl.querySelectorAll<HTMLButtonElement>("button[data-restore]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const r = restorable(entries[Number(btn.dataset.restore)]);
      if (r) void runRestore(r.branch, r.sha, r.push);
    })
  );
}

async function runRestore(branch: string, sha: string, push: boolean): Promise<void> {
  if (!state.repoId) return;
  let dry: ActionResult;
  try {
    dry = await api.restore(state.repoId, { branch, sha, push, dryRun: true });
  } catch (e) {
    toast(String(e), "err");
    return;
  }
  if (!dry.ok) {
    openModal({ title: "Ripristino non autorizzabile", stamp: "delete", stampText: "Denied", html: `<div class="err">${esc(dry.error ?? "")}</div>${planHtml(dry)}` });
    return;
  }
  openModal({
    title: dry.plan.title,
    stamp: "merge",
    stampText: "Restore",
    html: planHtml(dry),
    confirmLabel: push ? "Autorizza ripristino + push" : "Autorizza ripristino",
    onConfirm: async () => {
      const res = await api.restore(state.repoId!, { branch, sha, push, dryRun: false }).catch((e) => ({ ok: false, dryRun: false, plan: dry.plan, output: [], error: String(e) } as ActionResult));
      openModal({ title: dry.plan.title, stampText: res.ok ? "Restored" : undefined, html: planHtml(dry) + resultHtml(res) });
      toast(res.ok ? `Variante ${branch} riportata sulla timeline` : `Ripristino respinto: ${res.error}`, res.ok ? "ok" : "err");
      if (res.ok) mood("happy", 1800);
      await loadSnapshot(true);
      if (res.ok) void select(branch);
    }
  });
}

/* ------------------------------------------------------------------ data flow */

function setLoading(on: boolean, label = "Please hold"): void {
  state.loading = on;
  timelineEl.querySelector(".loading")?.remove();
  if (on) {
    const d = document.createElement("div");
    d.className = "loading";
    d.innerHTML = `<svg class="hourglass" aria-hidden="true"><use href="#tva-hourglass"/></svg><span>${esc(label)}</span><small>analisi delle timeline in corso…</small>`;
    timelineEl.appendChild(d);
  }
}

async function select(name: string | null): Promise<void> {
  state.selected = name;
  state.commits = null;
  renderList();
  renderTimelineView();
  renderDrawer();
  if (name && state.repoId) {
    try {
      const commits = await api.commits(state.repoId, name, lineName());
      if (state.selected === name) {
        state.commits = commits;
        const ul = document.getElementById("commits");
        if (ul) ul.innerHTML = renderCommits(commits);
      }
    } catch (e) {
      toast(String(e), "err");
    }
  }
}

async function loadSnapshot(refresh: boolean): Promise<void> {
  if (!state.repoId) return;
  setLoading(true, state.base && !state.snap?.bases.includes(state.base) ? `Linea ${shortName(state.base)}` : "Please hold");
  try {
    const viewBase = state.base && !state.snap?.bases.includes(state.base) ? state.base : undefined;
    state.snap = await api.snapshot(state.repoId, refresh, viewBase);
    if (viewBase && state.snap.viewBase !== viewBase) {
      toast(`La linea ${viewBase} non esiste più: torno a ${state.snap.primaryBase}`, "err");
      state.base = null;
    }
    if (state.selected && !state.snap.branches.some((b) => b.name === state.selected)) state.selected = null;
    for (const n of [...state.checked]) if (!state.snap.branches.some((b) => b.name === n)) state.checked.delete(n);
  } catch (e) {
    state.snap = null;
    toast(String(e), "err");
  }
  setLoading(false);
  renderAll();
}

async function selectRepo(id: string): Promise<void> {
  state.repoId = id;
  localStorage.setItem("tk.repo", id);
  state.selected = null;
  state.base = null;
  state.checked.clear();
  state.snap = null;
  renderAll();
  await loadSnapshot(false);
}

async function boot(): Promise<void> {
  initMascot();
  try {
    state.repos = await api.repos();
  } catch (e) {
    toast(`Server non raggiungibile: ${String(e)}`, "err");
    return;
  }
  const url = readUrl();
  const wanted = url.repo && state.repos.some((r) => r.id === url.repo) ? url.repo : state.repoId;
  const id = state.repos.some((r) => r.id === wanted) ? wanted! : state.repos[0]?.id;
  if (!id) {
    renderAll();
    return;
  }
  await selectRepo(id);
  // Reopen the view described by the URL: line first (it may need a new analysis), then filters and selection.
  if (url.filter) state.filter = url.filter;
  if (url.q) state.search = url.q;
  if (url.from && url.to) {
    state.range = "custom";
    state.from = url.from;
    state.to = url.to;
  }
  if (url.line && state.snap && url.line !== state.snap.primaryBase && state.snap.branches.some((b) => b.name === url.line)) {
    state.base = url.line;
    if (state.snap.bases.includes(url.line)) renderAll();
    else await loadSnapshot(false);
  } else renderAll();
  if (url.branch && state.snap?.branches.some((b) => b.name === url.branch)) await select(url.branch);
}
window.addEventListener("hashchange", () => {
  // Manual edits or bookmarks opened in the same tab.
  if (readUrl().repo !== state.repoId || readUrl().branch !== (state.selected ?? undefined)) location.reload();
});

window.addEventListener("resize", () => renderTimelineView());
void boot();
function showShortcuts(): void {
  const keys: [string, string][] = [
    ["/", "Cerca per nome o autore"],
    ["↓ ↑  ·  j k", "Scorri la lista e apri il fascicolo"],
    ["Spazio", "Spunta la variante per la potatura multipla"],
    ["Invio", "Apri la riga a fuoco"],
    ["Esc", "Chiudi modulo, ricerca o fascicolo"],
    ["?", "Mostra questa legenda"]
  ];
  openModal({
    title: "Scorciatoie da tastiera",
    stamp: "info",
    stampText: "Manual",
    html: `<dl class="keys">${keys.map(([k, d]) => `<dt>${k.split("  ·  ").map((x) => x.split(" ").map((c) => `<kbd>${esc(c)}</kbd>`).join(" ")).join(" <span class=\"meta\">o</span> ")}</dt><dd>${esc(d)}</dd>`).join("")}</dl>
      <div class="note">I contatori nell'header filtrano la lista: un secondo clic toglie il filtro. La vista corrente resta nell'indirizzo della pagina, quindi sopravvive al ricaricamento.</div>`
  });
}

/** Move the selection in the registry by `delta` rows (keyboard navigation) and keep the focus on it. */
function moveSelection(delta: number): void {
  const rows = [...listEl.querySelectorAll<HTMLElement>(".row")];
  if (!rows.length) return;
  const cur = rows.findIndex((r) => r.dataset.name === state.selected);
  const next = rows[cur < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, cur + delta))];
  void select(next.dataset.name!);
  listEl.querySelector<HTMLElement>(".row.selected")?.focus({ preventScroll: false });
}

window.addEventListener("keydown", (ev) => {
  const { key: pressed } = ev;
  const modalOpen = !modalEl.classList.contains("hidden");
  if (pressed === "Escape") {
    if (modalOpen) closeModal();
    else if (document.activeElement === document.getElementById("search")) (document.activeElement as HTMLElement).blur();
    else if (state.selected) void select(null);
    return;
  }
  if (modalOpen || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const target = ev.target as HTMLElement;
  const typing = target.matches("input[type=text], textarea, select");
  if (typing) {
    // From the search box, ↓ jumps into the list.
    if (pressed === "ArrowDown" && target.id === "search") {
      ev.preventDefault();
      moveSelection(state.selected ? 0 : 1);
    }
    return;
  }
  if (pressed === "/") {
    ev.preventDefault();
    ($("search") as HTMLInputElement).focus();
  } else if (pressed === "?") {
    ev.preventDefault();
    showShortcuts();
  } else if (pressed === "ArrowDown" || pressed === "j") {
    ev.preventDefault();
    moveSelection(1);
  } else if (pressed === "ArrowUp" || pressed === "k") {
    ev.preventDefault();
    moveSelection(-1);
  } else if ((pressed === "Enter" || pressed === " ") && target.classList.contains("row")) {
    ev.preventDefault();
    if (pressed === "Enter") void select(target.dataset.name!);
    else {
      // Space toggles the prune checkbox, like in a mail client.
      const box = target.querySelector<HTMLInputElement>("input[data-check]");
      if (box && !box.disabled) box.click();
      listEl.querySelector<HTMLElement>(`.row[data-name="${CSS.escape(target.dataset.name!)}"]`)?.focus();
    }
  }
});
