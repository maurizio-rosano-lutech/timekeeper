import type { BaseRelation, BranchInfo, RepoSnapshot } from "../../shared/types.ts";
import { esc, fmtDate, shortName, STATUS_LABEL } from "./format.ts";

export interface TimelineOptions {
  from: Date;
  to: Date;
  /** Base branch used as the sacred timeline. */
  base: string;
  selected: string | null;
  visible: Set<string>;
  onSelect: (name: string) => void;
}

const NS = "http://www.w3.org/2000/svg";
const PAD_L = 40;
const PAD_R = 90;
const PAD_T = 78;
const PAD_B = 46;
const H_TOP = 300; // room above the sacred timeline for open variants
const H_BOT = 230; // room below for reconverged variants
/** Commits behind the sacred timeline beyond which a variant crosses the red line. */
export const REDLINE_BEHIND = 100;
const CHAR_W = 6.2;
const BEZEL = 56; // horizontal space taken by the screen bezel

interface P {
  x: number;
  y: number;
}

interface Node {
  b: BranchInfo;
  pts: P[];
  side: 1 | -1;
  open: boolean;
  start: P;
  end: P;
  fromSacred: boolean;
  clipped: boolean;
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

function bezier(p0: P, p1: P, p2: P, p3: P, n = 28): P[] {
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
    });
  }
  return out;
}

/** Build a tapered ribbon (filled polygon) around a polyline; `w(t)` gives the width along it. */
function ribbon(pts: P[], w: (t: number) => number): string {
  const left: P[] = [];
  const right: P[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[Math.min(i + 1, pts.length - 1)];
    const r = pts[Math.max(i - 1, 0)];
    const dx = q.x - r.x;
    const dy = q.y - r.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const hw = w(i / (pts.length - 1)) / 2;
    left.push({ x: p.x + nx * hw, y: p.y + ny * hw });
    right.push({ x: p.x - nx * hw, y: p.y - ny * hw });
  }
  const f = (p: P): string => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
  return `M ${left.map(f).join(" L ")} L ${right.reverse().map(f).join(" L ")} Z`;
}

function polyline(pts: P[]): string {
  return "M " + pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" L ");
}

function pointAt(pts: P[], x: number): P {
  if (x <= pts[0].x) return pts[0];
  if (x >= pts[pts.length - 1].x) return pts[pts.length - 1];
  let best = pts[0];
  for (const p of pts) if (Math.abs(p.x - x) < Math.abs(best.x - x)) best = p;
  return best;
}

