// How the history is listed: today's texts by their time, the days before as one line each, which opens into its
// times when you come to it. Pure, for `npm test`.

/** Why Petrel kept a text, said after its time. */
export function reasonLabel(reason: string): string {
  return (
    {
      edit: "while writing",
      ai: "before Claude",
      restore: "before one came back",
      merge: "before a capture",
      before_append: "before a capture",
      before_link: "before a link",
      before_relink: "before a rename",
      conflict: "before settling",
    }[reason] ?? ""
  );
}

export interface Kept {
  id: number;
  reason: string;
  createdAt: number;
}

export interface HistoryRow {
  /** Which text it shows, as its place in the list; the newest of them for a day with several. */
  at: number;
  name: string;
  side: string;
  /** A time under its day. */
  under?: boolean;
}

/** The rows for texts from newest to oldest, with the one looked at (`at`) in sight. */
export function historyRows(kept: Kept[], at: number, name: { day(ms: number): string; time(ms: number): string; today(ms: number): boolean }): HistoryRow[] {
  const out: HistoryRow[] = [];
  for (let k = 0; k < kept.length; ) {
    const v = kept[k];
    if (name.today(v.createdAt)) {
      out.push({ at: k++, name: name.time(v.createdAt), side: reasonLabel(v.reason) });
      continue;
    }
    const day = name.day(v.createdAt);
    let end = k;
    while (end < kept.length && name.day(kept[end].createdAt) === day) end++;
    out.push({ at: k, name: day, side: end - k > 1 ? `${end - k} texts` : reasonLabel(v.reason) });
    if (end - k > 1 && at >= k && at < end) for (let i = k; i < end; i++) out.push({ at: i, name: name.time(kept[i].createdAt), side: reasonLabel(kept[i].reason), under: true });
    k = end;
  }
  return out;
}
