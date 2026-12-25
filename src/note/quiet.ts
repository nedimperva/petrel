// The page, quieter: while you type, the title bar, sidebar, margin and footer fade almost to nothing. They come
// back when the mouse moves (a real move, not a twitch) or the window loses focus. A class on <html>, so every
// piece of chrome only needs a CSS rule. What you open while the rest is faded (Ctrl H, Ctrl L) comes up at full
// strength: it is named in `data-shown` on <html> until you type again.

import { prefs } from "../settings/prefs";

const CLASS = "writing-quiet";
let x = -1;
let y = -1;

/** Typing in the page: the chrome steps back, if the owner wants it to. */
export function hush() {
  shown.clear();
  delete document.documentElement.dataset.shown;
  if (prefs().quiet) document.documentElement.classList.add(CLASS);
}

export function wake() {
  document.documentElement.classList.remove(CLASS);
}

/** What was just opened, so it is not faded with the rest: the margin, the column on the left, or the foot. */
const shown = new Set<string>();
export function reveal(part: "about" | "side" | "foot") {
  shown.add(part);
  document.documentElement.dataset.shown = [...shown].join(" ");
}

/** Listens for the mouse and focus; returns the cleanup. */
export function watchQuiet(): () => void {
  const move = (e: MouseEvent) => {
    // A few pixels of drift on a touchpad while typing should not bring everything back.
    const far = x >= 0 && Math.abs(e.clientX - x) + Math.abs(e.clientY - y) >= 6;
    if (x < 0 || far) {
      x = e.clientX;
      y = e.clientY;
    }
    if (far && document.documentElement.classList.contains(CLASS)) wake();
  };
  const reset = () => {
    x = -1;
    wake();
  };
  addEventListener("mousemove", move, { passive: true });
  addEventListener("blur", reset);
  return () => {
    removeEventListener("mousemove", move);
    removeEventListener("blur", reset);
  };
}
