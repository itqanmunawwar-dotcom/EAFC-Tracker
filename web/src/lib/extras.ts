// Musuh Ketat, share recap, Lencana and Hutang Teh Tarik: all worked out from saved matches.
import type { DateRange, Match, Outcome, TableRow } from "../types";
import { buildTable, counts, dayLabel, joint, outcome, shortDay, winLose } from "./stats";

/** Finished matches that count, newest first (the live one is left out). */
const played = (all: Match[]) => all.filter((m) => counts(m) && !m.live);

/** A rage quit is blamed on whoever was losing when the match was abandoned. */
export function quitter(m: Match): string | null {
  if (!m.ended_early || m.home_goals === m.away_goals) return null;
  return m.home_goals < m.away_goals ? m.home_player : m.away_player;
}

/** The session's clown(s) (recap and awards; the 🤡 Badut itself is last-5 form): fewest points per game, then goal
 *  difference per game, among players with 2+ games. [] = everyone level, null = too few matches. */
export function clowns(matches: Match[]): string[] | null {
  const ms = played(matches);
  if (ms.length < 3) return null;
  const st = buildTable(ms).filter((s) => s.p >= 2);
  if (st.length < 2) return null;
  const cmp = (a: TableRow, b: TableRow) => a.pts / a.p - b.pts / b.p || a.gd / a.p - b.gd / b.p;
  st.sort(cmp);
  const names = st.filter((s) => cmp(s, st[0]) === 0).map((s) => s.name);
  return names.length === st.length ? [] : names;
}

const longest = (res: Outcome[], ok: (r: Outcome) => boolean) => {
  let best = 0;
  let cur = 0;
  for (const r of res) {
    cur = ok(r) ? cur + 1 : 0;
    best = Math.max(best, cur);
  }
  return best;
};

// ------------------------------------------------------------ musuh ketat ---
export interface Rivalry {
  n: number;
  w: number;
  d: number;
  l: number;
  gf: number;
  ga: number;
  quitsA: number;
  quitsB: number;
  bestA: [number, number] | null;   // A's biggest win, A's goals first
  bestB: [number, number] | null;
  last5: Outcome[];                 // A's results, oldest first
  streak: { who: string; n: number } | null;
  verdict: string;
}

/** Everything between a and b, from a's side. */
export function rivalry(all: Match[], a: string, b: string): Rivalry {
  const r: Rivalry = { n: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, quitsA: 0, quitsB: 0,
    bestA: null, bestB: null, last5: [], streak: null, verdict: "" };
  const res: Outcome[] = [];               // newest first
  for (const m of played(all)) {
    const side = m.home_player === a && m.away_player === b ? "home"
      : m.home_player === b && m.away_player === a ? "away" : null;
    if (!side) continue;
    const gf = side === "home" ? m.home_goals : m.away_goals;
    const ga = side === "home" ? m.away_goals : m.home_goals;
    const o = outcome(m, side);
    r.n++;
    r.gf += gf;
    r.ga += ga;
    if (o === "W") r.w++;
    else if (o === "D") r.d++;
    else r.l++;
    res.push(o);
    const q = quitter(m);
    if (q === a) r.quitsA++;
    else if (q === b) r.quitsB++;
    if (gf > ga && (!r.bestA || gf - ga > r.bestA[0] - r.bestA[1])) r.bestA = [gf, ga];
    if (ga > gf && (!r.bestB || ga - gf > r.bestB[0] - r.bestB[1])) r.bestB = [ga, gf];
  }
  r.last5 = res.slice(0, 5).reverse();
  if (res.length && res[0] !== "D") {
    let n = 0;
    while (n < res.length && res[n] === res[0]) n++;
    if (n >= 2) r.streak = { who: res[0] === "W" ? a : b, n };
  }
  const gap = r.w - r.l;
  const [up, down] = gap > 0 ? [a, b] : [b, a];
  r.verdict = !r.n ? "Belum pernah jumpa. Takut ke?"
    : !gap ? "Sama kuat, sama hampeh."
    : Math.abs(gap) === 1 ? `${up} depan sikit je. Rematch!`
    : Math.abs(gap) >= r.n / 2 ? `${down} anak ikan ${up}.`
    : `${up} tengah pegang kolar ${down}.`;
  return r;
}

