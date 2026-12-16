import { describe, expect, it } from 'vitest';
import { isEventFromFrame } from './frameOrigin';

describe('isEventFromFrame', () => {
  it('accepts the target frame itself and nested child frames inside it', () => {
    const frameWin = { parent: window } as unknown as Window;
    const childWin = { parent: frameWin } as unknown as Window;
    const grandChildWin = { parent: childWin } as unknown as Window;

    expect(isEventFromFrame(frameWin, frameWin)).toBe(true);
    expect(isEventFromFrame(childWin, frameWin)).toBe(true);
    expect(isEventFromFrame(grandChildWin, frameWin)).toBe(true);
  });

  it('rejects sibling frames, the host window, null, and self-referencing/cyclic frames', () => {
    const frameA = { parent: window } as unknown as Window;
    const frameB = { parent: window } as unknown as Window;
    const childOfB = { parent: frameB } as unknown as Window;

    expect(isEventFromFrame(frameB, frameA)).toBe(false);
    expect(isEventFromFrame(childOfB, frameA)).toBe(false);
    expect(isEventFromFrame(window, frameA)).toBe(false);
    expect(isEventFromFrame(null, frameA)).toBe(false);
    expect(isEventFromFrame(frameA, null)).toBe(false);

    const cyclic = {} as { parent?: unknown };
    cyclic.parent = cyclic;
    expect(isEventFromFrame(cyclic as unknown as Window, frameA)).toBe(false);
  });

  it('handles parent access errors and caps traversal depth safely', () => {
    const target = { parent: window } as unknown as Window;
    const throwingSource = {
      get parent() {
        throw new Error('cross-origin');
      },
    } as unknown as Window;
    expect(isEventFromFrame(throwingSource, target)).toBe(false);

    // Depth > 10 should stop and return false
    let node: Record<string, unknown> = { parent: target };
    for (let i = 0; i < 12; i += 1) {
      node = { parent: node };
    }
    expect(isEventFromFrame(node as unknown as Window, target)).toBe(false);
  });
});
