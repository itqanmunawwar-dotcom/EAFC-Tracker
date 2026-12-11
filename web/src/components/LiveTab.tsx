import { useState } from "react";
import type { BadutInfo, LiveRow, Match, Outcome } from "../types";
import {
  FT_SHOW_S,
  STALE_S,
  ago,
  agoLabel,
  counts,
  getLiveMatch,
  getMoveDelta,
  getMovement,
  outcome,
  timeLabel,
} from "../lib/stats";
import { Avatar } from "./Avatar";
import { TvMode } from "./TvMode";
import { GoalTimeline } from "./GoalTimeline";

interface LiveTabProps {
  live: LiveRow | null;
  liveErr: string;
  all: Match[];
  badut: BadutInfo;
}

export function LiveTab({ live, liveErr, all, badut }: LiveTabProps) {
  const [tvOn, setTvOn] = useState(false);
  if (!live && liveErr) {
    return (
      <div className="error" style={{ marginTop: 18 }}>
        {liveErr}
      </div>
    );
  }

  const L = live;
  const over = Boolean(L && L.status === "ended" && ago(L.updated_at) >= FT_SHOW_S);
  if (!L || L.status === "idle" || !L.match_id || over) {
    return (
      <div className="livecard">
        <span className="lstatus off">Nothing on</span>
        <p className="sub" style={{ margin: "14px 0 4px" }}>
          No match being played right now.
        </p>
        <p className="lfoot">This updates by itself when someone kicks off.</p>
      </div>
    );
  }

  const age = ago(L.updated_at);
  const tv = tvOn ? <TvMode live={L} onClose={() => setTvOn(false)} /> : null;
  const stale = L.status === "playing" && age >= STALE_S;
  const min = Math.floor(L.minute || 0);
  const clock = L.went_to_pens ? "Penalties" : min > 90 ? `ET ${min}'` : `${min}'`;

  const lm = getLiveMatch(L, all);
  const ended = !lm && all.find((m) => m.id === L.match_id);
  // ranks and arrows from the all-time points-per-game table
  const mv = lm || ended ? getMovement(lm ? all : all.filter(counts), lm, "ppg") : null;
  const hasRank = Boolean(mv && mv.before && (lm || mv.ref?.id === L.match_id));

  const renderRank = (name: string | null) => {
    if (!hasRank || !mv || !name) return null;
    const i = mv.st.findIndex((s) => s.name === name);
    if (i < 0) return null;
    const delta = getMoveDelta(name, i, mv);
    return (
      <span className="lrank">
        #{i + 1}
        {delta && (
          <span className={`move ${delta.dir}`} title={delta.title}>
            {delta.text}
          </span>
        )}
      </span>
    );
  };

  const others =
    hasRank && mv
      ? mv.st
          .map((s, i) => ({ n: s.name, i, delta: getMoveDelta(s.name, i, mv) }))
          .filter((o) => o.delta && ![L.home_player, L.away_player].includes(o.n))
      : [];

  /** A player's results before this match, newest first (finished, counted matches only). */
  const pastForm = (name: string | null): Outcome[] => {
    if (!name) return [];
    const out: Outcome[] = [];
    for (const m of all) {
      if (m.id === L.match_id || m.live || !counts(m)) continue;
      const side = m.home_player === name ? "home" : m.away_player === name ? "away" : null;
      if (side) out.push(outcome(m, side));
    }
    return out;
  };
  const lossStreak = (name: string | null) => {
    const f = pastForm(name);
    const i = f.findIndex((r) => r !== "L");
    return i < 0 ? f.length : i;
  };
  const BAD_STREAK = 2;           // lost this many in a row before this match = bad form
  const playing = L.status === "playing";
  const slumps = (["home", "away"] as const)
    .map((side) => ({ n: L[`${side}_player`], k: lossStreak(L[`${side}_player`]), now: outcome(L, side) }))
    .filter((x): x is { n: string; k: number; now: Outcome } => !!x.n && x.k >= BAD_STREAK);

  const renderSide = (
    name: string | null,
    code: string | null,
    teamName: string | null,
    lead: boolean
  ) => {
    const sub = teamName || (code && code !== "?" ? code : "");
    return (
      <div className={`lside ${name ? (lead ? "lead" : "") : "nobody"}`.trim()}>
        {name && <Avatar name={name} size="lg" isBadut={badut.names.includes(name)} />}
        <b>{name || "not picked yet"}</b>
        <small>{sub}</small>
        {renderRank(name)}
        {name && (() => {
          const prev = pastForm(name).slice(0, playing ? 4 : 5).reverse();   // oldest -> newest
          const side = name === L.home_player ? "home" : "away";
          const nowRes = outcome(L, side);
          const k = lossStreak(name);
          if (!prev.length && !playing) return null;
          return (
            <span
              className={`form lform${k >= BAD_STREAK ? " slump" : ""}`}
              title={k >= BAD_STREAK ? `Lost the last ${k} before this match` : "Last results, this match last"}
            >
              {prev.map((r, i) => (
                <i key={i} className={r}>
                  {r}
                </i>
              ))}
              {playing && (
                <i
                  className={`${nowRes} flive`}
                  title={`This match: ${{ W: "winning", D: "level", L: "losing" }[nowRes]} as it stands, not decided yet`}
                >
                  {nowRes}
                </i>
              )}
            </span>
          );
        })()}
      </div>
    );
  };

  const a = L.home_player;
  const b = L.away_player;
  let h2h: { w: number; d: number; l: number } | null = null;
  if (a && b) {
    h2h = { w: 0, d: 0, l: 0 };
    for (const m of all) {
      if (m.id === L.match_id || !counts(m)) continue;
      const side =
        m.home_player === a && m.away_player === b
          ? "home"
          : m.home_player === b && m.away_player === a
            ? "away"
            : null;
      if (side) {
        const res = outcome(m, side);
        if (res === "W") h2h.w++;
        else if (res === "D") h2h.d++;
        else h2h.l++;
      }
    }
  }

  return (
    <>
      {tv}
      <div className="livecard">
        <button
          type="button"
          className="btn ghost sm tv-open"
          onClick={() => {
            setTvOn(true);
            document.documentElement.requestFullscreen?.().catch(() => {});
          }}
        >
          📺 TV mode
        </button>
        {L.status === "ended" ? (
          <span className="lstatus ft">Full time</span>
        ) : stale ? (
          <span className="lstatus off">Signal lost · {clock}</span>
        ) : L.paused ? (
          <span className="lstatus off">Paused · {clock}</span>
        ) : (
          <span className="lstatus">
            <i className="pulse" />
            Live · {clock}
          </span>
        )}

        <div className="lrow">
          {renderSide(L.home_player, L.home_code, L.home_team, outcome(L, "home") === "W")}
          <div className="lscore">
            {L.home_goals} – {L.away_goals}
            {L.home_pens != null && L.away_pens != null && (
              <div className="lpens">
                pens {L.home_pens} – {L.away_pens}
              </div>
            )}
          </div>
          {renderSide(L.away_player, L.away_code, L.away_team, outcome(L, "away") === "W")}
        </div>

        {slumps.length > 0 && (
          <div className="lslump-q">
            {slumps.map((x) =>
              x.now === "L" ? (
                <p key={x.n}>
                  <b>{x.n}</b>: Nampak macam sambung mandi taik ni 💩
                </p>
              ) : (
                <p key={x.n}>
                  Mampukah <b>{x.n}</b> kemas taik beliau? 💩
                </p>
              )
            )}
          </div>
        )}

        {others.length > 0 && (
          <div className="lothers">
            <span>Also moves:</span>{" "}
            {others.map((o, idx) => (
              <span key={o.n}>
                {idx > 0 && " · "}
                <b>{o.n}</b> #{o.i + 1}
                {o.delta && (
                  <span className={`move ${o.delta.dir}`} title={o.delta.title}>
                    {o.delta.text}
                  </span>
                )}
              </span>
            ))}
          </div>
        )}

        {stale ? (
          <p className="lfoot warn">
            No update from the tracker for {agoLabel(age).replace(" ago", "")}. Is it still
            running?
          </p>
        ) : (
          <p className="lfoot">
            {L.started_at ? `Kicked off ${timeLabel(L.started_at)} · ` : ""}updated{" "}
            {agoLabel(age)}
          </p>
        )}
      </div>

      <GoalTimeline
        goals={L.goals}
        home_player={L.home_player}
        away_player={L.away_player}
        home_team={L.home_team}
        away_team={L.away_team}
        home_code={L.home_code}
        away_code={L.away_code}
        home_goals={L.home_goals}
        away_goals={L.away_goals}
        minute={L.minute}
        status={L.status}
      />

      {a && b && h2h && (
        <div className="lh2h">
          <span>Head to head before this match</span>
          <b>
            {h2h.w + h2h.d + h2h.l
              ? `${a} ${h2h.w} · ${h2h.d} · ${h2h.l} ${b}`
              : "First time these two meet"}
          </b>
        </div>
      )}
    </>
  );
}