/** The two who have played each other most, to start the Musuh tab with. */
export function topRivals(all: Match[]): [string, string] | null {
  const n: Record<string, number> = {};
  for (const m of played(all)) {
    const k = JSON.stringify([m.home_player, m.away_player].sort());
    n[k] = (n[k] || 0) + 1;
  }
  const top = Object.entries(n).sort((x, y) => y[1] - x[1])[0];
  return top ? (JSON.parse(top[0]) as [string, string]) : null;
}

// ----------------------------------------------------------------- recap ---
/** A message for the group chat about the matches in the period. */
export function recapText(matches: Match[], range: DateRange, title: string, link: string): string {
  const games = played(matches);
  const st = buildTable(games);
  const goals = games.reduce((n, m) => n + m.home_goals + m.away_goals, 0);
  const out = [`⚽ ${title} · ${range.label}`, `${games.length} game, ${goals} gol`, ""];
  if (st.length) {
    const top = st.filter((s) => s.pts === st[0].pts && s.gd === st[0].gd && s.gf === st[0].gf);
    out.push(`🏆 Juara: ${joint(top.map((s) => s.name))} (${st[0].pts} mata)`);
  }
  const c = clowns(games);
  if (c?.length) out.push(`🤡 Badut: ${joint(c)}`);
  const worst = games
    .map((m) => ({ m, gap: Math.abs(m.home_goals - m.away_goals) }))
    .sort((x, y) => y.gap - x.gap)[0];
  if (worst && worst.gap >= 3) {
    const wl = winLose(worst.m)!;
    const lo = Math.min(worst.m.home_goals, worst.m.away_goals);
    const hi = Math.max(worst.m.home_goals, worst.m.away_goals);
    out.push(`⚰️ Kena belasah: ${wl.L} ${lo}–${hi} ${wl.W}`);
  }
  const q: Record<string, number> = {};
  for (const m of games) {
    const who = quitter(m);
    if (who) q[who] = (q[who] || 0) + 1;
  }
  const most = Math.max(0, ...Object.values(q));
  if (most) out.push(`🏳️ Paling koyak: ${joint(Object.keys(q).filter((k) => q[k] === most))} (${most}×)`);
  if (st.length) {
    out.push("", ...st.map((s, i) => `${i + 1}. ${s.name}: ${s.pts} mata (${s.w}M ${s.d}S ${s.l}K)`));
  }
  if (!games.length) out.push("Takde game lagi. Mai main!");
  out.push("", link);
  return out.join("\n");
}

/** A link to exactly this period, so "last session" still means that day when opened tomorrow. */
export function periodLink(range: DateRange): string {
  const h = new URLSearchParams(
    range.from && range.from === range.to ? { kind: "day", day: range.from }
      : range.from || range.to
        ? { kind: "range", ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) }
        : { kind: "all" }
  );
  return `${location.origin}${location.pathname}#${h}`;
}

// --------------------------------------------------------- hutang teh tarik ---
export interface Debt {
  name: string;
  owes: number;
  last: string;      // the latest session they were the clown
}

/** Every session's clown owes a round of teh tarik. Shared clowns each owe one. */
export function tehTarik(all: Match[]): Debt[] {
  const d: Record<string, Debt> = {};
  const days = [...new Set(played(all).map((m) => m.session_date))].sort();
  for (const day of days) {
    for (const name of clowns(all.filter((m) => m.session_date === day)) || []) {
      const e = (d[name] ??= { name, owes: 0, last: day });
      e.owes++;
      e.last = day;
    }
  }
  return Object.values(d).sort((a, b) => b.owes - a.owes || b.last.localeCompare(a.last) || a.name.localeCompare(b.name));
}

