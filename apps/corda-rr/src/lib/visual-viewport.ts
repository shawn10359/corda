/**
 * Mirrors the visual viewport (the part of the page left visible above the
 * on-screen keyboard) into CSS variables on <html>:
 *
 *   --visual-viewport-height  its height, in px
 *   --visual-viewport-top     how far it sits below the top of the layout viewport
 *
 * iOS Safari does not shrink the layout viewport when the keyboard opens, so a
 * sheet pinned to `bottom: 0` (Privy's mobile login sheet) ends up behind the
 * keyboard. globals.css uses these variables to pin that sheet to the bottom of
 * the visible area instead (PROT-4147).
 *
 * Returns a cleanup that stops tracking and removes the variables.
 */
export function trackVisualViewport(root: HTMLElement = document.documentElement): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};

  let frame = 0;
  const write = () => {
    frame = 0;
    root.style.setProperty('--visual-viewport-height', `${viewport.height}px`);
    root.style.setProperty('--visual-viewport-top', `${viewport.offsetTop}px`);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(write);
  };

  write();
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);

  return () => {
    if (frame) cancelAnimationFrame(frame);
    viewport.removeEventListener('resize', schedule);
    viewport.removeEventListener('scroll', schedule);
    root.style.removeProperty('--visual-viewport-height');
    root.style.removeProperty('--visual-viewport-top');
  };
}
