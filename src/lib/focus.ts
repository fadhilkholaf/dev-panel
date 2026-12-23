/**
 * Call it when the focused element may be about to disappear, e.g. a Retry button. Waits for the
 * next render; if nothing has the focus then, it goes to the open view's `data-focus-fallback`.
 */
export function restoreLostFocus() {
  setTimeout(() => {
    if (document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>("[data-focus-fallback]")?.focus();
  });
}