export function renderTimeline(container: HTMLElement, snap: RepoSnapshot, opts: TimelineOptions): void {
  container.innerHTML = "";
  const width = Math.max(container.clientWidth - BEZEL - 24, 640);
  const innerW = width - PAD_L - PAD_R;
  const t0 = opts.from.getTime();
  const t1 = opts.to.getTime();
  const x = (iso: string | Date): number => PAD_L + ((new Date(iso).getTime() - t0) / (t1 - t0)) * innerW;
  const clampX = (v: number): number => Math.min(Math.max(v, PAD_L), PAD_L + innerW);
  const now = new Date();
  const yBase = PAD_T + H_TOP;
  const height = yBase + H_BOT + PAD_B;
  // The sacred timeline undulates gently, like on the TVA monitors.
  const sacredY = (px: number): number => yBase + Math.sin(px / 75) * 3.2;
  const relOf = (b: BranchInfo): BaseRelation | undefined => b.relations.find((r) => r.base === opts.base);
  const lifeOf = (b: BranchInfo): number => {
    const r = relOf(b)!;
    return Math.max(0, Math.round((new Date(r.mergeDate ?? b.tip.date).getTime() - new Date(r.forkDate).getTime()) / 86_400_000));
  };
  const useParents = opts.base === snap.primaryBase;
  // A variant used as the centre line only shows what was born from it or merged into it.
  const sacredView = snap.bases.includes(opts.base);

  const items = snap.branches.filter((b) => b.name !== opts.base && relOf(b) && opts.visible.has(b.name) && (sacredView || relOf(b)!.related !== false));
  const inWindow = (b: BranchInfo): boolean => {
    const p = relOf(b)!;
    const start = new Date(p.forkDate).getTime();
    const end = new Date(p.mergeDate ?? b.tip.date).getTime();
    return end >= t0 && start <= t1;
  };
  const shown = items.filter(inWindow);
  const openB = shown.filter((b) => !relOf(b)!.merged);
  const mergedB = shown.filter((b) => relOf(b)!.merged);

  // Vertical scales: distance from the sacred line = divergence (commits behind) for open variants,
  // lifetime for reconverged ones. Square-root scales keep outliers on screen.
  const maxBehind = Math.max(REDLINE_BEHIND * 1.6, ...openB.map((b) => relOf(b)!.behind));
  const offTop = (behind: number): number => 26 + Math.sqrt(Math.min(behind, maxBehind) / maxBehind) * (H_TOP - 46);
  const maxLife = Math.max(30, ...mergedB.map(lifeOf));
  const offBot = (life: number): number => 26 + Math.sqrt(Math.min(life, maxLife) / maxLife) * (H_BOT - 46);
  const redOff = Math.min(offTop(REDLINE_BEHIND), H_TOP - 14);

  // Build nodes parents-first so children can grow out of their parent's vein.
  const nodes = new Map<string, Node>();
  const pending = new Set(shown.map((b) => b.name));
  const byName = new Map(shown.map((b) => [b.name, b]));
  let progress = true;
  while (pending.size && progress) {
    progress = false;
    for (const name of [...pending]) {
      const b = byName.get(name)!;
      const rel = relOf(b)!;
      const open = !rel.merged;
      const side: 1 | -1 = open ? -1 : 1;
      const parentName = useParents ? b.parent?.name : undefined;
      const parentPending = parentName !== undefined && pending.has(parentName) && parentName !== name;
      if (parentPending && nodes.size + pending.size > 1 && progress === false && [...pending].some((n) => n !== name)) {
        // wait for the parent unless nothing else can make progress this round
        if (byName.has(parentName)) continue;
      }
      const parent = parentName ? nodes.get(parentName) : undefined;
      const useParent = !!parent && parent.side === side && !!b.parent && useParents;
      let start: P;
      let clipped = false;
      if (useParent) {
        const sx = clampX(x(b.parent!.forkDate));
        start = pointAt(parent!.pts, sx);
      } else {
        const forkT = new Date(rel.forkDate).getTime();
        clipped = forkT < t0;
        const sx = clipped ? PAD_L : x(rel.forkDate);
        start = { x: sx, y: sacredY(sx) };
      }
      let pts: P[];
      let end: P;
      if (open) {
        const ex = Math.max(clampX(x(b.tip.date)), start.x + 18);
        let ey = yBase - offTop(rel.behind);
        if (useParent) ey = Math.min(ey, start.y - 22);
        if (clipped) start = { x: PAD_L, y: (start.y + ey) / 2 };
        end = { x: ex, y: ey };
        const dx = ex - start.x;
        pts = bezier(start, { x: start.x + dx * 0.28, y: start.y + (ey - start.y) * 0.06 }, { x: start.x + dx * 0.62, y: start.y + (ey - start.y) * 0.72 }, end);
      } else {
        const ex = Math.max(clampX(x(rel.mergeDate ?? b.tip.date)), start.x + 14);
        end = useParent ? pointAt(parent!.pts, ex) : { x: ex, y: sacredY(ex) };
        const depth = offBot(lifeOf(b)) * side;
        const dx = end.x - start.x;
        const sag = (useParent ? Math.max(18, Math.abs(depth) * 0.6) : Math.abs(depth)) * side;
        pts = bezier(start, { x: start.x + dx * 0.22, y: start.y + sag }, { x: start.x + dx * 0.78, y: end.y + sag }, end);
      }
      nodes.set(name, { b, pts, side, open, start, end, fromSacred: !useParent, clipped });
      pending.delete(name);
      progress = true;
    }
  }

  const svg = el("svg", { width, height, viewBox: `0 0 ${width} ${height}` });
  const defs = el("defs");
  defs.innerHTML = `
    <filter id="glow" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="2.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <filter id="glow-wide" x="-5%" y="-400%" width="110%" height="900%"><feGaussianBlur stdDeviation="6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
  svg.appendChild(defs);

  // Temporal coordinates (months).
  const axis = el("g", { class: "axis" });
  axis.appendChild(el("text", { class: "caption", x: PAD_L, y: 44 }, "TEMPORAL COORDINATES"));
  // Tick unit follows the window: months for long spans, weeks or days when the view is zoomed in.
  const spanDays = (t1 - t0) / 86_400_000;
  const unit: "month" | "week" | "day" = spanDays > 150 ? "month" : spanDays > 42 ? "week" : "day";
  const dayStep = spanDays > 21 ? 2 : 1;
  const cursor = unit === "month" ? new Date(opts.from.getFullYear(), opts.from.getMonth(), 1) : new Date(opts.from.getFullYear(), opts.from.getMonth(), opts.from.getDate());
  if (unit === "week") cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7)); // back to Monday
  const label = (d: Date): string =>
    unit === "month" ? d.toLocaleDateString("it-IT", { month: "short", year: "2-digit" }) : d.toLocaleDateString("it-IT", { day: "numeric", month: "short" });
  while (cursor.getTime() <= t1) {
    if (cursor.getTime() >= t0) {
      const cx = x(cursor);
      axis.appendChild(el("line", { x1: cx, x2: cx, y1: PAD_T - 16, y2: height - PAD_B + 6 }));
      axis.appendChild(el("text", { x: cx + 4, y: PAD_T - 22 }, label(cursor)));
    }
    if (unit === "month") cursor.setMonth(cursor.getMonth() + 1);
    else cursor.setDate(cursor.getDate() + (unit === "week" ? 7 : dayStep));
  }
  svg.appendChild(axis);

  // Red lines: the thresholds a variant must not cross.
  const red = el("g", { class: "redline" });
  for (const yy of [yBase - redOff, yBase + redOff]) {
    red.appendChild(el("line", { x1: PAD_L - 20, x2: width - PAD_R + 60, y1: yy, y2: yy }));
  }
  red.appendChild(el("text", { x: width - PAD_R + 58, y: yBase - redOff - 6, "text-anchor": "end" }, `REDLINE · ${REDLINE_BEHIND}+ COMMIT INDIETRO`));
  red.appendChild(el("text", { x: PAD_L - 16, y: yBase + redOff + 14 }, "REDLINE"));
  svg.appendChild(red);

  // Sacred timeline.
  const sacredPts: P[] = [];
  for (let px = PAD_L - 20; px <= width - PAD_R + 60; px += 6) sacredPts.push({ x: px, y: sacredY(px) });
  const sacredD = polyline(sacredPts);
  const sacred = el("g", { class: `sacred-g${sacredView ? "" : " variant"}` });
  sacred.appendChild(el("path", { class: "sacred-halo", d: sacredD }));
  sacred.appendChild(el("path", { class: "sacred", d: sacredD }));
  sacred.appendChild(el("path", { class: "sacred-flow", d: sacredD }));
  sacred.appendChild(el("text", { class: "sacred-label", x: PAD_L, y: yBase - 14 }, sacredView ? `SACRED TIMELINE · ${opts.base.toUpperCase()}` : `VARIANT LINE · ${shortName(opts.base).toUpperCase()}`));
  const pulse = el("circle", { class: "pulse", r: 3 });
  pulse.appendChild(el("animateMotion", { dur: "11s", repeatCount: "indefinite", path: sacredD }));
  sacred.appendChild(pulse);
  svg.appendChild(sacred);

  if (now.getTime() >= t0 && now.getTime() <= t1) {
    const nx = x(now);
    const g = el("g", { class: "now" });
    g.appendChild(el("line", { x1: nx, x2: nx, y1: PAD_T - 16, y2: height - PAD_B + 6 }));
    g.appendChild(el("text", { x: nx + 5, y: height - PAD_B + 20 }, "NOW"));
    svg.appendChild(g);
  }

  // Branches: reconverged arches first (under), then open veins on top.
  const tooltip = document.getElementById("tooltip")!;
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const overlaps = (r: { x: number; y: number; w: number; h: number }): boolean =>
    placed.some((p) => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y);

  const draw = (n: Node): void => {
    const b = n.b;
    const rel = relOf(b)!;
    const g = el("g", { class: `branch ${b.status}${opts.selected === b.name ? " selected" : ""}`, "data-name": b.name, "data-sx": n.start.x.toFixed(1), "data-sy": n.start.y.toFixed(1), "data-ex": n.end.x.toFixed(1), "data-ey": n.end.y.toFixed(1) });
    const widthFn = n.open ? (t: number): number => 2.8 - 1.7 * t : (t: number): number => 2.1 - 0.9 * Math.sin(Math.PI * t);
    g.appendChild(el("path", { class: "vein", d: ribbon(n.pts, widthFn) }));
    g.appendChild(el("path", { class: "center", d: polyline(n.pts) }));
    if (n.fromSacred && !n.clipped) g.appendChild(el("circle", { class: "start", cx: n.start.x, cy: n.start.y, r: 2.6 }));
    if (n.open) {
      // Target tag at the tip, like the file cards on the TVA monitor.
      const tag = el("g", { class: "tag", transform: `translate(${n.end.x.toFixed(1)} ${n.end.y.toFixed(1)}) rotate(-8)` });
      tag.appendChild(el("rect", { x: -5, y: -6.5, width: 10, height: 13, rx: 1.6 }));
      tag.appendChild(el("rect", { class: "inner", x: -2.5, y: -3.5, width: 5, height: 7, rx: 0.8 }));
      g.appendChild(tag);
    }

    // Label with simple collision avoidance; hidden labels show on hover/selection.
    const name = shortName(b.name);
    const w = name.length * CHAR_W + 6;
    const rightSide = n.end.x + 10 + w > PAD_L + innerW + 70;
    let lx: number;
    let ly: number;
    let anchor = "start";
    if (n.open) {
      lx = rightSide ? n.end.x - 12 : n.end.x + 12;
      anchor = rightSide ? "end" : "start";
      ly = n.end.y + 4;
    } else {
      const mid = n.pts[Math.floor(n.pts.length / 2)];
      lx = mid.x;
      anchor = "middle";
      ly = mid.y + (n.side === 1 ? 13 : -6);
    }
    let rect = { x: anchor === "end" ? lx - w : anchor === "middle" ? lx - w / 2 : lx, y: ly - 10, w, h: 12 };
    let tries = 0;
    let dir = n.side === 1 ? 1 : -1;
    while (overlaps(rect) && tries < 6) {
      tries++;
      ly += 12 * dir * (tries % 2 === 1 ? tries : -tries);
      rect = { ...rect, y: ly - 10 };
    }
    const hidden = overlaps(rect) && opts.selected !== b.name;
    if (!hidden) placed.push(rect);
    else g.classList.add("label-hidden");
    g.appendChild(el("text", { x: lx, y: ly, "text-anchor": anchor }, name));

    const hit = el("path", { class: "hit", d: polyline(n.pts) });
    hit.addEventListener("click", () => opts.onSelect(b.name));
    hit.addEventListener("mousemove", (ev) => {
      const parentLine = b.parent && useParents ? `<br/><span class="muted">cresciuto da ${esc(shortName(b.parent.name))} il ${esc(fmtDate(b.parent.forkDate))}</span>` : "";
      tooltip.innerHTML = `<span class="eyebrow">VARIANT FILE · ${esc(b.tip.sha.slice(0, 7))}</span><b>${esc(b.name)}</b><br/><span class="muted">${esc(STATUS_LABEL[b.status])} · ${rel.commits} commit · ${rel.behind} indietro · ${esc(b.tip.author)}</span><br/>
        <span class="muted">fork ${esc(fmtDate(rel.forkDate))} → ${rel.merged ? "merge " + esc(fmtDate(rel.mergeDate)) : "ultimo " + esc(fmtDate(b.tip.date))}</span>${parentLine}<br/>${esc(b.suggestion.reason)}`;
      tooltip.classList.remove("hidden");
      const tw = tooltip.offsetWidth;
      tooltip.style.left = `${Math.min(ev.clientX + 14, window.innerWidth - tw - 10)}px`;
      tooltip.style.top = `${ev.clientY + 14}px`;
    });
    hit.addEventListener("mouseleave", () => tooltip.classList.add("hidden"));
    g.appendChild(hit);
    svg.appendChild(g);
  };
  const ordered = [...nodes.values()];
  ordered.filter((n) => !n.open).forEach(draw);
  ordered.filter((n) => n.open).sort((a, b) => a.end.y - b.end.y).forEach(draw);
  // Keep the selected branch on top.
  const sel = svg.querySelector(".branch.selected");
  if (sel) svg.appendChild(sel);

  const screen = document.createElement("div");
  screen.className = "screen";
  const glass = document.createElement("div");
  glass.className = "screen-glass";
  const ticker = document.createElement("div");
  ticker.className = "screen-ticker";
  ticker.innerHTML = `<span>${sacredView ? `BRANCH ${esc(snap.repo.name.toUpperCase())} · ${shown.length} VARIANTI IN VISTA` : `LINE ${esc(shortName(opts.base).toUpperCase())} · ${shown.length} VARIANTI LEGATE`}</span><span>${openB.length} APERTE · ${mergedB.length} RICONVERGITE</span><span>NOW ${esc(now.toLocaleDateString("it-IT"))} · ${esc(now.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }))}</span>`;
  glass.appendChild(ticker);
  glass.appendChild(svg);
  if (shown.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = sacredView ? "Nessuna variante nell'intervallo selezionato" : `Nessuna variante nata da ${shortName(opts.base)} o confluita in lei nell'intervallo`;
    glass.appendChild(empty);
  }
  screen.appendChild(glass);
  container.appendChild(screen);
}

