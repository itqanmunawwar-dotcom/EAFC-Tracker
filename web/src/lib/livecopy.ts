/** Live tab captions.
 *  - topPill(): what is happening in THIS match. One at a time, shown under "LIVE · 70'".
 *  - formLines(): form and history going into the match. Every one that applies, under the score.
 *  Copy is the group's own; names are passed as { b: name } so the page can bold them. */
import type { LiveRow, Match, Outcome } from "../types";
import { counts, outcome } from "./stats";

export type Part = string | { b: string };
export interface Caption {
  key: string;
  parts: Part[];
  cls?: string;            // extra class for the top pill (colour)
}

type Side = "home" | "away";
const other = (s: Side): Side => (s === "home" ? "away" : "home");

// ---------------------------------------------------------------- top pill

const RECENT = 8;          // game minutes a "moment" caption (T8, T9, T10) stays up

/** Goals in order with who scored each (pre = already on the board when tracking began). */
function goalList(L: LiveRow) {
  const out: { m: number; h: number; a: number; by: Side; pre: boolean }[] = [];
  let ph = 0;
  let pa = 0;
  for (const g of L.goals || []) {
    const by: Side | null = g.h > ph ? "home" : g.a > pa ? "away" : null;
    if (by) out.push({ m: g.m, h: g.h, a: g.a, by, pre: !!g.pre });
    ph = g.h;
    pa = g.a;
  }
  return out;
}

export function topPill(L: LiveRow, minute: number): Caption | null {
  const name = (s: Side) => ({ b: L[`${s}_player`] || (s === "home" ? "Home" : "Away") });
  const h = L.home_goals;
  const a = L.away_goals;
  const d = h - a;
  const losing: Side | null = d > 0 ? "away" : d < 0 ? "home" : null;
  const gl = goalList(L);
  const live = gl.filter((g) => !g.pre);
  const last = live[live.length - 1];
  const prev = live[live.length - 2];
  const isLast = (g: (typeof gl)[number]) => g === gl[gl.length - 1] && g.h === h && g.a === a;
  const recent = (g: { m: number }) => minute - g.m <= RECENT;

  // T3 late drama: an 85'+ goal that levels it or puts someone ahead from level
  if (last && isLast(last) && last.m >= 85) {
    const before = last.by === "home" ? last.h - 1 - last.a : last.h - (last.a - 1);
    if (last.h === last.a || before === 0) {
      return { key: "T3", parts: ["Last minute kena pulakk ", name(other(last.by))] };
    }
  }
  // T10 instant reply: conceded, then equalised within 2 minutes
  if (last && prev && isLast(last) && recent(last) && last.h === last.a
      && prev.by !== last.by && last.m - prev.m <= 2) {
    return { key: "T10", parts: ["Sheesh ", name(last.by), " lock in mode"] };
  }
  // T9 quick-fire: the same side scored twice within 3 minutes
  if (last && prev && isLast(last) && recent(last) && prev.by === last.by && last.m - prev.m <= 3) {
    return { key: "T9", parts: ["Apa jadi wei ", name(other(last.by)), ", laju nya bolos dua"] };
  }
  // T8 early goal: scored in the first 5 minutes (only goal so far)
  if (live.length === 1 && gl.length === 1 && isLast(live[0]) && live[0].m <= 5 && recent(live[0])) {
    return { key: "T8", parts: ["Belum apa apa ", name(other(live[0].by)), " dah kena"] };
  }
  // T1 / T2 crash out: someone was 2+ up, now level or behind
  let leadH = 0;
  let leadA = 0;
  for (const g of gl) {
    leadH = Math.max(leadH, g.h - g.a);
    leadA = Math.max(leadA, g.a - g.h);
  }
  if (leadH >= 2 && d <= 0) return { key: "T2", parts: ["Jangan crash out lagi ", name("home")] };
  if (leadA >= 2 && d >= 0) return { key: "T2", parts: ["Jangan crash out lagi ", name("away")] };
  // Controller: a 3-2+ match that swung by 2 (nail-biter), or extra time / pens within a goal (T5)
  const swung = Math.max(leadH, leadA) >= 2;
  const nail = Math.min(h, a) >= 2 && Math.abs(d) <= 1 && swung;
  const extra = (minute > 90 || L.went_to_pens) && Math.abs(d) <= 1;
  if (nail || extra) return { key: extra ? "T5" : "nail", parts: ["Controller masing masing tengah peluh 😰"] };
  // T11 half-time: 3+ goals down at the break
  if (minute >= 45 && minute <= 50 && losing && Math.abs(d) >= 3) {
    return { key: "T11", parts: ["Control emosi yaa ", name(losing)] };
  }
  // Kenduri: 70'+ and 4+ goals in it
  if (minute >= 70 && Math.abs(d) >= 4) return { key: "kenduri", parts: ["Ada kenduri 😂"], cls: "kenduri" };
  // T6 goal fest
  if (h + a >= 6) return { key: "T6", parts: ["Masing masing emosi ke time defend"] };
  // T7 boring
  if (h === 0 && a === 0 && minute >= 70) return { key: "T7", parts: ["Bila nak goal ni 🥱"] };
  return null;
}

