import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { Dialog } from './Dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
afterEach(() => {
  container?.remove();
});

function Harness() {
  const [open, setOpen] = useState(false);
  const [, rerender] = useState(0);
  return (
    <>
      <button id="opener" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        // A new onClose every render, as inline handlers are.
        <Dialog title="Name it" onClose={() => setOpen(false)}>
          <input id="field" autoFocus onChange={() => rerender((n) => n + 1)} />
        </Dialog>
      )}
    </>
  );
}

describe('Dialog focus', () => {
  it('keeps an autofocused field focused, and returns focus to the opener on close', async () => {
    container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<Harness />));

    const opener = document.getElementById('opener')!;
    opener.focus();
    await act(async () => opener.click());
    expect(document.activeElement?.id).toBe('field');

    // A re-render inside the dialog doesn't bounce focus out of it.
    const field = document.getElementById('field') as HTMLInputElement;
    await act(async () => {
      field.value = 'x';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.activeElement?.id).toBe('field');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.getElementById('field')).toBeNull();
    expect(document.activeElement).toBe(opener);
    await act(async () => root.unmount());
  });
});
