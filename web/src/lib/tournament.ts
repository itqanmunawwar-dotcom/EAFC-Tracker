import type { Match, Tournament } from "../types";
import { buildTable, counts, outcome, shootout } from "./stats";

/**
 * League (round robin), then playoffs. A league stores only its players, legs
 * and dates; everything else is worked out here from the recorded matches:
 *
 * League phase: the first `legs` matches between each pair of its players,
 * played while it runs, are that pair's fixtures, in any order and whoever is
 * home. So any match the popup records between two of them counts, and the
 * tracker needs no change.
 *
 * Playoffs (4+ players), once every league fixture is played: semi-finals
 * 1st v 4th and 2nd v 3rd, then the final, each over two legs on aggregate.
 * The next matches between those two players are the legs. Level on aggregate
 * after two legs: the next decisive meeting between them (penalties count) wins.
 */

export interface Fixture {
  round: number;               // 1-based (0 = playoffs)
  home: string;                // suggested sides only
  away: string;
  match: Match | null;         // the match that played it (live included)
  label?: string;              // playoffs: "Semi-final 1 · leg 2"
}

export interface Tie {
  id: "sf1" | "sf2" | "final";
  label: string;
  a: string | null;            // higher seed (null = not known yet)
  b: string | null;
  seedA: number;               // league position (1-based)
  seedB: number;
  legs: Match[];               // finished, oldest first: 2 legs, then any deciders
  live: Match | null;
  aggA: number;                // over the two legs, from a's side
  aggB: number;
  winner: string | null;
  decidedAt: number;           // ms, when the winner was known
}

export interface TournamentView {
  t: Tournament;
  players: string[];           // the league's own spelling
  fixtures: Fixture[];         // league phase, round order
  rounds: number;
  matches: Match[];            // finished league matches, newest first (the table)
  allMatches: Match[];         // league + playoff matches, newest first (results, awards)
  live: Match | null;          // the live match, if it counts here (league or playoff)
  liveLeague: Match | null;    // ... only if it is a league fixture
  played: number;
  total: number;
  running: boolean;            // not ended by hand
  leagueDone: boolean;         // every league fixture finished
  playoffs: { sf1: Tie; sf2: Tie; final: Tie } | null;   // 4+ players
  champion: string | null;     // final winner (or league winner with fewer than 4)
  done: boolean;               // nothing left to play
}

const pairKey = (a: string, b: string) => [a.toLowerCase(), b.toLowerCase()].sort().join("\u0000");

/** A small seeded shuffle, so each tournament gets its own (but stable) schedule. */
function seeded<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let s = (seed * 2654435761) >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Circle method: everyone meets once per leg, nobody plays twice in a round. */
export function schedule(players: string[], legs: number, seed = 1): Omit<Fixture, "match">[] {
  const ring: (string | null)[] = seeded(players, seed);
  if (ring.length % 2) ring.push(null);               // odd: one sits out each round
  const n = ring.length;
  const one: Omit<Fixture, "match">[] = [];
  for (let r = 0; r < n - 1; r++) {
    for (let i = 0; i < n / 2; i++) {
      let a = ring[i];
      let b = ring[n - 1 - i];
      if (!a || !b) continue;
      if ((i === 0 && r % 2) || (i > 0 && i % 2)) [a, b] = [b, a];   // share home and away
      one.push({ round: r + 1, home: a, away: b });
    }
    ring.splice(1, 0, ring.pop()!);                   // rotate everyone but the first
  }
  if (legs < 2) return one;
  return [...one, ...one.map((f) => ({ round: f.round + n - 1, home: f.away, away: f.home }))];
}

