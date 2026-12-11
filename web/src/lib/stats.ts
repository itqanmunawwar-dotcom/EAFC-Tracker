import type {
  BadutInfo,
  BanterCard,
  DateRange,
  FilterState,
  LiveRow,
  Match,
  MovementInfo,
  Outcome,
  RecordTag,
  TableRow,
} from "../types";

export const STALE_S = 90;
export const FT_SHOW_S = 60;

export const dayLabel = (d: string) =>
  new Date(d + "T12:00:00").toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

export const timeLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

export const isoLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const todaySession = () => isoLocal(new Date(Date.now() - 6 * 3600e3));

export const addDays = (s: string, n: number) => {
  const d = new Date(s + "T12:00:00");
  d.setDate(d.getDate() + n);
  return isoLocal(d);
};

export const monday = (s: string) =>
  addDays(s, -((new Date(s + "T12:00:00").getDay() + 6) % 7));

export const shortDay = (s: string) =>
  new Date(s + "T12:00:00").toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });

export const monthLabel = (m: string) =>
  new Date(m + "-15T12:00:00").toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });

export const span = (a: string, b: string) => `${shortDay(a)} – ${shortDay(b)}`;

export const ago = (iso: string) => (Date.now() - new Date(iso).getTime()) / 1000;

export const agoLabel = (s: number) =>
  s < 10
    ? "just now"
    : s < 60
      ? `${Math.round(s)}s ago`
      : s < 3600
        ? `${Math.round(s / 60)} min ago`
        : `${Math.round(s / 3600)} h ago`;

export const team = (
  m: Pick<Match, "home_team" | "away_team" | "home_code" | "away_code">,
  side: "home" | "away"
): string => {
  const full = m[`${side}_team`];
  const code = m[`${side}_code`];
  return full || (code && code !== "?" ? code : "");
};

export const counts = (m: Pick<Match, "home_player" | "away_player">): boolean =>
  Boolean(m.home_player && m.away_player);

export const shootout = (
  m: Pick<Match, "went_to_pens" | "home_pens" | "away_pens">
): boolean =>
  Boolean(
    m.went_to_pens &&
      m.home_pens != null &&
      m.away_pens != null &&
      m.home_pens !== m.away_pens
  );

export function outcome(
  m: Pick<Match, "home_goals" | "away_goals" | "went_to_pens" | "home_pens" | "away_pens">,
  side: "home" | "away"
): Outcome {
  let a = m.home_goals;
  let b = m.away_goals;
  if (a === b && shootout(m)) {
    a = m.home_pens!;
    b = m.away_pens!;
  }
  if (side === "away") [a, b] = [b, a];
  return a > b ? "W" : a === b ? "D" : "L";
}

