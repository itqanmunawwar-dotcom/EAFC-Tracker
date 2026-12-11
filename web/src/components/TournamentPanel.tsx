import { useMemo, useState } from "react";
import type { BadutInfo, Match, Tournament } from "../types";
import { buildTable, isoLocal, outcome, shortDay } from "../lib/stats";
import { nextFixture, tournamentView, type Fixture, type Tie, type TournamentView } from "../lib/tournament";
import { Avatar } from "./Avatar";
import { StandingsTable } from "./StandingsTable";

interface TournamentPanelProps {
  tournaments: Tournament[];
  selected: Tournament | null;         // the running league (StandingsTab filters by it too)
  part?: "main" | "past";              // the league on show, or the Past leagues list (below Results)
  all: Match[];
  liveMatch: Match | null;
  favourites: Record<string, { team: string; p: number }>;
  badut: BadutInfo;
  roster: string[];                    // names to pick from when starting one
  editing: boolean;
  unlock: (pin?: string) => Promise<boolean>;   // no pin: try the remembered one
  onStart: (name: string, players: string[], legs: 1 | 2) => Promise<void>;
  onEnd: (id: number) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}

const fixtureCount = (n: number, legs: number) => ((n * (n - 1)) / 2) * legs;

export function TournamentPanel({
  tournaments,
  selected,
  all,
  liveMatch,
  favourites,
  badut,
  roster,
  editing,
  unlock,
  onStart,
  onEnd,
  onDelete,
  part = "main",
}: TournamentPanelProps) {
  const running = tournaments.find((t) => !t.ended_at) || null;
  // past ones, newest first, minus the one on show above
  const past = tournaments.filter((t) => t.ended_at);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<Set<number>>(() => new Set());

  const startButton = !running && (
    <button
      type="button"
      className="btn sm"
      onClick={() => {
        setCreating(true);
        if (!editing) unlock();
      }}
    >
      🏆 Start a new league
    </button>
  );

  const detail = (t: Tournament) => (
    <TournamentDetail
      t={t}
      all={all}
      liveMatch={liveMatch}
      favourites={favourites}
      badut={badut}
      editing={editing}
      unlock={unlock}
      onEnd={onEnd}
      onDelete={onDelete}
    />
  );


  if (part === "past") {
    return past.length > 0 ? (
      <>
        <h2 className="rr-h">📜 Past leagues</h2>
        <div className="rr-history">
          {past.map((t) => {
            const isOpen = open.has(t.id);
            return (
              <div key={t.id} className={`card rr-past${isOpen ? " open" : ""}`}>
                <button
                  type="button"
                  className="rr-past-head"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setOpen((prev) => {
                      const next = new Set(prev);
                      if (isOpen) next.delete(t.id);
                      else next.add(t.id);
                      return next;
                    })
                  }
                >
                  <PastSummary t={t} all={all} badut={badut} />
                  <i className="chev">{isOpen ? "▾" : "▸"}</i>
                </button>
                {isOpen && (
                  <div className="rr-past-body">
                    {detail(t)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </>
    ) : null;
  }

  return (
    <>
      {creating && !running ? (
        <StartForm
          roster={roster}
          defaultName={nextSeasonName(tournaments)}
          editing={editing}
          unlock={unlock}
          onCancel={() => setCreating(false)}
          onStart={async (name, players, legs) => {
            await onStart(name, players, legs);
            setCreating(false);
          }}
        />
      ) : selected ? (
        detail(selected)
      ) : past.length ? (
        <div className="rr-admin rr-idle">
          <span className="sub">No league running.</span>
          {startButton}
        </div>
      ) : (
        <div className="card rr-empty">
          <p>
            <b>No league yet.</b> Pick the players and the page arranges the fixtures:
            everyone plays everyone. Any match the tracker records between two of them counts
            toward their fixture, in any order.
          </p>
          {startButton}
        </div>
      )}

    </>
  );
}

const dayOf = (iso: string) => shortDay(isoLocal(new Date(iso)));
/** The champion, or (ended early) whoever topped the league when it ended. */
const champion = (v: TournamentView) =>
  v.champion ||
  (!v.running && v.played ? buildTable(v.matches, "pts", 0, v.players)[0]?.name || null : null);

/** One line in the history: name, dates, winner, how far it got. */
function PastSummary({ t, all, badut }: { t: Tournament; all: Match[]; badut: BadutInfo }) {
  const v = useMemo(() => tournamentView(t, all, null), [t, all]);
  const champ = champion(v);
  const from = dayOf(t.started_at);
  const to = t.ended_at ? dayOf(t.ended_at) : "";
  return (
    <span className="rr-sum">
      {champ ? (
        <Avatar name={champ} size="sm" isBadut={badut.names.includes(champ)} />
      ) : (
        <span className="rr-sum-icon">🏆</span>
      )}
      <span className="rr-sum-text">
        <b>{t.name}</b>
        <small>
          {from === to ? from : `${from} – ${to}`} · {v.players.length} players ·{" "}
          {t.legs === 2 ? "home & away" : "single leg"} · {v.played}/{v.total} played
          {!v.done && " (ended early)"}
        </small>
      </span>
      {champ && (
        <span className="rr-sum-champ">
          🏆 <b>{champ}</b>
        </span>
      )}
    </span>
  );
}

function TournamentDetail({
  t,
  all,
  liveMatch,
  favourites,
  badut,
  editing,
  unlock,
  onEnd,
  onDelete,
}: {
  t: Tournament;
  all: Match[];
  liveMatch: Match | null;
  favourites: Record<string, { team: string; p: number }>;
  badut: BadutInfo;
  editing: boolean;
  unlock: (pin?: string) => Promise<boolean>;
  onEnd: (id: number) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}) {
  const [askPin, setAskPin] = useState(false);
  const [confirm, setConfirm] = useState<"end" | "delete" | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone?: string }>({ text: "" });
  const v = useMemo(() => tournamentView(t, all, liveMatch), [t, all, liveMatch]);

  async function act(fn: () => Promise<void>, busy: string) {
    setMsg({ text: busy });
    try {
      await fn();
      setMsg({ text: "" });
      setConfirm(null);
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "That didn't work.", tone: "bad" });
    }
  }

  const nxt = nextFixture(v);
  const winner = champion(v);
  const pct = v.total ? Math.round((v.played / v.total) * 100) : 0;
  const rounds = Array.from({ length: v.rounds }, (_, i) => i + 1);

  return (
    <>
      <div className="card rr-head">
        <div className="rr-title">
          <div>
            <b>{t.name}</b>
            <small>
              {v.running ? (v.done ? "All played" : "Running") : v.done ? "Finished" : "Ended early"} ·{" "}
              {v.running
                ? `started ${dayOf(t.started_at)}`
                : `${dayOf(t.started_at)} – ${dayOf(t.ended_at!)}`}{" "}
              · {v.players.length} players · {t.legs === 2 ? "home & away" : "single leg"}
            </small>
          </div>
        </div>
        <div className="rr-progress" title={`${v.played} of ${v.total} fixtures played`}>
          <i style={{ width: `${pct}%` }} />
        </div>
        <div className="rr-count">
          <span>
            {v.played}/{v.total} played
          </span>
          {v.live ? (
            <span className="rr-next">
              <span className="livepill">LIVE</span> {v.live.home_player} {v.live.home_goals}–
              {v.live.away_goals} {v.live.away_player}
            </span>
          ) : nxt ? (
            <span className="rr-next">
              Next up{nxt.label ? ` (${nxt.label})` : ""}: <b>{nxt.home}</b> v <b>{nxt.away}</b>
            </span>
          ) : null}
        </div>
      </div>

      {winner && (
        <div className="rr-champ">
          <Avatar name={winner} size="lg" isBadut={badut.names.includes(winner)} />
          <div>
            <small>
              {v.champion
                ? v.playoffs
                  ? "Champion · won the final"
                  : "Champion"
                : "Champion (top when it ended)"}
            </small>
            <b>🏆 {winner}</b>
          </div>
        </div>
      )}

      <StandingsTable
        matches={v.matches}
        liveMatch={v.liveLeague}
        favourites={favourites}
        badut={badut}
        roster={v.players}
      />

      {v.playoffs && (
        <>
          <h2 className="rr-h">Playoffs · top 4 · two legs on aggregate</h2>
          <Bracket v={v} badut={badut} />
        </>
      )}

      <h2 className="rr-h">Fixtures</h2>
      <div className="card rr-fixtures">
        {rounds.map((r) => {
          const fs = v.fixtures.filter((f) => f.round === r);
          const done = fs.every((f) => f.match && !f.match.live);
          return (
            <div key={r} className={`rr-round${done ? " done" : ""}`}>
              <div className="rr-rnum">
                Round {r}
                {t.legs === 2 && r === v.rounds / 2 + 1 && <em> · 2nd leg</em>}
              </div>
              {fs.map((f, i) => (
                <FixtureRow key={i} f={f} next={f === nxt} />
              ))}
            </div>
          );
        })}
      </div>
      {v.running && (
        <p className="lfoot">
          Fixtures are a suggested order. Any match between two of these players counts toward
          their next unplayed fixture, whoever is home. Rematches after that are friendlies and
          don&apos;t count here (they still count in the normal table).
        </p>
      )}

      <div className="rr-admin">
        {editing && v.running && confirm !== "end" && (
          <button type="button" className="btn ghost sm" onClick={() => setConfirm("end")}>
            🏁 End league
          </button>
        )}
        {editing && confirm !== "delete" && (
          <button type="button" className="btn red sm" onClick={() => setConfirm("delete")}>
            🗑️ Delete league
          </button>
        )}
        {!editing && !askPin && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={async () => {
              if (!(await unlock())) setAskPin(true);
            }}
          >
            ✏️ Manage
          </button>
        )}
        {!editing && askPin && <PinField unlock={unlock} onCancel={() => setAskPin(false)} />}
        {confirm === "end" && (
          <span className="rr-ask">
            End it now? It moves to Past leagues
            {v.done ? "" : "; fixtures not played yet won't count"}.{" "}
            <button
              type="button"
              className="btn sm"
              onClick={() => act(() => onEnd(t.id), "Ending…")}
            >
              End it
            </button>{" "}
            <button type="button" className="btn ghost sm" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </span>
        )}
        {confirm === "delete" && (
          <span className="rr-ask">
            Delete {t.name}? Its matches stay in the normal table.{" "}
            <button
              type="button"
              className="btn sm danger"
              onClick={() => act(() => onDelete(t.id), "Deleting…")}
            >
              Delete
            </button>{" "}
            <button type="button" className="btn ghost sm" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </span>
        )}
        <div className={`msg ${msg.tone || ""}`}>{msg.text}</div>
      </div>
    </>
  );
}

/** Semi-finals left and right, the final in the middle. */
function Bracket({ v, badut }: { v: TournamentView; badut: BadutInfo }) {
  const { sf1, sf2, final } = v.playoffs!;
  return (
    <div className="card bk">
      <BracketSide x={sf1} side="left" badut={badut} />
      <div className="bk-final">
        <div className="bk-trophy" aria-hidden="true">
          {final.winner ? "🏆" : "⚽"}
        </div>
        <div className="bk-flabel">Final</div>
        <Slot name={final.a} seed={final.seedA} x={final} badut={badut} goals={final.aggA} />
        <Slot name={final.b} seed={final.seedB} x={final} badut={badut} goals={final.aggB} />
        <Legs x={final} />
        {final.winner && <div className="bk-champ">👑 {final.winner}</div>}
      </div>
      <BracketSide x={sf2} side="right" badut={badut} />
    </div>
  );
}

function BracketSide({ x, side, badut }: { x: Tie; side: "left" | "right"; badut: BadutInfo }) {
  return (
    <div className={`bk-side ${side}`}>
      <div className="bk-pair">
        <Slot name={x.a} seed={x.seedA} x={x} badut={badut} goals={x.aggA} />
        <Slot name={x.b} seed={x.seedB} x={x} badut={badut} goals={x.aggB} />
      </div>
      <div className="bk-join" aria-hidden="true" />
      <div className={`bk-agg${x.live ? " live" : ""}`}>
        <small>{x.label.replace("Semi-final", "SF")}</small>
        {x.legs.length || x.live ? (
          <b>
            {x.aggA}–{x.aggB}
          </b>
        ) : (
          <b className="tbd">v</b>
        )}
        <Legs x={x} />
      </div>
    </div>
  );
}

const PLACE = ["", "1st", "2nd", "3rd", "4th"];

function Slot({
  name,
  seed,
  x,
  badut,
  goals,
}: {
  name: string | null;
  seed: number;
  x: Tie;
  badut: BadutInfo;
  goals: number;
}) {
  if (!name) {
    return (
      <div className="bk-slot tbd">
        <span className="bk-seed">{seed ? seed : "?"}</span>
        <span className="bk-name">{seed ? `${PLACE[seed]} in league` : "Winner"}</span>
      </div>
    );
  }
  const won = x.winner === name;
  const lost = Boolean(x.winner) && !won;
  return (
    <div className={`bk-slot${won ? " won" : ""}${lost ? " lost" : ""}`}>
      <span className="bk-seed" title={`${PLACE[seed]} in the league`}>
        {seed}
      </span>
      <Avatar name={name} size="sm" isBadut={badut.names.includes(name)} />
      <span className="bk-name">{name}</span>
      {(x.legs.length > 0 || x.live) && <b className="bk-goals">{goals}</b>}
    </div>
  );
}

/** "2–1 · 1–1 · dec 0–1 (p)" from the higher seed's side, plus a live leg. */
function Legs({ x }: { x: Tie }) {
  if (!x.a || (!x.legs.length && !x.live)) return null;
  const score = (m: Match) => {
    const aHome = m.home_player === x.a;
    const [g1, g2] = aHome ? [m.home_goals, m.away_goals] : [m.away_goals, m.home_goals];
    const p =
      m.went_to_pens && m.home_pens != null && m.away_pens != null
        ? ` (${aHome ? m.home_pens : m.away_pens}–${aHome ? m.away_pens : m.home_pens}p)`
        : "";
    return `${g1}–${g2}${p}`;
  };
  return (
    <div className="bk-legs">
      {x.legs.map((m, i) => (
        <span key={m.id}>{i < 2 ? `L${i + 1} ${score(m)}` : `dec ${score(m)}`}</span>
      ))}
      {x.live && (
        <span className="bk-live">
          <span className="livepill">LIVE</span> {score(x.live)}
        </span>
      )}
    </div>
  );
}

function FixtureRow({ f, next }: { f: Fixture; next: boolean }) {
  const m = f.match;
  if (!m) {
    return (
      <div className={`rr-fix pending${next ? " next" : ""}`}>
        <span className="h">{f.home}</span>
        <span className="sc">{next ? "next" : "v"}</span>
        <span className="a">{f.away}</span>
      </div>
    );
  }
  // show it from the fixture's sides even if they swapped home and away
  const flip = m.home_player !== f.home;
  const [hp, ap] = flip ? [m.away_player!, m.home_player!] : [m.home_player!, m.away_player!];
  const [hg, ag] = flip ? [m.away_goals, m.home_goals] : [m.home_goals, m.away_goals];
  const hr = outcome(m, flip ? "away" : "home");
  const pens =
    m.went_to_pens && m.home_pens != null && m.away_pens != null
      ? ` (${flip ? m.away_pens : m.home_pens}–${flip ? m.home_pens : m.away_pens} p)`
      : "";
  return (
    <div className={`rr-fix${m.live ? " live" : ""}`}>
      <span className={`h ${hr === "W" ? "won" : hr === "L" ? "lost" : ""}`}>{hp}</span>
      <span className="sc">
        {m.live && <span className="livepill">LIVE</span>}
        {hg}–{ag}
        {pens && <small>{pens}</small>}
      </span>
      <span className={`a ${hr === "L" ? "won" : hr === "W" ? "lost" : ""}`}>{ap}</span>
    </div>
  );
}

/** The group PIN, inline (the page's own PIN box sits at the bottom of the tab). */
function PinField({
  unlock,
  onCancel,
}: {
  unlock: (pin?: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [pin, setPin] = useState("");
  const [msg, setMsg] = useState("");
  return (
    <span className="rr-ask">
      <input
        type="password"
        inputMode="numeric"
        placeholder="Group PIN"
        aria-label="Group PIN"
        value={pin}
        autoFocus
        onChange={(e) => setPin(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.currentTarget.nextElementSibling as HTMLButtonElement | null)?.click();
          }
        }}
      />
      <button
        type="button"
        className="btn sm"
        onClick={async () => {
          if (!pin.trim()) return;
          setMsg("Checking…");
          try {
            await unlock(pin.trim());
            setMsg("");
          } catch (err) {
            setMsg(err instanceof Error ? err.message : "Wrong PIN.");
          }
        }}
      >
        Unlock
      </button>
      <button type="button" className="btn ghost sm" onClick={onCancel}>
        Cancel
      </button>
      {msg && <span className="msg bad">{msg}</span>}
    </span>
  );
}

/** "Season N": one more than the highest season number so far (or the count). */
function nextSeasonName(ts: Tournament[]): string {
  const nums = ts.map((t) => Number(/^season\s+(\d+)$/i.exec(t.name.trim())?.[1] || 0));
  return `Season ${Math.max(ts.length, ...nums) + 1}`;
}

function StartForm({
  roster,
  defaultName,
  editing,
  unlock,
  onCancel,
  onStart,
}: {
  roster: string[];
  defaultName: string;
  editing: boolean;
  unlock: (pin?: string) => Promise<boolean>;
  onCancel: () => void;
  onStart: (name: string, players: string[], legs: 1 | 2) => Promise<void>;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [legs, setLegs] = useState<1 | 2>(1);
  const [name, setName] = useState(defaultName);
  const [msg, setMsg] = useState<{ text: string; tone?: string }>({ text: "" });
  const [pin, setPin] = useState("");
  const n = picked.size;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (n < 3) {
      setMsg({ text: "Pick at least 3 players.", tone: "bad" });
      return;
    }
    setMsg({ text: "Starting…" });
    try {
      if (!editing) await unlock(pin.trim());
      await onStart(name.trim() || defaultName, [...picked], legs);
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Couldn't start it.", tone: "bad" });
    }
  }

  return (
    <form className="card rr-start" onSubmit={submit} autoComplete="off">
      <b>New league</b>
      <label className="rr-name">
        <span>Name</span>
        <input
          type="text"
          value={name}
          maxLength={40}
          placeholder={defaultName}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="rr-label">Who&apos;s in?</div>
      <div className="rr-chips">
        {roster.map((p) => {
          const on = picked.has(p);
          return (
            <button
              key={p}
              type="button"
              className={`rr-chip${on ? " on" : ""}`}
              aria-pressed={on}
              onClick={() =>
                setPicked((prev) => {
                  const next = new Set(prev);
                  if (on) next.delete(p);
                  else next.add(p);
                  return next;
                })
              }
            >
              <Avatar name={p} size="sm" />
              {p}
            </button>
          );
        })}
      </div>
      <div className="rr-label">Format</div>
      <div className="res-tools" role="group" aria-label="Legs">
        <button
          type="button"
          className={`btn sm${legs === 1 ? "" : " ghost"}`}
          aria-pressed={legs === 1}
          onClick={() => setLegs(1)}
        >
          Play each other once
        </button>
        <button
          type="button"
          className={`btn sm${legs === 2 ? "" : " ghost"}`}
          aria-pressed={legs === 2}
          onClick={() => setLegs(2)}
        >
          Twice (home &amp; away)
        </button>
      </div>
      <p className="sub">
        {n >= 3
          ? `${n} players · ${fixtureCount(n, legs)} matches. Counting starts now.`
          : "Pick at least 3 players."}
      </p>
      <div className="rr-admin">
        {!editing && (
          <input
            type="password"
            inputMode="numeric"
            placeholder="Group PIN"
            aria-label="Group PIN"
            value={pin}
            required
            onChange={(e) => setPin(e.target.value)}
          />
        )}
        <button className="btn sm" disabled={n < 3}>
          Start
        </button>
        <button type="button" className="btn ghost sm" onClick={onCancel}>
          Cancel
        </button>
        <div className={`msg ${msg.tone || ""}`}>{msg.text}</div>
      </div>
    </form>
  );
}
