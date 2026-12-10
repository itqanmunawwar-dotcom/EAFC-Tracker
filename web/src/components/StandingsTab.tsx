import { useMemo, useState } from "react";
import type { BadutInfo, DateRange, Match } from "../types";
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
}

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
}: StandingsTabProps) {
  const [resPlayer, setResPlayer] = useState("");
  const [tableMode, setTableMode] = useState<StandingsMode>("pts");
  const [lastN, setLastN] = useState(0);             // Cumulative: each player's last N games (0 = all)
  const [shown, setShown] = useState(5);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [fixMsg, setFixMsg] = useState<{ text: string; tone?: string }>({ text: "" });
  const [delMsg, setDelMsg] = useState<{ text: string; tone?: string }>({ text: "" });

  const lmHere = liveMatch && inRange(liveMatch, range) ? liveMatch : null;
  const st = useMemo(() => buildTable(periodMatches), [periodMatches]);
  const counted = useMemo(() => periodMatches.filter(counts), [periodMatches]);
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

  if (!periodMatches.length && !lmHere) {
    return (
      <>
        <h2>{range.label}</h2>
        <div className="empty">
          {all.length ? "No matches in this period." : "No matches yet."}
        </div>
      </>
    );
  }

  const playersInPeriod = [
    ...new Set(periodMatches.flatMap((m) => [m.home_player, m.away_player]).filter(Boolean)),
  ].sort() as string[];
  if (resPlayer && !playersInPeriod.includes(resPlayer)) playersInPeriod.push(resPlayer);

  const mine = (m: Match) =>
    !resPlayer || m.home_player === resPlayer || m.away_player === resPlayer;
  const rs = periodMatches.filter(mine);
  const lmRes = lmHere && mine(lmHere) ? lmHere : null;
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
      <div className="sec-head">
        <h2>{range.label}</h2>
        <RecapButton matches={periodMatches} range={range} title={title} />
      </div>

      {badut.names.length > 0 && (
        <div className="lh2h badut">
          <b>
            🤡 Badut {dayLabel(badut.day)}: {joint(badut.names)}
          </b>
          <span>Pegang gelaran sampai sesi depan. Belanja teh tarik!</span>
        </div>
      )}

      {(st.length > 0 || lmHere) && (
        <>
          <div className="sec-head">
            <h2>
              Table {lmHere && <span className="livepill">LIVE</span>}
            </h2>
            <div className="res-tools" role="group" aria-label="Standings ranking mode">
              <button
                type="button"
                className={`btn sm${tableMode === "pts" ? "" : " ghost"}`}
                aria-pressed={tableMode === "pts"}
                onClick={() => setTableMode("pts")}
              >
                Cumulative
              </button>
              {tableMode === "pts" && <GamesPicker value={lastN} onChange={setLastN} />}
              <button
                type="button"
                className={`btn sm${tableMode === "ppg" ? "" : " ghost"}`}
                aria-pressed={tableMode === "ppg"}
                onClick={() => setTableMode("ppg")}
              >
                Points / game
              </button>
            </div>
          </div>
          <StandingsTable
            matches={periodMatches}
            liveMatch={lmHere}
            favourites={favourites}
            badut={badut}
            mode={tableMode}
            limit={tableMode === "pts" ? lastN : 0}
          />
        </>
      )}

      {st.length >= 2 && (
        <>
          <h2>
            Head to head{" "}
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

      <div className="sec-head">
        <h2>Results</h2>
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
          const showDay = m.session_date !== lastDay && range.from !== range.to;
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
  );
}
