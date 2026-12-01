import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackVisualViewport } from '@/lib/visual-viewport';

class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
}

describe('trackVisualViewport', () => {
  let viewport: FakeViewport;
  let root: HTMLElement;

  beforeEach(() => {
    viewport = new FakeViewport();
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    root = document.createElement('div');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes the visible area straight away', () => {
    trackVisualViewport(root);
    expect(root.style.getPropertyValue('--visual-viewport-height')).toBe('800px');
    expect(root.style.getPropertyValue('--visual-viewport-top')).toBe('0px');
  });

  it('follows the keyboard opening', () => {
    trackVisualViewport(root);
    viewport.height = 420;
    viewport.offsetTop = 120;
    viewport.dispatchEvent(new Event('resize'));
    expect(root.style.getPropertyValue('--visual-viewport-height')).toBe('420px');
    expect(root.style.getPropertyValue('--visual-viewport-top')).toBe('120px');
  });

  it('stops tracking and clears the variables on cleanup', () => {
    const stop = trackVisualViewport(root);
    stop();
    viewport.height = 420;
    viewport.dispatchEvent(new Event('resize'));
    expect(root.style.getPropertyValue('--visual-viewport-height')).toBe('');
  });

  it('does nothing without visualViewport', () => {
    vi.stubGlobal('visualViewport', undefined);
    trackVisualViewport(root)();
    expect(root.style.getPropertyValue('--visual-viewport-height')).toBe('');
  });
});
