// Handy (Repertoire, Studien): Die Seite scrollt normal, das Brett steht oben. Bei einer neuen Stellung geht es zurück
// nach oben – aber nur, wenn das Brett teilweise aus dem Bild gescrollt ist (sonst bliebe kurzes Ruckeln ohne Nutzen).
import { useEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from './hooks';

/** Scroller der Seite: am Handy ist jede Seite (`main`) ihr eigener Scroller. */
const scrollerOf = (el: HTMLElement) => el.closest('main');

export function useRevealBoard(key: unknown, ref: RefObject<HTMLElement>, enabled: boolean) {
  const prev = useRef(key);
  useEffect(() => {
    if (prev.current === key) return;
    prev.current = key;
    const el = ref.current;
    if (!enabled || !el) return;
    const sc = scrollerOf(el);
    if (!sc || sc.scrollTop <= 0) return;
    if (el.getBoundingClientRect().top >= sc.getBoundingClientRect().top - 1) return;
    sc.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [key, ref, enabled]);
}

/** Seite so scrollen, dass `el` oben steht (ohne scrollIntoView: das würde auch die Seiten-Spur verschieben). */
export function scrollPageTo(el: HTMLElement | null, gap = 8) {
  const sc = el && scrollerOf(el);
  if (!el || !sc) return;
  const top = sc.scrollTop + el.getBoundingClientRect().top - sc.getBoundingClientRect().top - gap;
  sc.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}
