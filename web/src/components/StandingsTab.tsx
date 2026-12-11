import { useMemo, useState } from "react";
import type { BadutInfo, DateRange, Match, Tournament } from "../types";
import {
  buildTable,
  counts,
  dayLabel,
  getRecords,
  inRange,
  joint,
  outcome,
  roast,
  shootout,
  team,
  timeLabel,
  type StandingsMode,
} from "../lib/stats";
import { GamesPicker } from "./GamesPicker";
import { GoalTimeline } from "./GoalTimeline";
import { RecapButton } from "./RecapButton";
import { StandingsTable } from "./StandingsTable";
import { TournamentPanel } from "./TournamentPanel";
import { tournamentView } from "../lib/tournament";
import { Avatar } from "./Avatar";

interface StandingsTabProps {
  all: Match[];
  periodMatches: Match[];
  range: DateRange;
  liveMatch: Match | null;
  favourites: Record<string, { team: string; p: number }>;
  badut: BadutInfo;
  title: string;
  editing: boolean;
  onRequestEdit: () => void;
  onStopEdit: () => void;
  onEditScore: (
    matchId: string,
    hg: number,
    ag: number,
    hp: number | null,
    ap: number | null
  ) => Promise<void>;
  onDeleteMatch: (matchId: string) => Promise<void>;
  tournaments: Tournament[];
  roster: string[];
  onStartTournament: (name: string, players: string[], legs: 1 | 2) => Promise<void>;
  onEndTournament: (id: number) => Promise<void>;
  onDeleteTournament: (id: number) => Promise<void>;
  unlock: (pin?: string) => Promise<boolean>;
}

type TableMode = StandingsMode | "rr";
const MODE_KEY = "fifa-table-mode";