// ---------------------------------------------------------------- form lines

/** Results before this match, newest first (finished, counted matches only). */
export function pastForm(all: Match[], name: string | null, skipId: string | null): Outcome[] {
  if (!name) return [];
  const out: Outcome[] = [];
  for (const m of all) {
    if (m.id === skipId || m.live || !counts(m)) continue;
    const side = m.home_player === name ? "home" : m.away_player === name ? "away" : null;
    if (side) out.push(outcome(m, side));
  }
  return out;
}

/** How many of the newest results in a row pass `ok`. */
const run = (f: Outcome[], ok: (r: Outcome) => boolean) => {
  const i = f.findIndex((r) => !ok(r));
  return i < 0 ? f.length : i;
};

/** `me`'s results against `opp`, newest first. */
function h2h(all: Match[], me: string, opp: string, skipId: string | null): Outcome[] {
  const out: Outcome[] = [];
  for (const m of all) {
    if (m.id === skipId || m.live || !counts(m)) continue;
    if (m.home_player === me && m.away_player === opp) out.push(outcome(m, "home"));
    else if (m.away_player === me && m.home_player === opp) out.push(outcome(m, "away"));
  }
  return out;
}

/** Longest winning run anyone has had (all time). */
function recordWinRun(all: Match[], skipId: string | null): number {
  const cur: Record<string, number> = {};
  let best = 0;
  for (let i = all.length - 1; i >= 0; i--) {            // oldest first
    const m = all[i];
    if (m.id === skipId || m.live || !counts(m)) continue;
    for (const side of ["home", "away"] as const) {
      const p = m[`${side}_player`];
      if (!p) continue;
      cur[p] = outcome(m, side) === "W" ? (cur[p] || 0) + 1 : 0;
      best = Math.max(best, cur[p]);
    }
  }
  return best;
}

export const LOSS_RUN = 2;     // existing "taik" lines
const HOT = 3;                 // F1, F2: won this many in a row
const UNBEATEN = 5;            // F4
const WINLESS = 4;             // F5
const H2H_RUN = 3;             // F7, F8
const DRAWS = 3;               // F11