export function tournamentView(t: Tournament, all: Match[], liveMatch: Match | null): TournamentView {
  const spell = new Map(t.players.map((p) => [p.toLowerCase(), p]));
  const start = new Date(t.started_at).getTime();
  const end = t.ended_at ? new Date(t.ended_at).getTime() : Infinity;
  const at = (m: Match) => new Date(m.played_at).getTime();

  const eligible = (m: Match) => {
    if (!counts(m)) return false;
    const a = m.home_player!.toLowerCase();
    const b = m.away_player!.toLowerCase();
    if (a === b || !spell.has(a) || !spell.has(b)) return false;
    const when = at(m);
    return when >= start && when <= end;
  };
  const named = (m: Match): Match => ({
    ...m,
    home_player: spell.get(m.home_player!.toLowerCase())!,
    away_player: spell.get(m.away_player!.toLowerCase())!,
  });

  // each pair's matches, oldest first
  const byPair = new Map<string, Match[]>();
  for (const m of [...all].reverse()) {
    if (m.live || !eligible(m)) continue;
    const k = pairKey(m.home_player!, m.away_player!);
    (byPair.get(k) ?? byPair.set(k, []).get(k)!).push(named(m));
  }

  const fixtures: Fixture[] = schedule(t.players, t.legs, t.id).map((f) => ({ ...f, match: null }));
  const used = new Map<string, number>();
  for (const f of fixtures) {
    const k = pairKey(f.home, f.away);
    const i = used.get(k) || 0;
    const m = byPair.get(k)?.[i];
    if (m) {
      f.match = m;
      used.set(k, i + 1);
    }
  }

  const running = !t.ended_at;
  const liveOk = running && liveMatch && eligible({ ...liveMatch, played_at: new Date().toISOString() });
  let liveLeague: Match | null = null;
  if (liveOk) {
    const k = pairKey(liveMatch!.home_player!, liveMatch!.away_player!);
    const f = fixtures.find((x) => !x.match && pairKey(x.home, x.away) === k);
    if (f) {
      liveLeague = named(liveMatch!);
      f.match = liveLeague;
    }
  }

  const matches = fixtures
    .map((f) => f.match)
    .filter((m): m is Match => Boolean(m && !m.live))
    .sort((a, b) => b.played_at.localeCompare(a.played_at));
  const leagueDone = fixtures.length > 0 && matches.length === fixtures.length;

  // ---- playoffs ----
  let playoffs: TournamentView["playoffs"] = null;
  let liveTie: Match | null = null;
  if (t.players.length >= 4) {
    const seeds = leagueDone ? buildTable(matches, "pts", 0, t.players).map((s) => s.name) : [];
    const leagueEnd = matches.reduce((n, m) => Math.max(n, at(m)), start);
    const leagueIds = new Set(matches.map((m) => m.id));

    const tie = (
      id: Tie["id"],
      label: string,
      a: string | null,
      b: string | null,
      seedA: number,
      seedB: number,
      since: number
    ): Tie => {
      const out: Tie = { id, label, a, b, seedA, seedB, legs: [], live: null, aggA: 0, aggB: 0, winner: null, decidedAt: 0 };
      if (!a || !b) return out;
      const ms = (byPair.get(pairKey(a, b)) || []).filter((m) => at(m) > since && !leagueIds.has(m.id));
      const mine = (m: Match, side: "a" | "b") => {
        const aHome = m.home_player === a;
        return side === "a" ? (aHome ? m.home_goals : m.away_goals) : aHome ? m.away_goals : m.home_goals;
      };
      for (const m of ms) {
        out.legs.push(m);
        const n = out.legs.length;
        if (n <= 2) {
          out.aggA += mine(m, "a");
          out.aggB += mine(m, "b");
        }
        if (n === 2 && out.aggA !== out.aggB) out.winner = out.aggA > out.aggB ? a : b;
        else if (n === 2 && shootout(m)) {                    // level on aggregate, settled on pens
          out.winner = outcome(m, m.home_player === a ? "home" : "away") === "W" ? a : b;
        }
        if (n > 2) {
          const r = outcome(m, m.home_player === a ? "home" : "away");    // penalties count here
          if (r !== "D") out.winner = r === "W" ? a : b;
        }
        if (out.winner) {
          out.decidedAt = at(m);
          break;
        }
      }
      if (!out.winner && liveOk && pairKey(liveMatch!.home_player!, liveMatch!.away_player!) === pairKey(a, b)) {
        out.live = named(liveMatch!);
      }
      return out;
    };

    const sf1 = tie("sf1", "Semi-final 1", seeds[0] ?? null, seeds[3] ?? null, 1, 4, leagueEnd);
    const sf2 = tie("sf2", "Semi-final 2", seeds[1] ?? null, seeds[2] ?? null, 2, 3, leagueEnd);
    let final: Tie;
    if (sf1.winner && sf2.winner) {
      const s1 = sf1.winner === sf1.a ? sf1.seedA : sf1.seedB;
      const s2 = sf2.winner === sf2.a ? sf2.seedA : sf2.seedB;
      const [fa, fb, sa, sb] =
        s1 <= s2 ? [sf1.winner, sf2.winner, s1, s2] : [sf2.winner, sf1.winner, s2, s1];
      final = tie("final", "Final", fa, fb, sa, sb, Math.max(sf1.decidedAt, sf2.decidedAt));
    } else {
      final = tie("final", "Final", null, null, 0, 0, 0);
    }
    playoffs = { sf1, sf2, final };
    liveTie = sf1.live || sf2.live || final.live;
  }

  const ties = playoffs ? [playoffs.sf1, playoffs.sf2, playoffs.final] : [];
  const allMatches = [...matches, ...ties.flatMap((x) => x.legs)].sort((a, b) =>
    b.played_at.localeCompare(a.played_at)
  );
  const champion = playoffs
    ? playoffs.final.winner
    : leagueDone
      ? buildTable(matches, "pts", 0, t.players)[0]?.name || null
      : null;

  return {
    t,
    players: t.players,
    fixtures,
    rounds: fixtures.reduce((n, f) => Math.max(n, f.round), 0),
    matches,
    allMatches,
    live: liveLeague || liveTie,
    liveLeague,
    played: matches.length + ties.reduce((n, x) => n + Math.min(2, x.legs.length), 0),
    total: fixtures.length + ties.length * 2,
    running,
    leagueDone,
    playoffs,
    champion,
    done: leagueDone && (!playoffs || Boolean(playoffs.final.winner)),
  };
}