export function StandingsTab({
  all,
  periodMatches,
  range,
  liveMatch,
  favourites,
  badut,
  title,
  editing,
  onRequestEdit,
  onStopEdit,
  onEditScore,
  onDeleteMatch,
  tournaments,
  roster,
  onStartTournament,
  onEndTournament,
  onDeleteTournament,
  unlock,
}: StandingsTabProps) {
  const [resPlayer, setResPlayer] = useState("");
  const [tableMode, setTableModeState] = useState<TableMode>(() => {
    const saved = localStorage.getItem(MODE_KEY);
    return saved === "ppg" || saved === "rr" ? saved : "pts";
  });
  const setTableMode = (m: TableMode) => {
    setTableModeState(m);
    localStorage.setItem(MODE_KEY, m);
  };
  const [lastN, setLastN] = useState(0);             // Cumulative: each player's last N games (0 = all)
  const [shown, setShown] = useState(5);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [fixMsg, setFixMsg] = useState<{ text: string; tone?: string }>({ text: "" });
  const [delMsg, setDelMsg] = useState<{ text: string; tone?: string }>({ text: "" });

  const lmHere = liveMatch && inRange(liveMatch, range) ? liveMatch : null;
  const rr = tableMode === "rr";

  // League mode shows the running league only; ended ones live under Past leagues
  const rrT = tournaments.find((t) => !t.ended_at) || null;
  const rrIdle = rr && !rrT;           // no league running: only Past leagues below
  const rrView = useMemo(
    () => (rr && rrT ? tournamentView(rrT, all, liveMatch) : null),
    [rr, rrT, all, liveMatch]
  );
  // Round Robin mode: head to head and results show the chosen tournament's matches only
  const base = rrView ? rrView.allMatches : periodMatches;
  const lmBase = rrView ? rrView.live : lmHere;
  const st = useMemo(() => buildTable(base), [base]);
  const counted = useMemo(() => base.filter(counts), [base]);
  const rec = useMemo(() => getRecords(all), [all]);

  const h2h = useMemo(() => {
    const h: Record<string, Record<string, { w: number; d: number; l: number }>> = {};
    for (const m of counted) {
      const pairs: [string, string, "home" | "away"][] = [
        [m.home_player!, m.away_player!, "home"],
        [m.away_player!, m.home_player!, "away"],
      ];
      for (const [a, b, side] of pairs) {
        const c = ((h[a] ??= {})[b] ??= { w: 0, d: 0, l: 0 });
        const r = outcome(m, side);
        if (r === "W") c.w++;
        else if (r === "D") c.d++;
        else c.l++;
      }
    }
    return h;
  }, [counted]);

  const emptyPeriod = !base.length && !lmBase;
  // "Share recap" posts the latest session (the page no longer filters by period)
  const lastDay0 = all[0]?.session_date;
  const lastSession = lastDay0
    ? {
        matches: all.filter((m) => m.session_date === lastDay0),
        range: { from: lastDay0, to: lastDay0, label: dayLabel(lastDay0) },
      }
    : null;
  const rrRunning = tournaments.some((t) => !t.ended_at);

  const MODES: [TableMode, string, string][] = [
    ["pts", "Total", "Cumulative points"],
    ["ppg", "Per game", "Points per game"],
    ["rr", "🏆 League", "League: everyone plays everyone"],
  ];
  const modeButtons = (
    <div className="modeseg" role="group" aria-label="Standings ranking mode">
      {MODES.map(([m, label, title]) => (
        <button
          key={m}
          type="button"
          className={tableMode === m ? "on" : ""}
          aria-pressed={tableMode === m}
          title={title}
          onClick={() => setTableMode(m)}
        >
          {label}
          {m === "rr" && rrRunning && !rr && <span className="rr-dot" aria-label="running" />}
        </button>
      ))}
    </div>
  );
  // "Last N games" sits quietly beside the heading, only for the Total table
  const tableTitle = (
    <div className="tbl-title">
      <h2>
        {rr ? "League" : "Table"}{" "}
        {!rr && lmHere && <span className="livepill">LIVE</span>}
      </h2>
      {tableMode === "pts" && (
        <span className="tbl-sub">
          <GamesPicker value={lastN} onChange={setLastN} />
        </span>
      )}
    </div>
  );

  const rrPanel = (
    <TournamentPanel
      tournaments={tournaments}
      selected={rrT}
      all={all}
      liveMatch={liveMatch}
      favourites={favourites}
      badut={badut}
      roster={roster}
      editing={editing}
      unlock={unlock}
      onStart={onStartTournament}
      onEnd={onEndTournament}
      onDelete={onDeleteTournament}
    />
  );
  const rrPast = (
    <TournamentPanel
      part="past"
      tournaments={tournaments}
      selected={rrT}
      all={all}
      liveMatch={liveMatch}
      favourites={favourites}
      badut={badut}
      roster={roster}
      editing={editing}
      unlock={unlock}
      onStart={onStartTournament}
      onEnd={onEndTournament}
      onDelete={onDeleteTournament}
    />
  );

  if (emptyPeriod) {
    return (
      <>
        <div className="sec-head">
          {tableTitle}
          {modeButtons}
        </div>
        {rr ? (
          <>
            {rrPanel}
            {rrPast}
          </>
        ) : (
          <div className="empty">
            {all.length ? "No matches in this period." : "No matches yet."}
          </div>
        )}
      </>
    );
  }

  const playersInPeriod = [
    ...new Set(base.flatMap((m) => [m.home_player, m.away_player]).filter(Boolean)),
  ].sort() as string[];
  if (resPlayer && !playersInPeriod.includes(resPlayer)) playersInPeriod.push(resPlayer);

  const mine = (m: Match) =>
    !resPlayer || m.home_player === resPlayer || m.away_player === resPlayer;
  const rs = base.filter(mine);
  const lmRes = lmBase && mine(lmBase) ? lmBase : null;
  const visible = (lmRes ? [lmRes, ...rs] : rs).slice(0, shown + (lmRes ? 1 : 0));

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleFixSubmit(e: React.FormEvent<HTMLFormElement>, matchId: string) {
    e.preventDefault();
    const form = e.currentTarget;
    const val = (name: string) => {
      const el = form.elements.namedItem(name) as HTMLInputElement;
      return el.value.trim() === "" ? null : Number(el.value);
    };
    const hg = val("hg");
    const ag = val("ag");
    const hp = val("hp");
    const ap = val("ap");
    if (hg === null || ag === null) return;
    if ((hp === null) !== (ap === null)) {
      setFixMsg({ text: "Give both penalty scores, or leave both empty.", tone: "bad" });
      return;
    }
    setFixMsg({ text: "Saving…" });
    try {
      await onEditScore(matchId, hg, ag, hp, ap);
      setFixingId(null);
      setFixMsg({ text: "" });
    } catch (err) {
      setFixMsg({
        text: err instanceof Error ? err.message : "Couldn't save score.",
        tone: "bad",
      });
    }
  }

  async function handleConfirmDelete(matchId: string) {
    setDelMsg({ text: "Deleting…" });
    try {
      await onDeleteMatch(matchId);
      setDeletingId(null);
      setDelMsg({ text: "" });
    } catch (err) {
      setDelMsg({
        text: err instanceof Error ? err.message : "Couldn't delete match.",
        tone: "bad",
      });
    }
  }

  let lastDay: string | null = null;

  return (
    <>
      {badut.names.length > 0 && (() => {
        // one ticker item; it is repeated so the scroll loops without a gap
        const item = (k: number) => (
          <span className="badut-item" key={k} aria-hidden={k > 0 || undefined}>
            <span className="badut-pics">
              {badut.names.map((n) => (
                <span className="badut-pic" key={n}>
                  <Avatar name={n} size="lg" isBadut />
                  {/* a fly circling the photo: CSS transforms only, so it stays cheap */}
                  <span className="fly-orbit" aria-hidden="true">
                    <span className="fly">🪰</span>
                  </span>
                  <span className="stink" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
              ))}
            </span>
            <b>{joint(badut.names)}</b>
            {badut.names.length === 1 && badut.form?.[badut.names[0]] && (
              <span className="form badut-form" title="Last 5 games, oldest first">
                {badut.form[badut.names[0]].map((r, i) => (
                  <i key={i} className={r}>
                    {r}
                  </i>
                ))}
              </span>
            )}
            <span className="badut-say">💩 Form paling teruk dalam 5 game terakhir. Belanja teh tarik! 💩 🎪</span>
          </span>
        );
        return (
          <div className="lh2h badut">
            <span className="badut-tag">🤡 Badut 💩</span>
            <div className="badut-marquee">
              <div className="badut-track">{[0, 1, 2, 3].map(item)}</div>
            </div>
          </div>
        );
      })()}

      {(st.length > 0 || lmHere || rr) && (
        <>
          <div className="sec-head">
            <div className="sec-tools">
              {tableTitle}
              {lastSession && (
                <RecapButton matches={lastSession.matches} range={lastSession.range} title={title} />
              )}
            </div>
            {modeButtons}
          </div>
          {rr ? (
            rrPanel
          ) : (
            <StandingsTable
              matches={periodMatches}
              liveMatch={lmHere}
              favourites={favourites}
              badut={badut}
              mode={tableMode}
              limit={tableMode === "pts" ? lastN : 0}
            />
          )}
        </>
      )}

      {!rrIdle && st.length >= 2 && (
        <>
          <h2>
            Head to head{rrView && <span className="rr-tag"> · {rrView.t.name}</span>}{" "}
            <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400 }}>
              · row player&apos;s W-D-L
            </span>
          </h2>
          <div className="card h2h">
            <table>
              <thead>
                <tr>
                  <th className="name" />
                  {st.map((s) => (
                    <th key={s.name}>{s.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {st.map((a) => (
                  <tr key={a.name}>
                    <td className="name">
                      <b>{a.name}</b>
                    </td>
                    {st.map((b) => {
                      if (a.name === b.name) {
                        return (
                          <td key={b.name} className="self">
                            ·
                          </td>
                        );
                      }
                      const c = h2h[a.name]?.[b.name];
                      if (!c) {
                        return (
                          <td key={b.name} className="cell" style={{ color: "var(--muted)" }}>
                            –
                          </td>
                        );
                      }
                      return (
                        <td
                          key={b.name}
                          className={`cell ${c.w > c.l ? "up" : c.w < c.l ? "down" : ""}`.trim()}
                        >
                          {c.w}-{c.d}-{c.l}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {!rrIdle && (
        <>
      <div className="sec-head">
        <h2>Results{rrView && <span className="rr-tag"> · {rrView.t.name}</span>}</h2>
        <div className="res-tools">
          <select
            aria-label="Show results of"
            value={resPlayer}
            onChange={(e) => {
              setResPlayer(e.target.value);
              setShown(5);
            }}
          >
            <option value="">All players</option>
            {playersInPeriod.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <button
            className="btn ghost sm"
            onClick={() => (editing ? onStopEdit() : onRequestEdit())}
          >
            {editing ? "🔓 Done" : "✏️ Edit"}
          </button>
        </div>
      </div>

      <div className="card">
        {!rs.length && !lmRes && (
          <div className="empty">No results for {resPlayer} in this period.</div>
        )}

        {visible.map((m) => {
          const showDay = m.session_date !== lastDay;
          if (showDay) lastDay = m.session_date;

          const hw = outcome(m, "home") === "W";
          const aw = outcome(m, "away") === "W";
          const open = expanded.has(m.id);
          const recTags = rec.get(m.id) || [];

          const hasNotes =
            m.live ||
            m.ended_early ||
            shootout(m) ||
            m.went_to_pens ||
            !m.home_player ||
            !m.away_player ||
            m.score_edited ||
            recTags.length > 0 ||
            (editing && fixingId !== m.id && deletingId !== m.id && !m.live);

          return (
            <div key={m.id}>
              {showDay && <div className="day">{dayLabel(m.session_date)}</div>}
              <div
                className={`match${open ? " open" : ""}`}
                data-expand={m.id}
                title={`${open ? "Hide" : "Show"} the goal minutes`}
                onClick={(e) => {
                  const target = e.target as HTMLElement;
                  if (target.closest("button, form, input, select, .fixform")) return;
                  toggleExpand(m.id);
                }}
              >
                <span className="t">
                  {timeLabel(m.played_at)}
                  <i className="chev">{open ? "▾" : "▸"}</i>
                </span>
                <div className={`side home ${hw ? "won" : aw ? "lost" : ""}`.trim()}>
                  <b>{m.home_player || "?"}</b>
                  <small>{team(m, "home")}</small>
                </div>
                <div className="score">
                  {m.home_goals} – {m.away_goals}
                </div>
                <div className={`side ${aw ? "won" : hw ? "lost" : ""}`.trim()}>
                  <b>{m.away_player || "?"}</b>
                  <small>{team(m, "away")}</small>
                </div>

                {hasNotes && (
                  <div className="notes">
                    {m.live && (
                      <span className="livepill">LIVE {Math.floor(m.ended_minute || 0)}&apos;</span>
                    )}
                    {m.ended_early && (
                      <span className="badge quit">
                        quit {Math.round(m.ended_minute || 0)}&apos;
                      </span>
                    )}
                    {shootout(m) ? (
                      <span className="badge">
                        pens {m.home_pens}–{m.away_pens}
                      </span>
                    ) : m.went_to_pens ? (
                      <span className="badge">pens</span>
                    ) : null}
                    {(!m.home_player || !m.away_player) && (
                      <span className="badge">player not picked · not counted</span>
                    )}
                    {m.score_edited && (
                      <span className="badge" title="Score corrected by hand">
                        ✏️ fixed
                      </span>
                    )}
                    {recTags.map((t, idx) => (
                      <span key={idx} className="badge rec" title={t.why}>
                        {t.label}
                      </span>
                    ))}
                    {editing && fixingId !== m.id && deletingId !== m.id && !m.live && (
                      <>
                        <button
                          className="fixbtn"
                          onClick={() => {
                            setFixingId(m.id);
                            setDeletingId(null);
                            setFixMsg({ text: "" });
                          }}
                        >
                          ✏️ Edit score
                        </button>
                        <button
                          className="fixbtn del"
                          onClick={() => {
                            setDeletingId(m.id);
                            setFixingId(null);
                            setDelMsg({ text: "" });
                          }}
                        >
                          🗑️ Delete
                        </button>
                      </>
                    )}
                  </div>
                )}

                {editing && fixingId === m.id && (
                  <form
                    className="fixform"
                    onSubmit={(e) => handleFixSubmit(e, m.id)}
                    autoComplete="off"
                  >
                    <span>{m.home_player || "?"}</span>
                    <input
                      type="number"
                      name="hg"
                      min={0}
                      max={30}
                      required
                      defaultValue={m.home_goals}
                      aria-label="Home goals"
                    />
                    <span>–</span>
                    <input
                      type="number"
                      name="ag"
                      min={0}
                      max={30}
                      required
                      defaultValue={m.away_goals}
                      aria-label="Away goals"
                    />
                    <span>{m.away_player || "?"}</span>
                    <span style={{ flexBasis: "100%", height: 0 }} />
                    <span>pens (only if level)</span>
                    <input
                      type="number"
                      name="hp"
                      min={0}
                      max={30}
                      defaultValue={m.home_pens ?? ""}
                      aria-label="Home penalties"
                    />
                    <span>–</span>
                    <input
                      type="number"
                      name="ap"
                      min={0}
                      max={30}
                      defaultValue={m.away_pens ?? ""}
                      aria-label="Away penalties"
                    />
                    <button className="btn sm">Save</button>
                    <button
                      className="btn ghost sm"
                      type="button"
                      onClick={() => setFixingId(null)}
                    >
                      Cancel
                    </button>
                    <div className={`msg ${fixMsg.tone || ""}`}>{fixMsg.text}</div>
                  </form>
                )}

                {editing && deletingId === m.id && (
                  <div className="fixform delask">
                    <span>Delete this match for good? It can&apos;t be undone.</span>
                    <button
                      className="btn sm danger"
                      type="button"
                      onClick={() => handleConfirmDelete(m.id)}
                    >
                      Delete
                    </button>
                    <button
                      className="btn ghost sm"
                      type="button"
                      onClick={() => setDeletingId(null)}
                    >
                      Cancel
                    </button>
                    <div className={`msg ${delMsg.tone || ""}`}>{delMsg.text}</div>
                  </div>
                )}

                {counts(m) && !m.live && <div className="roast">{roast(m)}</div>}

                {open && (
                  <div className="mdetail">
                    {Array.isArray(m.goals) && m.goals.length > 0 ? (
                      <GoalTimeline
                        goals={m.goals}
                        home_player={m.home_player}
                        away_player={m.away_player}
                        home_team={m.home_team}
                        away_team={m.away_team}
                        home_code={m.home_code}
                        away_code={m.away_code}
                        home_goals={m.home_goals}
                        away_goals={m.away_goals}
                        minute={m.ended_minute}
                        status={m.live ? "playing" : "ended"}
                      />
                    ) : (
                      <p className="sub nogoals">
                        {m.home_goals + m.away_goals
                          ? "No goal minutes for this match (recorded before minutes were saved)."
                          : "No goals in this one."}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {rs.length > shown && (
          <button className="more" onClick={() => setShown(Infinity)}>
            More ({rs.length - shown})
          </button>
        )}
      </div>
        </>
      )}

      {rr && rrPast}
    </>
  );
}