/** Duration of the pruning effect; callers wait this long before re-rendering. */
export const PRUNE_MS = 2400;

/**
 * "Reset charge" effect, TVA-style: flash on the screen, charge rings at the tip,
 * then the vein burns from the tip back to the fork while an ember eats it,
 * and a PRUNED stamp slams next to the tip. Resolves when the effect is over.
 */
export function markPruning(container: HTMLElement, name: string): Promise<void> {
  const g = container.querySelector<SVGGElement>(`.branch[data-name="${CSS.escape(name)}"]`);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!g) return Promise.resolve();
  g.classList.remove("selected");
  g.classList.add("pruning");
  if (reduced) return new Promise((r) => setTimeout(r, 200));

  const svg = g.ownerSVGElement!;
  svg.appendChild(g); // bring on top of every other vein
  g.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
  const width = Number(svg.getAttribute("width")) || 1000;
  const ex = Number(g.dataset.ex ?? g.dataset.sx ?? 0);
  const ey = Number(g.dataset.ey ?? g.dataset.sy ?? 0);
  const d = g.querySelector<SVGPathElement>(".center")?.getAttribute("d") ?? "";
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };

  // Full-screen flash (CSS animation, starts on insertion).
  svg.appendChild(el("rect", { class: "prune-flash", x: 0, y: 0, width: "100%", height: "100%" }));

  // Ticker goes into alarm mode.
  const ticker = container.querySelector<HTMLElement>(".screen-ticker span");
  if (ticker) {
    ticker.textContent = `⚠ RESET CHARGE · PRUNING ${name.toUpperCase()}`;
    ticker.classList.add("alarm");
  }

  const fx = el("g", { class: "prune-fx" });
  g.appendChild(fx);

  // Charge rings expanding from the tip (SMIL started explicitly, so the timing is ours).
  const rings: [number, number, number][] = [[0, 56, 2.6], [180, 86, 1.6], [360, 120, 1]];
  for (const [delay, r, w] of rings) {
    const ring = el("circle", { class: "reset-charge", cx: ex, cy: ey, r: 3, "stroke-width": w });
    const ar = el("animate", { attributeName: "r", from: 3, to: r, dur: "1s", begin: "indefinite", fill: "freeze", calcMode: "spline", keySplines: "0.2 0.7 0.3 1" });
    const ao = el("animate", { attributeName: "opacity", from: 1, to: 0, dur: "1s", begin: "indefinite", fill: "freeze" });
    ring.appendChild(ar);
    ring.appendChild(ao);
    fx.appendChild(ring);
    later(delay, () => { ar.beginElement(); ao.beginElement(); });
  }

  // Crosshair locking on the tip.
  const cross = el("g", { class: "prune-cross", transform: `translate(${ex} ${ey})` });
  for (const [x1, y1, x2, y2] of [[-14, 0, -6, 0], [6, 0, 14, 0], [0, -14, 0, -6], [0, 6, 0, 14]]) cross.appendChild(el("line", { x1, y1, x2, y2 }));
  cross.appendChild(el("circle", { r: 9 }));
  fx.appendChild(cross);

  // The burn: a bright stroke over the vein, erased from the tip toward the fork, with an ember riding it.
  if (d) {
    const burn = el("path", { class: "prune-burn", d, pathLength: 1 });
    const ab = el("animate", { attributeName: "stroke-dashoffset", from: 0, to: -1, dur: "1.35s", begin: "indefinite", fill: "freeze", calcMode: "spline", keySplines: "0.45 0 0.55 1" });
    burn.appendChild(ab);
    fx.appendChild(burn);
    const ember = el("circle", { class: "prune-ember", r: 4.5 });
    const am = el("animateMotion", { path: d, dur: "1.35s", begin: "indefinite", fill: "freeze", keyPoints: "1;0", keyTimes: "0;1", calcMode: "linear" });
    ember.appendChild(am);
    fx.appendChild(ember);
    later(520, () => {
      g.classList.add("burning");
      ember.classList.add("lit");
      ab.beginElement();
      am.beginElement();
    });
  }

  // PRUNED stamp slammed next to the tip.
  const sx = Math.max(60, Math.min(width - 60, ex));
  const sy = ey < 110 ? ey + 34 : ey - 30;
  const stampPos = el("g", { transform: `translate(${sx} ${sy}) rotate(-8)` });
  const stamp = el("g", { class: "prune-stamp" });
  stamp.appendChild(el("rect", { x: -40, y: -12, width: 80, height: 24, rx: 2 }));
  stamp.appendChild(el("rect", { x: -36, y: -8, width: 72, height: 16, rx: 1 }));
  stamp.appendChild(el("text", { x: 0, y: 4.5, "text-anchor": "middle" }, "PRUNED"));
  stampPos.appendChild(stamp);
  fx.appendChild(stampPos);

  return new Promise((resolve) => later(PRUNE_MS, () => { timers.forEach(clearTimeout); resolve(); }));
}