export function formLines(
  L: LiveRow,
  all: Match[],
  badut: string[],
  ranksBefore: string[] | null,      // table order before this match (null = unknown)
  ranksNow: string[] | null          // with the live score
): Caption[] {
  const out: Caption[] = [];
  const id = L.match_id;
  const sides = (["home", "away"] as const).filter((s) => L[`${s}_player`]);
  const P = (s: Side) => ({ b: L[`${s}_player`]! });
  const record = recordWinRun(all, id);

  for (const s of sides) {
    const me = L[`${s}_player`]!;
    const now = outcome(L, s);
    const f = pastForm(all, me, id);
    const wins = run(f, (r) => r === "W");
    const losses = run(f, (r) => r === "L");
    const tag = (k: string) => `${k}-${s}`;

    if (losses >= LOSS_RUN) {
      out.push(now === "L"
        ? { key: tag("taik-L"), parts: ["Nampak macam ", P(s), " sambung mandi taik ni 💩"] }
        : { key: tag("taik"), parts: ["Mampukah ", P(s), " kemas taik beliau? 💩"] });
    }
    if (wins >= HOT && now === "L") {
      out.push({ key: tag("F1"), parts: ["Ada orang nak hilang winning streak dia"] });
    }
    const goat = now === "W" && wins + 1 >= 3 && wins + 1 >= record;
    if (goat) {
      out.push({ key: tag("F12"), parts: [P(s), ` might actually be the GOAT. ${wins + 1} berturut turut kalau menang`] });
    } else if (wins >= HOT && now === "W") {
      out.push({ key: tag("F2"), parts: ["Gila babi, kalau menang ni ", P(s), ` dah menang ${wins + 1} kali`] });
    }
    if (run(f, (r) => r !== "L") >= UNBEATEN && now === "L") {
      out.push({ key: tag("F4"), parts: ["Masuk washing machine ke tadi ", P(s), " kenapa tiber Washed 🫧"] });
    }
    if (run(f, (r) => r !== "W") >= WINLESS && now === "W") {
      out.push({ key: tag("F5"), parts: ["Nampaknya taik ", P(s), " boleh jadi baja 🌱?"] });
    }
    if (run(f, (r) => r === "D") >= DRAWS && now === "D") {
      out.push({ key: tag("F11"), parts: ["Asyik seri je ", P(s), " ni"] });
    }
  }

  if (badut.some((b) => sides.some((s) => L[`${s}_player`] === b))) {
    out.push({ key: "F6", parts: ["Badut is playing"] });
  }

  if (sides.length === 2) {
    const win: Side | null = outcome(L, "home") === "W" ? "home" : outcome(L, "away") === "W" ? "away" : null;
    if (win) {
      const lose = other(win);
      const hh = h2h(all, L[`${win}_player`]!, L[`${lose}_player`]!, id);
      const lostRun = run(hh, (r) => r === "L");
      const wonRun = run(hh, (r) => r === "W");
      if (lostRun >= H2H_RUN) {
        out.push({ key: "F7", parts: ["Anak ikan ", P(win), " sembelih bapak ayam ", P(lose), "?"] });
      }
      if (wonRun >= H2H_RUN) {
        out.push({ key: "F8", parts: ["Gila babi, kalau menang ni ", P(win), ` dah menang ${wonRun + 1} kali lawan `, P(lose), " berturut turut"] });
      }
      // F9 giant-killing: last place beating #1
      if (ranksBefore && ranksBefore.length >= 3
          && ranksBefore[0] === L[`${lose}_player`] && ranksBefore[ranksBefore.length - 1] === L[`${win}_player`]) {
        out.push({ key: "F9", parts: [P(lose), " Nak bagi confidence dekat ", P(win), " ke?"] });
      }
    }
    // F10 leader slipping: #1 is losing and the live table knocks them off the top
    if (ranksBefore && ranksNow && ranksBefore.length >= 2) {
      const top = ranksBefore[0];
      const ts = sides.find((s) => L[`${s}_player`] === top);
      if (ts && outcome(L, ts) === "L" && ranksNow[0] !== top) {
        out.push({ key: "F10", parts: ["Nombor satu nak jatuh 😱"] });
      }
    }
  }
  return out;
}

/** Only one form line is shown: the most notable one, in this order. */
const LINE_ORDER = ["F12", "F9", "F7", "F8", "F10", "F1", "F4", "taik-L", "taik", "F2", "F5", "F11", "F6"];
export function topLine(lines: Caption[]): Caption | null {
  const rank = (c: Caption) => {
    const i = LINE_ORDER.indexOf(c.key.replace(/-(home|away)$/, ""));
    return i < 0 ? LINE_ORDER.length : i;
  };
  return [...lines].sort((a, b) => rank(a) - rank(b))[0] || null;
}
