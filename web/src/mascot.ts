/**
 * Minute, the office mascot: an original rubber-hose clock that keeps real time,
 * bounces, blinks, follows the cursor with its eyes, waves and talks in a speech bubble.
 * The SVG lives statically in index.html so re-renders never restart its animations.
 */
import { esc } from "./format.ts";

type Mood = "happy" | "shock" | "dizzy" | "wave";

const reduced = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const rand = (min: number, max: number): number => min + Math.random() * (max - min);
const pick = <T>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)];

const GREETINGS = [
  "Ciao! Ufficio branch della TVA, come posso aiutarti?",
  "Benvenuto! Diamo un'occhiata alle varianti.",
  "Le linee temporali sono tutte qui. Prego, accomodati."
];
const IDLE = [
  "Hai controllato i nexus event di oggi?",
  "Un branch confluito è un branch felice.",
  "Il tempo scorre. Le varianti pure.",
  "Ricorda: develop e master sono sacri.",
  "Potare per tempo evita i paradossi.",
  "Tic, tac. Qualche release da chiudere?"
];
const POKES = ["Ehi, sono io la mascotte, non toccare il vetro!", "Sì? Dimmi pure.", "Tutto sotto controllo, per ora.", "Che ore sono? Esattamente adesso."];

let mascot: SVGSVGElement | null = null;
let bubble: HTMLElement | null = null;
let sayTimer = 0;
let moodTimer = 0;
let idleTimer = 0;
let dayBase = 0;
let lastSec = -1;

function clock(): void {
  if (!mascot) return;
  const d = new Date();
  const sec = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  if (sec < lastSec) dayBase += 86_400; // midnight: keep the angles monotonic so the hands never spin back
  lastSec = sec;
  const t = sec + dayBase;
  const set = (cls: string, deg: number): void => {
    const hand = mascot!.querySelector<SVGLineElement>(`.hand.${cls}`);
    if (hand) hand.style.transform = `rotate(${deg}deg)`;
  };
  set("h", t / 120);
  set("m", t / 10);
  set("s", t * 6);
}

function scheduleBlink(): void {
  window.setTimeout(() => {
    mascot?.classList.add("blink");
    window.setTimeout(() => mascot?.classList.remove("blink"), 150);
    scheduleBlink();
  }, rand(2500, 6500));
}

function scheduleIdle(): void {
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    if (!reduced() && !document.hidden && bubble?.hidden) say(pick(IDLE), 3600);
    scheduleIdle();
  }, rand(75_000, 130_000));
}

function look(ev: MouseEvent): void {
  if (!mascot || reduced()) return;
  const r = mascot.getBoundingClientRect();
  const cx = r.left + r.width * 0.5;
  const cy = r.top + r.height * 0.4;
  const dx = ev.clientX - cx;
  const dy = ev.clientY - cy;
  const dist = Math.hypot(dx, dy) || 1;
  const k = Math.min(1, dist / 260) * 2.6;
  mascot.style.setProperty("--px", `${((dx / dist) * k).toFixed(2)}px`);
  mascot.style.setProperty("--py", `${((dy / dist) * k).toFixed(2)}px`);
}

/** Show a line in the speech bubble and move the mouth while it is up. */
export function say(text: string, ms = 3200): void {
  if (!mascot || !bubble) return;
  window.clearTimeout(sayTimer);
  bubble.innerHTML = esc(text);
  bubble.hidden = false;
  bubble.classList.remove("in");
  void bubble.offsetWidth; // restart the pop-in animation
  bubble.classList.add("in");
  mascot.classList.add("talking");
  sayTimer = window.setTimeout(() => {
    bubble!.hidden = true;
    mascot!.classList.remove("talking");
  }, ms);
  scheduleIdle();
}

/** A short reaction: happy hop, shocked jump, dizzy wobble or a wave. */
export function mood(m: Mood, ms = 1800): void {
  if (!mascot) return;
  window.clearTimeout(moodTimer);
  mascot.classList.remove("happy", "shock", "dizzy", "wave");
  void mascot.getBoundingClientRect();
  mascot.classList.add(m);
  moodTimer = window.setTimeout(() => mascot?.classList.remove(m), ms);
}

export function initMascot(): void {
  mascot = document.querySelector<SVGSVGElement>("#clock");
  bubble = document.getElementById("bubble");
  if (!mascot) return;
  clock();
  window.setInterval(clock, 1000);
  scheduleBlink();
  scheduleIdle();
  document.addEventListener("mousemove", look, { passive: true });
  const wrap = document.getElementById("mascot-wrap");
  wrap?.addEventListener("mouseenter", () => mascot?.classList.add("wave"));
  wrap?.addEventListener("mouseleave", () => mascot?.classList.remove("wave"));
  wrap?.addEventListener("click", () => {
    mood("happy", 1200);
    say(pick(POKES), 2600);
  });
  // Cartoon entrance, then a greeting with a wave.
  mascot.classList.add("enter");
  mascot.addEventListener("animationend", (ev) => {
    if (ev.animationName === "pop") mascot?.classList.remove("enter");
  });
  window.setTimeout(() => {
    mood("wave", 2600);
    say(pick(GREETINGS), 3600);
  }, 900);
}
