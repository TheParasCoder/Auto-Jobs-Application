// Keyboard focus for inline editors: opening one moves the focus into it, closing it returns the
// focus to the control that opened it, so the focus is never left on a removed element.
import { useEffect, useRef } from 'react';

export function focusById(...ids: readonly (string | null | undefined)[]): void {
  for (const id of ids) {
    if (id === null || id === undefined) continue;
    const element = document.getElementById(id);
    if (element !== null && !(element instanceof HTMLButtonElement && element.disabled)) {
      element.focus();
      return;
    }
  }
}

/**
 * `open` is the id of whatever is open (null: nothing). When it changes, `onChange` is told the
 * previous and the next value after the DOM has been updated, and decides where the focus goes.
 */
export function useFocusOnChange<T>(open: T, onChange: (previous: T, next: T) => void): void {
  const previous = useRef(open);
  const handler = useRef(onChange);
  useEffect(() => {
    handler.current = onChange;
  });
  useEffect(() => {
    if (Object.is(previous.current, open)) return;
    const before = previous.current;
    previous.current = open;
    handler.current(before, open);
  }, [open]);
}
