import { useMemo, useState } from "react";
import type { BadutInfo, LiveRow, Match, MovementInfo, Tournament } from "../types";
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
  buildTable,
  timeLabel,
} from "../lib/stats";
import type { RoomConfig } from "../lib/signaling";
import { tournamentView } from "../lib/tournament";
import { Avatar } from "./Avatar";
import { TvMode } from "./TvMode";
import { GoalTimeline } from "./GoalTimeline";
import { ScreenSharePanel } from "./ScreenSharePanel";
import { LOSS_RUN, formLines, pastForm, topLine, topPill, type Part } from "../lib/livecopy";

interface LiveTabProps {
  live: LiveRow | null;
  liveErr: string;
  all: Match[];
  badut: BadutInfo;
  share: RoomConfig;
  tournaments: Tournament[];
}

export function LiveTab({ share, ...rest }: LiveTabProps) {
  return (
    <>
      <ScreenSharePanel config={share} />
      <LiveMatch {...rest} />
    </>
  );
}

function LiveMatch({ live, liveErr, all, badut, tournaments }: Omit<LiveTabProps, "share">) {
  const [tvOn, setTvOn] = useState(false);
  const running = tournaments.find((t) => !t.ended_at) || null;
  const liveM = useMemo(() => getLiveMatch(live, all), [live, all]);
  const view = useMemo(
    () => (running ? tournamentView(running, all, liveM) : null),
    [running, all, liveM]
  );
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

  const lm = liveM;
  const ended = !lm && all.find((m) => m.id === L.match_id);

  // A match of the running league (league fixture or playoff leg): badge it, and
  // rank from that league's table instead of the all-time one.
  const season = (() => {
    if (!view) return null;
    const id = L.match_id;
    const fx = view.fixtures.find((f) => f.match?.id === id);
    if (fx) {
      return { stage: `League · Round ${fx.round}`, league: true };
    }
    if (!view.playoffs) return null;
    for (const x of [view.playoffs.sf1, view.playoffs.sf2, view.playoffs.final]) {
      const n = x.live?.id === id ? x.legs.length + 1 : x.legs.findIndex((m) => m.id === id) + 1;
      if (n > 0) return { stage: `${x.label} · ${n <= 2 ? `leg ${n}` : "decider"}`, league: false };
    }
    return null;
  })();

  let mv: MovementInfo | null = null;
  if (season && view) {
    if (season.league) {
      // league table with the live score; arrows against the table before this match
      const done = view.matches.filter((m) => m.id !== L.match_id);
      mv = lm
        ? getMovement(done, view.liveLeague || lm, "pts", 0, view.players)   // league spelling
        : getMovement(view.matches, null, "pts", 0, view.players);
    } else {
      // playoffs: the final league position (the seed), no arrows
      const st = buildTable(view.matches, "pts", 0, view.players);
      mv = { st, before: st.map((s) => s.name), ref: null, why: "" };
    }
  } else if (lm || ended) {
    // ranks and arrows from the all-time points-per-game table
    mv = getMovement(lm ? all : all.filter(counts), lm, "ppg");
  }
  const hasRank = Boolean(
    mv && mv.before && (season?.league === false || lm || mv.ref?.id === L.match_id)
  );

  const renderRank = (name: string | null) => {
    if (!hasRank || !mv || !name) return null;
    const i = mv.st.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
    if (i < 0) return null;
    const delta = getMoveDelta(mv.st[i].name, i, mv);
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
          .filter((o) => o.delta && ![L.home_player, L.away_player].some((p) => p?.toLowerCase() === o.n.toLowerCase()))
      : [];

  const pastFormOf = (name: string | null) => pastForm(all, name, L.match_id);
  const lossStreak = (name: string | null) => {
    const f = pastFormOf(name);
    const i = f.findIndex((r) => r !== "L");
    return i < 0 ? f.length : i;
  };
  const BAD_STREAK = LOSS_RUN;    // lost this many in a row before this match = bad form
  const playing = L.status === "playing";
  const showCaps = playing && !stale;
  const pill = showCaps ? topPill(L, min) : null;
  const line = showCaps
    ? topLine(formLines(L, all, badut.names, lm && mv?.before ? mv.before : null, lm && mv ? mv.st.map((x) => x.name) : null))
    : null;
  const show = (parts: Part[]) =>
    parts.map((p, i) => (typeof p === "string" ? <span key={i}>{p}</span> : <b key={i}>{p.b}</b>));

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
          const prev = pastFormOf(name).slice(0, playing ? 4 : 5).reverse();   // oldest -> newest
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
        {season && running && (
          <div className="lseason" title={`${running.name} league match: ranks are the ${running.name} table`}>
            🏆 <b>{running.name}</b> · {season.stage}
          </div>
        )}
        {pill && (
          <p className={`lnail${pill.cls ? ` ${pill.cls}` : ""}`} data-cap={pill.key}>
            {show(pill.parts)}
          </p>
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

        {line && (
          <div className="lslump-q">
            <p data-cap={line.key}>{show(line.parts)}</p>
          </div>
        )}

        {others.length > 0 && (
          <div className="lothers">
            <span>{season ? `Also moves in ${running?.name}:` : "Also moves:"}</span>{" "}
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
