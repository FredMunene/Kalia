/**
 * One requestAnimationFrame loop for the homepage (Scrolltide engine pattern):
 * Lenis advances first, then each scroll-driven section reads its own progress
 * and writes styles directly. Nothing goes through React state per frame.
 */
import Lenis from "lenis";

export const clamp = (v: number, min = 0, max = 1) => Math.min(max, Math.max(min, v));
export const range = (v: number, a: number, b: number) => clamp((v - a) / (b - a));
export const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

export function pinProgress(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight;
  return { p: clamp(-rect.top / Math.max(1, rect.height - vh)), rect, vh };
}

type FrameFn = (time: number) => void;
const subscribers = new Set<FrameFn>();
let lenis: Lenis | null = null;

/** Start once while the homepage is mounted. Returns a stop function. */
export function startScroll(): () => void {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Smoothing is the only change to how the page scrolls; reduced motion turns it off.
  if (!reduced) lenis = new Lenis({ lerp: 0.09, smoothWheel: true, wheelMultiplier: 0.9 });
  let raf = 0;
  const loop = (time: number) => {
    lenis?.raf(time);
    subscribers.forEach((fn) => fn(time));
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return () => {
    cancelAnimationFrame(raf);
    lenis?.destroy();
    lenis = null;
  };
}

function onFrame(fn: FrameFn) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/** Runs render(p) for one pinned section, only while on screen and when progress moved. */
export function drive(section: HTMLElement, render: (p: number) => void) {
  let last = -1;
  return onFrame(() => {
    const { p, rect, vh } = pinProgress(section);
    if (rect.bottom < 0 || rect.top > vh) return;
    if (Math.abs(p - last) < 0.00005) return;
    last = p;
    render(p);
  });
}

export function scrollToTarget(selector: string) {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) return;
  if (lenis) lenis.scrollTo(target, { duration: 1.6 });
  else target.scrollIntoView();
}

/** Adds .is-in to [data-reveal] elements the first time they are seen. */
export function watchReveals(root: HTMLElement) {
  const all = () => root.querySelectorAll<HTMLElement>("[data-reveal]:not(.is-in)");
  if (!("IntersectionObserver" in window)) {
    all().forEach((el) => el.classList.add("is-in"));
    return () => {};
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add("is-in");
        io.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" }
  );
  all().forEach((el) => io.observe(el));
  // If anything stops the observer, never leave content hidden.
  const fallback = window.setTimeout(() => all().forEach((el) => el.classList.add("is-in")), 2500);
  return () => {
    window.clearTimeout(fallback);
    io.disconnect();
  };
}

/** Sizes a one-line wordmark to its container by measuring it (not by vw). */
export function fitWordmark(el: HTMLElement) {
  const fit = () => {
    const parent = el.parentElement;
    if (!parent) return;
    el.style.fontSize = "100px";
    const width = el.scrollWidth;
    const target = parent.clientWidth;
    if (width > 0) el.style.fontSize = `${Math.floor((100 * target) / width) - 1}px`;
  };
  fit();
  const ro = new ResizeObserver(fit);
  if (el.parentElement) ro.observe(el.parentElement);
  document.fonts?.ready.then(fit).catch(() => {});
  return () => ro.disconnect();
}
