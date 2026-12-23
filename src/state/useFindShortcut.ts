import { type RefObject, useEffect } from "react";

/** Ctrl+F goes to the search field of the open view, unless a dialog is in front of it. */
export function useFindShortcut(input: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isFind = event.ctrlKey && !event.altKey && !event.shiftKey && event.code === "KeyF";
      if (!isFind || document.querySelector("dialog:modal")) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [input]);
}
