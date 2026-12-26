import type { CSSProperties } from 'react';
import { NARROW_VIEWPORT_QUERY } from './breakpoints';

const COMPACT_MENU_WIDTHS: Record<string, number> = { heading: 200, list: 208, insert: 216, more: 188 };

/** Keeps an open toolbar menu inside the viewport while `NARROW_VIEWPORT_QUERY` matches. */
export function trackCompactMenuPlacement(
  menu: string | null,
  trigger: HTMLElement | null,
  apply: (placement: CSSProperties | null) => void,
): () => void {
  if (!menu) { apply(null); return () => {}; }
  const media = window.matchMedia(NARROW_VIEWPORT_QUERY);
  const update = () => {
    if (!media.matches) return apply(null);
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect(), width = COMPACT_MENU_WIDTHS[menu] ?? 216, gutter = 8, gap = 6;
    const spaceAbove = rect.top - gap - gutter, spaceBelow = window.innerHeight - rect.bottom - gap - gutter;
    const maxEdge = window.innerWidth - gutter - width;
    apply({
      ...(spaceAbove >= spaceBelow
        ? { bottom: window.innerHeight - rect.top + gap, top: 'auto', maxHeight: Math.max(80, spaceAbove) }
        : { top: rect.bottom + gap, bottom: 'auto', maxHeight: Math.max(80, spaceBelow) }),
      ...(menu === 'heading' || menu === 'list'
        ? { left: Math.min(Math.max(gutter, rect.left), maxEdge), right: 'auto' }
        : { right: Math.min(Math.max(gutter, window.innerWidth - rect.right), maxEdge), left: 'auto' }),
    });
  };
  update();
  media.addEventListener('change', update);
  window.addEventListener('resize', update);
  window.addEventListener('scroll', update, true);
  return () => {
    media.removeEventListener('change', update);
    window.removeEventListener('resize', update);
    window.removeEventListener('scroll', update, true);
  };
}