export const hue = (name: string) =>
  [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export const joint = (names: string[]) =>
  names.length > 2
    ? `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`
    : names.join(" & ");

export function isLiveNow(live: LiveRow | null): boolean {
  return Boolean(live && live.status === "playing" && ago(live.updated_at) < STALE_S);
}

export function getLiveMatch(live: LiveRow | null, all: Match[]): Match | null {
  if (!live || live.status !== "playing" || !live.match_id || ago(live.updated_at) >= STALE_S) {
    return null;
  }
  if (!live.home_player || !live.away_player || all.some((m) => m.id === live.match_id)) {
    return null;
  }
  return {
    id: live.match_id,
    live: true,
    played_at: live.started_at || live.updated_at,
    session_date: todaySession(),
    home_player: live.home_player,
    away_player: live.away_player,
    home_code: live.home_code,
    away_code: live.away_code,
    home_team: live.home_team,
    away_team: live.away_team,
    home_goals: live.home_goals,
    away_goals: live.away_goals,
    home_pens: live.home_pens,
    away_pens: live.away_pens,
    went_to_pens: !!live.went_to_pens,
    ended_early: false,
    ended_minute: live.minute,
    goals: live.goals,
  };
}

export function getRange(F: FilterState, all: Match[], lm: Match | null): DateRange {
  const t = todaySession();
  const last = [lm?.session_date, all[0]?.session_date].filter(Boolean).sort().at(-1);
  switch (F.kind) {
    case "session":
      return last
        ? { from: last, to: last, label: `Last session · ${dayLabel(last)}` }
        : { from: null, to: null, label: "Last session" };
    case "day": {
      const d = F.day || last;
      return d
        ? { from: d, to: d, label: dayLabel(d) }
        : { from: null, to: null, label: "Pick a day" };
    }
    case "week": {
      const a = monday(t);
      return { from: a, to: addDays(a, 6), label: `This week · ${span(a, addDays(a, 6))}` };
    }
    case "lastweek": {
      const a = addDays(monday(t), -7);
      return { from: a, to: addDays(a, 6), label: `Last week · ${span(a, addDays(a, 6))}` };
    }
    case "7d":
      return { from: addDays(t, -6), to: t, label: `Last 7 days · ${span(addDays(t, -6), t)}` };
    case "30d":
      return { from: addDays(t, -29), to: t, label: `Last 30 days · ${span(addDays(t, -29), t)}` };
    case "month": {
      const m = F.month || t.slice(0, 7);
      return { from: m + "-01", to: m + "-31", label: monthLabel(m) };
    }
    case "range": {
      const a = F.from || null;
      const b = F.to || null;
      return {
        from: a,
        to: b,
        label: a && b ? span(a, b) : a ? `From ${dayLabel(a)}` : b ? `Until ${dayLabel(b)}` : "All time",
      };
    }
    default:
      return { from: null, to: null, label: "All time" };
  }
}

export const inRange = (m: Match, r: { from: string | null; to: string | null }) =>
  (!r.from || m.session_date >= r.from) && (!r.to || m.session_date <= r.to);

export type StandingsMode = "pts" | "ppg";

/** limit: count only each player's last `limit` games (0 = every game). matches: newest first.
 *  roster: players listed even before their first game (round robin). */
export function buildTable(
  matches: Match[],
  mode: StandingsMode = "pts",
  limit = 0,
  roster: string[] = []
): TableRow[] {
  const t: Record<string, TableRow> = {};
  let keep: Set<string> | null = null;               // "matchId:side" inside the player's window
  if (limit > 0) {
    keep = new Set();
    const seen: Record<string, number> = {};
    for (const m of matches) {
      if (!counts(m)) continue;
      for (const side of ["home", "away"] as const) {
        const me = m[`${side}_player`]!;
        if ((seen[me] = (seen[me] || 0) + 1) <= limit) keep.add(`${m.id}:${side}`);
      }
    }
  }
  const row = (p: string): TableRow =>
    (t[p] ??= {
      name: p,
      p: 0,
      w: 0,
      d: 0,
      l: 0,
      gf: 0,
      ga: 0,
      pts: 0,
      gd: 0,
      form: [],
      teams: {},
      fav: "",
    });

  for (const p of roster) row(p);
  for (const m of [...matches].reverse()) {
    if (!counts(m)) continue;
    const sides: [string, number, number, "home" | "away"][] = [
      [m.home_player!, m.home_goals, m.away_goals, "home"],
      [m.away_player!, m.away_goals, m.home_goals, "away"],
    ];
    for (const [me, gf, ga, side] of sides) {
      if (keep && !keep.has(`${m.id}:${side}`)) continue;
      const s = row(me);
      const res = outcome(m, side);
      s.p++;
      s.gf += gf;
      s.ga += ga;
      if (res === "W") s.w++;
      else if (res === "D") s.d++;
      else s.l++;
      s.form.push(res);
      if (m.live) s.formLive = true;
      const tm = team(m, side);
      if (tm) s.teams[tm] = (s.teams[tm] || 0) + 1;
    }
  }

  return Object.values(t)
    .map((s) => ({
      ...s,
      pts: s.w * 3 + s.d,
      gd: s.gf - s.ga,
      fav: Object.entries(s.teams).sort((a, b) => b[1] - a[1])[0]?.[0] || "",
    }))
    .sort((a, b) => {
      if (mode === "ppg") {
        const ppgDiff = (b.p ? b.pts / b.p : 0) - (a.p ? a.pts / a.p : 0);
        if (Math.abs(ppgDiff) > 1e-9) return ppgDiff;
      }
      return b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || a.name.localeCompare(b.name);
    });
}

export function getMovement(
  ms: Match[],
  lm: Match | null,
  mode: StandingsMode = "pts",
  limit = 0,
  roster: string[] = []
): MovementInfo {
  const ref = lm || ms.find(counts) || null;
  const st = buildTable(lm ? [lm, ...ms] : ms, mode, limit, roster);
  if (!ref) return { st, before: null, ref: null, why: "" };
  const before = buildTable(lm ? ms : ms.filter((m) => m !== ref), mode, limit, roster).map(
    (s) => s.name
  );
  return {
    st,
    before,
    ref,
    why: lm ? "with the live score" : "after the last match",
  };
}

export function getMoveDelta(name: string, index: number, mv: MovementInfo) {
  if (!mv.before) return null;
  const was = mv.before.indexOf(name);
  const played = mv.ref ? [mv.ref.home_player, mv.ref.away_player].includes(name) : false;
  if (was < 0) {
    return played ? { dir: "up" as const, text: "new", title: "New in the table" } : null;
  }
  if (was > index) {
    return {
      dir: "up" as const,
      text: `▲${was - index}`,
      title: `Up ${was - index} ${mv.why}`,
    };
  }
  if (was < index) {
    return {
      dir: "down" as const,
      text: `▼${index - was}`,
      title: `Down ${index - was} ${mv.why}`,
    };
  }
  return null;
}

export function buildTeamKeys(all: Match[]) {
  const codeOf: Record<string, string> = {};
  const names: Record<string, Record<string, number>> = {};
  const code = (m: Match, side: "home" | "away") => {
    const c = m[`${side}_code`];
    return c && c !== "?" ? c.toUpperCase() : "";
  };
  for (const m of all) {
    for (const side of ["home", "away"] as const) {
      const n = m[`${side}_team`];
      if (n && code(m, side)) codeOf[n.toLowerCase()] = code(m, side);
    }
  }
  const key = (m: Match, side: "home" | "away") => {
    const n = m[`${side}_team`];
    return code(m, side) || (n && codeOf[n.toLowerCase()]) || n || "";
  };
  for (const m of all) {
    for (const side of ["home", "away"] as const) {
      const k = key(m, side);
      const n = m[`${side}_team`];
      if (k && n) {
        (names[k] ??= {})[n] = (names[k][n] || 0) + 1;
      }
    }
  }
  const label = (k: string) =>
    Object.entries(names[k] || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || k;
  return { key, label };
}

export function getFavourites(all: Match[]): Record<string, { team: string; p: number }> {
  const club = buildTeamKeys(all);
  const used: Record<string, Record<string, { k: string; p: number; w: number }>> = {};
  for (const m of all) {
    if (!counts(m)) continue;
    for (const side of ["home", "away"] as const) {
      const k = club.key(m, side);
      const player = m[`${side}_player`];
      if (!k || !player) continue;
      const t = ((used[player] ??= {})[k] ??= { k, p: 0, w: 0 });
      t.p++;
      if (outcome(m, side) === "W") t.w++;
    }
  }
  return Object.fromEntries(
    Object.entries(used).map(([n, ts]) => {
      const t = Object.values(ts).sort(
        (a, b) => b.p - a.p || b.w - a.w || a.k.localeCompare(b.k)
      )[0];
      return [n, { team: club.label(t.k), p: t.p }];
    })
  );
}

export const BADUT_GAMES = 5;      // form window: each player's last N games
const BADUT_ACTIVE_DAYS = 14;      // only players seen within this many days of the latest session

/** The Badut: worst form over each player's last 5 games (fewest points, then worst goal
 *  difference over those games). Only players with 5+ games who played recently count, so
 *  someone who stopped coming doesn't keep the title. Level at the bottom = joint Badut;
 *  everyone level = nobody. */
export function findBadut(all: Match[]): BadutInfo {
  const ms = all.filter((m) => counts(m) && !m.live);       // newest first
  const latest = ms[0]?.session_date;
  if (!latest) return { names: [], day: "", form: {} };
  const since = new Date(latest + "T00:00:00Z");
  since.setUTCDate(since.getUTCDate() - BADUT_ACTIVE_DAYS);
  const cutoff = since.toISOString().slice(0, 10);
  const active = new Set(
    ms.filter((m) => m.session_date >= cutoff).flatMap((m) => [m.home_player!, m.away_player!])
  );
  const st = buildTable(ms, "pts", BADUT_GAMES).filter((s) => s.p >= BADUT_GAMES && active.has(s.name));
  if (st.length < 2) return { names: [], day: latest, form: {} };
  const cmp = (a: TableRow, b: TableRow) => a.pts - b.pts || a.gd - b.gd;
  st.sort(cmp);
  const worst = st.filter((s) => cmp(s, st[0]) === 0);
  if (worst.length === st.length) return { names: [], day: latest, form: {} };
  return {
    names: worst.map((s) => s.name),
    day: latest,
    form: Object.fromEntries(worst.map((s) => [s.name, s.form])),
  };
}

function leads(m: Match) {
  let h = 0;
  let a = 0;
  for (const g of Array.isArray(m.goals) ? m.goals : []) {
    h = Math.max(h, g.h - g.a);
    a = Math.max(a, g.a - g.h);
  }
  return { h, a };
}

export function getRecords(all: Match[]): Map<string, RecordTag[]> {
  const ms = all.filter(counts);
  const tags = new Map<string, RecordTag[]>();
  const add = (m: Match, label: string, why: string) => {
    const list = tags.get(m.id) || [];
    list.push({ label, why });
    tags.set(m.id, list);
  };
  const best = (
    val: (m: Match) => number,
    min: number,
    label: string,
    why: (m: Match, n: number) => string
  ) => {
    let top = min;
    for (const m of ms) top = Math.max(top, val(m));
    if (top > min) {
      for (const m of ms) if (val(m) === top) add(m, label, why(m, top));
    }
  };
  const nm = (m: Match, side: "home" | "away") => m[`${side}_player`] || "?";
  const margin = (m: Match) => Math.abs(m.home_goals - m.away_goals);

  best(margin, 2, "🏆 Biggest win ever", (_m, n) => `Won by ${n}: the biggest winning margin of all time`);
  best(
    (m) => m.home_goals + m.away_goals,
    4,
    "⚽ Most goals ever",
    (_m, n) => `${n} goals: the most in one match of all time`
  );
  const comeback = (m: Match) => {
    const d = m.home_goals - m.away_goals;
    const l = leads(m);
    return d > 0 ? l.a : d < 0 ? l.h : 0;
  };
  best(
    comeback,
    1,
    "🔄 Biggest comeback ever",
    (m, n) =>
      `${nm(m, m.home_goals > m.away_goals ? "home" : "away")} won from ${n} down: the biggest comeback of all time`
  );
  const bottle = (m: Match) => {
    const d = m.home_goals - m.away_goals;
    const l = leads(m);
    return Math.max(d <= 0 ? l.h : 0, d >= 0 ? l.a : 0);
  };
  best(bottle, 1, "🍾 Biggest bottle job ever", (m, n) => {
    const d = m.home_goals - m.away_goals;
    const l = leads(m);
    const who = d <= 0 && l.h === n ? "home" : "away";
    return `${nm(m, who)} blew a ${n}-goal lead (${d === 0 ? "drew" : "lost"}): the biggest of all time`;
  });
  const first = (m: Match) => {
    const g = (m.goals || []).find((x) => !x.pre);
    return g ? 200 - g.m : 0;
  };
  best(first, 0, "⚡ Fastest goal ever", (_m, n) => `Scored in minute ${200 - n}: the fastest goal of all time`);

  const pairs: Record<string, Match[]> = {};
  for (const m of ms) {
    const k = [m.home_player!, m.away_player!].sort().join("\u0000");
    (pairs[k] ??= []).push(m);
  }
  for (const list of Object.values(pairs)) {
    if (list.length < 2) continue;
    const top = Math.max(...list.map(margin));
    if (top < 2) continue;
    for (const m of list) {
      if (margin(m) === top && !(tags.get(m.id) || []).some((t) => t.label.startsWith("🏆"))) {
        add(
          m,
          "🥊 Biggest H2H win",
          `The biggest win ever between ${m.home_player} and ${m.away_player} (${list.length} meetings)`
        );
      }
    }
  }
  return tags;
}

const ROASTS: Record<string, string[]> = {
  quit: [
    "L tekan quit laju lagi dari counter attack W.",
    "Internet lag ke hati yang lag, L?",
    "L dah balik. Makan pun belum habis.",
  ],
  quitdraw: ["Seri pun nak lari. Pelik betul.", "Game tak habis, gaduh je yang habis."],
  pens: [
    "Penalti pun kalah. L, pergi urut kaki.",
    "W menang penalti, terus rasa macam juara dunia.",
    "L sepak penalti macam sepak selipar.",
  ],
  bore: ["0–0. Baik tengok cat kering.", "Takde gol, takde maruah, dua-dua balik tidur."],
  draw: [
    "Seri. Dua-dua takut kalah.",
    "Dua-dua sama hampeh, adil la tu.",
    "Seri lagi? Kahwin je la korang.",
  ],
  huge: [
    "L, ni bola ke tadika?",
    "W main bola, L main masak-masak.",
    "Baik tidur je, L.",
    "Tolong telefon mak L, anak dia kena buli.",
  ],
  big: [
    "Defend L macam pintu kedai mamak, 24 jam buka.",
    "W tak berpeluh pun.",
    "L, controller tu on tak?",
  ],
  crazy: [
    "Dua-dua defend pakai tauhu.",
    "Keeper dua-dua cuti sakit malam ni.",
    "L sumbat banyak gol pun kalah. Kesian.",
  ],
  close: [
    "Nyaris je, L. Nyaris tak masuk table pun.",
    "W menang tipis, sembang tebal.",
    "L mesti salahkan controller.",
  ],
  normal: [
    "L kata dia tak panas lagi.",
    "W okay la, L memang macam tu.",
    "L: 'kejap, rematch.'",
  ],
};

export function winLose(m: Match): { W: string; L: string } | null {
  const r = outcome(m, "home");
  return r === "D"
    ? null
    : r === "W"
      ? { W: m.home_player!, L: m.away_player! }
      : { W: m.away_player!, L: m.home_player! };
}

export function roast(m: Match): string {
  if (!counts(m)) return "";
  const wl = winLose(m);
  const gap = Math.abs(m.home_goals - m.away_goals);
  const total = m.home_goals + m.away_goals;
  const kind = m.ended_early
    ? gap
      ? "quit"
      : "quitdraw"
    : !wl
      ? total
        ? "draw"
        : "bore"
      : !gap
        ? "pens"
        : gap >= 5
          ? "huge"
          : gap >= 3
            ? "big"
            : total >= 7
              ? "crazy"
              : gap === 1
                ? "close"
                : "normal";
  const lines = ROASTS[kind];
  const line = lines[hue(String(m.id)) % lines.length];
  return line.replace(/\b[WL]\b/g, (x) => (wl ? wl[x as "W" | "L"] : x));
}

export const FRAMES = [
  "Air Mata di Padang",
  "Potret Seorang Mangsa",
  "Senja Kala Defend",
  "Jeritan Keeper",
  "Maruah, Cat Minyak",
  "Keluarga Kecewa",
];

function bestEntry(entries: [string, number][], min = 1) {
  const ok = entries.filter(([, v]) => v >= min);
  if (!ok.length) return null;
  const top = Math.max(...ok.map(([, v]) => v));
  return { who: joint(ok.filter(([, v]) => v === top).map(([n]) => n)), value: top };
}

const tail = (res: Outcome[], ok: (r: Outcome) => boolean) => {
  let c = 0;
  for (let i = res.length - 1; i >= 0 && ok(res[i]); i--) c++;
  return c;
};

export function getBanter(matches: Match[]): BanterCard[] {
  const games = matches.filter(counts).slice().reverse();
  if (games.length < 2) return [];
  const FORM_WINDOW = 5;
  const per: Record<
    string,
    { res: Outcome[]; gf: number; ga: number; cs: number; recent: { r: Outcome; gf: number; ga: number }[] }
  > = {};
  const pairs: Record<string, { me: string; opp: string; W: number; D: number; L: number }> = {};
  const quits: Record<string, number> = {};
  const teams: Record<string, { me: string; tm: string; p: number; w: number }> = {};
  let levelQuits = 0;
  let thrash: { m: Match; margin: number } | null = null;
  let goalfest: { m: Match; total: number } | null = null;

  const P = (n: string) => (per[n] ??= { res: [], gf: 0, ga: 0, cs: 0, recent: [] });
  for (const m of games) {
    const sides: [string, string, number, number, string, "home" | "away"][] = [
      [m.home_player!, m.away_player!, m.home_goals, m.away_goals, team(m, "home"), "home"],
      [m.away_player!, m.home_player!, m.away_goals, m.home_goals, team(m, "away"), "away"],
    ];
    for (const [me, opp, gf, ga, tm, side] of sides) {
      const r = outcome(m, side);
      const s = P(me);
      s.res.push(r);
      s.gf += gf;
      s.ga += ga;
      if (ga === 0) s.cs++;
      s.recent.push({ r, gf, ga });
      if (s.recent.length > FORM_WINDOW) s.recent.shift();
      const pr = (pairs[me + "\u0000" + opp] ??= { me, opp, W: 0, D: 0, L: 0 });
      pr[r]++;
      if (tm) {
        const t = (teams[me + "\u0000" + tm] ??= { me, tm, p: 0, w: 0 });
        t.p++;
        if (r === "W") t.w++;
      }
    }
    if (m.ended_early) {
      const loser =
        m.home_goals < m.away_goals
          ? m.home_player
          : m.away_goals < m.home_goals
            ? m.away_player
            : null;
      if (loser) quits[loser] = (quits[loser] || 0) + 1;
      else levelQuits++;
    }
    const margin = Math.abs(m.home_goals - m.away_goals);
    const total = m.home_goals + m.away_goals;
    if (!thrash || margin >= thrash.margin) thrash = { m, margin };
    if (!goalfest || total >= goalfest.total) goalfest = { m, total };
  }

  const names = Object.keys(per);
  const E = (f: (s: (typeof per)[string]) => number): [string, number][] =>
    names.map((n) => [n, f(per[n])]);
  const W = (r: Outcome) => r === "W";
  const L = (r: Outcome) => r === "L";
  const U = (r: Outcome) => r !== "L";
  const cards: BanterCard[] = [];
  const add = (c: BanterCard | null | false | undefined) => {
    if (c) cards.push(c);
  };
  const emo = (e: string, n: number) => " " + e.repeat(Math.min(n, 5));

  const recentNames = names.filter((n) => per[n].recent.length >= 3);
  const recentPpg = (n: string) => {
    const rec = per[n].recent;
    const pts = rec.reduce((acc, g) => acc + (g.r === "W" ? 3 : g.r === "D" ? 1 : 0), 0);
    return Math.round((pts / rec.length) * 100) / 100;
  };

  let x = bestEntry(E((s) => tail(s.res, W)), 2);
  add(
    x && {
      icon: "🔥",
      title: "Tengah Panas Weh",
      who: x.who,
      stat: x.value,
      unit: "menang berturut kini",
      detail: "Kemain padu, sape berani?",
      tone: "hot",
    }
  );
  x = bestEntry(E((s) => tail(s.res, L)), 2);
  add(
    x && {
      icon: "🥶",
      title: "Sejuk Beku",
      who: x.who,
      stat: x.value,
      unit: "kalah berturut kini",
      detail: "Pergi minum teh tarik dulu.",
      tone: "cold",
    }
  );
  x = bestEntry(
    recentNames.map((n) => [n, recentPpg(n)]),
    1.5
  );
  add(
    x && {
      icon: "👑",
      title: "Raja Kampung",
      who: x.who,
      stat: x.value.toFixed(2),
      unit: `PPG (${FORM_WINDOW} game terkini)`,
      detail: "Form paling padu sekarang.",
      tone: "hot",
    }
  );
  if (recentNames.length >= 2) {
    const worstForm = recentNames
      .map((n) => [n, recentPpg(n)] as [string, number])
      .sort((a, b) => a[1] - b[1]);
    const low = worstForm[0][1];
    if (low <= 1) {
      const tied = worstForm.filter(([, v]) => v === low).map(([k]) => k);
      add({
        icon: "💩",
        title: "Lumur Taik",
        who: tied.join(" & ") + emo("💩", 2),
        stat: low.toFixed(2),
        unit: `PPG (${FORM_WINDOW} game terkini)`,
        detail: "Form merudum, bau sampai sini.",
        tone: "cold",
      });
    }
  }
  x = bestEntry(E((s) => tail(s.res, U)), 3);
  add(
    x && {
      icon: "🧿",
      title: "Pakai Tangkal Bomoh",
      who: x.who,
      stat: x.value,
      unit: "game tak kalah kini",
      detail: "Konfem pakai ilmu.",
    }
  );
  x = bestEntry(Object.entries(quits), 1);
  add(
    x && {
      icon: "🏳️",
      title: "Koyak Cabut Lari",
      who: x.who + " 🤡",
      stat: x.value,
      unit: "kali quit",
      detail: "Koyak ke bang? Rilek la." + (levelQuits ? ` (+${levelQuits} quit masa seri)` : ""),
      tone: "cold",
    }
  );

  const nem = Object.values(pairs)
    .filter((p) => p.W >= 2 && p.W > p.L)
    .sort((a, b) => b.W - b.L - (a.W - a.L) || b.W - a.W)[0];
  add(
    nem && {
      icon: "🐔",
      title: "Bapak Ayam & Anak Ikan",
      who: `${nem.me} ⛓️ ${nem.opp}`,
      stat: `${nem.W}-${nem.D}-${nem.L}`,
      unit: "M-S-K",
      detail: `${nem.opp} anak ikan dia.`,
    }
  );

  if (thrash && thrash.margin >= 3) {
    const m = thrash.m;
    const hw = m.home_goals > m.away_goals;
    const [wn, ln, wg, lg] = hw
      ? [m.home_player!, m.away_player!, m.home_goals, m.away_goals]
      : [m.away_player!, m.home_player!, m.away_goals, m.home_goals];
    add({
      icon: "⚰️",
      title: "Kena Belasah Teruk",
      who: ln,
      stat: `${lg}–${wg}`,
      unit: `vs ${wn}`,
      detail: `${dayLabel(m.session_date)} · maruah tercicir.`,
      tone: "cold",
    });
  }
  if (goalfest && goalfest.total >= 6) {
    const m = goalfest.m;
    add({
      icon: "🩸",
      title: "Kenduri Arwah",
      who: `${m.home_player} v ${m.away_player}`,
      stat: `${m.home_goals}–${m.away_goals}`,
      unit: `${goalfest.total} gol`,
      detail: `${dayLabel(m.session_date)} · defend haprak.`,
    });
  }
  const recentRate = (f: (g: { r: Outcome; gf: number; ga: number }) => number): [string, number][] =>
    recentNames.map((n) => {
      const rec = per[n].recent;
      const sum = rec.reduce((acc, g) => acc + f(g), 0);
      return [n, Math.round((sum / rec.length) * 10) / 10];
    });

  x = bestEntry(recentRate((g) => g.gf), 0.1);
  add(
    x && {
      icon: "🎰",
      title: "Mesin Cetak Gol",
      who: x.who,
      stat: x.value.toFixed(1),
      unit: `gol / game (${FORM_WINDOW} terkini)`,
      detail: "Defend korang tauhu.",
      tone: "hot",
    }
  );
  x = bestEntry(recentRate((g) => g.ga), 0.1);
  add(
    x && {
      icon: "🚽",
      title: "Gol Lubang Jamban",
      who: x.who,
      stat: x.value.toFixed(1),
      unit: `bolos / game (${FORM_WINDOW} terkini)`,
      detail: "Tong sampah pun lagi power.",
      tone: "cold",
    }
  );
  x = bestEntry(
    recentNames.map((n) => [n, per[n].recent.filter((g) => g.ga === 0).length]),
    2
  );
  add(
    x && {
      icon: "🧱",
      title: "Tembok Batu",
      who: x.who,
      stat: x.value,
      unit: `clean sheet (${FORM_WINDOW} terkini)`,
      detail: "Takkan lepas punya.",
    }
  );
  x = bestEntry(
    recentNames.map((n) => [n, per[n].recent.filter((g) => g.r === "D").length]),
    2
  );
  add(
    x && {
      icon: "🤝",
      title: "Raja Seri",
      who: x.who,
      stat: x.value,
      unit: `seri (${FORM_WINDOW} terkini)`,
      detail: "Main selamat, penakut.",
    }
  );
  const loyal = Object.values(teams).sort((a, b) => b.p - a.p)[0];
  add(
    loyal &&
      loyal.p >= 4 && {
        icon: "💍",
        title: "Setia Sampai Mampus",
        who: loyal.me,
        stat: `${loyal.p}×`,
        unit: loyal.tm,
        detail: "Tak reti tukar team ke?",
      }
  );
  const killer = Object.values(teams)
    .filter((t) => t.p >= 3)
    .sort((a, b) => b.w / b.p - a.w / a.p || b.p - a.p)[0];
  add(
    killer &&
      killer.w > 0 && {
        icon: "🎯",
        title: "Kaki Pilih Team",
        who: `${killer.me} + ${killer.tm}`,
        stat: `${Math.round((killer.w / killer.p) * 100)}%`,
        unit: `menang, ${killer.p} game`,
        detail: "Team je power, skill takde.",
      }
  );
  return cards;
}
