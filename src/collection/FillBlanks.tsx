// A prompt with blanks, about to run on a note: its text with the blanks in it, as on its card. Tab goes to the next
// blank, Enter runs it.

import { onMount } from "solid-js";
import { Act } from "../ui";
import { createBlanks } from "./blankState";
import InlineTemplate from "./InlineTemplate";

export default function FillBlanks(p: {
  title: string;
  text: string;
  /** `{{selection}}`: what was selected on the page. */
  selection?: string | null;
  onRun(text: string): void;
  onClose(): void;
}) {
  let el!: HTMLDivElement;
  const state = createBlanks(
    () => p.text,
    () => p.selection,
  );
  const run = () => {
    void state.keep();
    p.onRun(state.out());
  };
  onMount(() => {
    // Under the ones that filled themselves, the first to answer.
    const all = [...el.querySelectorAll<HTMLElement>("[data-inline-blank]")];
    (all.find((x) => x.classList.contains("state-unfilled")) ?? all[0])?.focus();
  });

  return (
    <div class="scrim top" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div class="palette fill" role="dialog" aria-label={`Fill in ${p.title}`} ref={el}>
        <div class="fill-body">
          <h2 class="peek-title">{p.title}</h2>
          <InlineTemplate text={p.text} state={state} onSubmit={run} onEscape={p.onClose} />
        </div>
        <footer class="palette-foot">
          <Act key="↵" name="Run on the note" onClick={run} />
        </footer>
      </div>
    </div>
  );
}