/** What to play next: a league fixture (preferring two players who sat out the
 *  last match), then the playoff legs. */
export function nextFixture(v: TournamentView): Fixture | null {
  if (!v.running) return null;
  const open = v.fixtures.filter((f) => !f.match);
  if (open.length) {
    const last = v.matches[0];
    const busy = new Set(
      [last?.home_player, last?.away_player, v.live?.home_player, v.live?.away_player].filter(Boolean)
    );
    return open.find((f) => !busy.has(f.home) && !busy.has(f.away)) || open[0];
  }
  if (!v.playoffs) return null;
  for (const x of [v.playoffs.sf1, v.playoffs.sf2, v.playoffs.final]) {
    if (x.winner || x.live || !x.a || !x.b) continue;
    const n = x.legs.length + 1;
    // leg 2 swaps home and away
    const [home, away] = n === 2 ? [x.b, x.a] : [x.a, x.b];
    return { round: 0, home, away, match: null, label: `${x.label} · ${n <= 2 ? `leg ${n}` : "decider"}` };
  }
  return null;
}

// --------------------------------------------------------------- gauntlet ---

export interface Gauntlet {
  name: string;
  beaten: Map<string, string>;    // this run: opponent -> session date of the win
  others: string[];               // everyone else who has played, alphabetical
  best: number;                   // most stones ever held at once
  lostOn: string | null;          // date of the loss that last emptied the gauntlet
}

/** Thanos collector: different people beaten in a row. A loss empties the
 *  gauntlet and the collecting starts again; a draw keeps it. */
export function gauntlets(all: Match[]): Gauntlet[] {
  const everyone = new Set<string>();
  const run = new Map<string, Map<string, string>>();
  const best = new Map<string, number>();
  const lostOn = new Map<string, string>();
  const mine = (p: string) => run.get(p) ?? run.set(p, new Map()).get(p)!;
  for (const m of [...all].reverse()) {             // oldest first
    if (!counts(m) || m.live) continue;
    const h = m.home_player!;
    const a = m.away_player!;
    if (h === a) continue;
    everyone.add(h);
    everyone.add(a);
    const res = outcome(m, "home");
    if (res === "D") continue;
    const [w, l] = res === "W" ? [h, a] : [a, h];
    const got = mine(w);
    got.set(l, m.session_date);
    best.set(w, Math.max(best.get(w) || 0, got.size));
    if (mine(l).size) lostOn.set(l, m.session_date);
    mine(l).clear();
  }
  const names = [...everyone].sort((a, b) => a.localeCompare(b));
  return names
    .map((name) => ({
      name,
      beaten: run.get(name) ?? new Map<string, string>(),
      others: names.filter((n) => n !== name),
      best: best.get(name) || 0,
      lostOn: lostOn.get(name) || null,
    }))
    .sort(
      (x, y) =>
        y.beaten.size - x.beaten.size || y.best - x.best || x.name.localeCompare(y.name)
    );
}