// --------------------------------------------------------------- lencana ---
export interface Badge {
  icon: string;
  label: string;
  why: string;
  shame?: boolean;
}

/** Badges for good and shameful moments, kept forever (all-time). */
export function lencana(all: Match[]): Record<string, Badge[]> {
  const per: Record<string, { res: Outcome[]; p: number; gf: number; cs: number; max: number;
    worst: number; quits: number; pensWon: number }> = {};
  for (const m of [...played(all)].reverse()) {       // oldest first, for runs
    for (const side of ["home", "away"] as const) {
      const me = m[`${side}_player`]!;
      const gf = side === "home" ? m.home_goals : m.away_goals;
      const ga = side === "home" ? m.away_goals : m.home_goals;
      const s = (per[me] ??= { res: [], p: 0, gf: 0, cs: 0, max: 0, worst: 0, quits: 0, pensWon: 0 });
      const o = outcome(m, side);
      s.res.push(o);
      s.p++;
      s.gf += gf;
      if (ga === 0) s.cs++;
      s.max = Math.max(s.max, gf);
      if (gf < ga) s.worst = Math.max(s.worst, ga - gf);
      if (quitter(m) === me) s.quits++;
      if (o === "W" && gf === ga) s.pensWon++;      // level on goals, won the shootout
    }
  }
  const titles: Record<string, number> = {};          // sessions won outright
  for (const day of new Set(played(all).map((m) => m.session_date))) {
    const ms = played(all).filter((m) => m.session_date === day);
    if (ms.length < 3) continue;
    const [top, next] = buildTable(ms);
    if (top && (!next || top.pts > next.pts || top.gd > next.gd || top.gf > next.gf)) {
      titles[top.name] = (titles[top.name] || 0) + 1;
    }
  }
  const clownCount: Record<string, number> = {};
  for (const debt of tehTarik(all)) clownCount[debt.name] = debt.owes;

  const out: Record<string, Badge[]> = {};
  for (const [name, s] of Object.entries(per)) {
    const b: Badge[] = [];
    const add = (ok: boolean, icon: string, label: string, why: string, shame = false) =>
      ok && b.push({ icon, label, why, shame });
    const wins = longest(s.res, (r) => r === "W");
    const losses = longest(s.res, (r) => r === "L");
    add(s.p >= 50, "🎖️", "Veteran", `${s.p} game dimain`);
    add(wins >= 5, "👑", "Menang 5 berturut", `paling lama ${wins} menang berturut`);
    add(s.gf >= 50, "🎰", "50 gol", `${s.gf} gol semua sekali`);
    add(s.max >= 5, "🎯", "5 gol satu game", `paling banyak ${s.max} gol dalam satu game`);
    add(s.cs >= 5, "🧱", "5 clean sheet", `${s.cs} game tak bolos`);
    add(s.pensWon >= 1, "🥅", "Raja penalti", `menang ${s.pensWon} penalti`);
    add((titles[name] || 0) >= 3, "🏆", "Juara 3 sesi", `juara ${titles[name]} sesi`);
    add(s.worst >= 5, "⚰️", "Kena belasah 5 gol", `kalah paling teruk beza ${s.worst} gol`, true);
    add(losses >= 5, "💩", "Kalah 5 berturut", `paling lama ${losses} kalah berturut`, true);
    add(s.quits >= 1, "🏳️", "Pernah koyak", `${s.quits} kali cabut lari masa kalah`, true);
    add((clownCount[name] || 0) >= 3, "🤡", "Badut tetap", `${clownCount[name]} kali jadi badut`, true);
    out[name] = b;
  }
  return out;
}

export const dateShort = (d: string) => (d ? shortDay(d) : "");
export const dateLong = (d: string) => (d ? dayLabel(d) : "");
