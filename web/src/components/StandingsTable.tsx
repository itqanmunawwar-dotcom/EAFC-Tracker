import type { BadutInfo, Match } from "../types";
import { getMoveDelta, getMovement, type StandingsMode } from "../lib/stats";
import { Avatar } from "./Avatar";

interface StandingsTableProps {
  matches: Match[];
  liveMatch: Match | null;
  favourites: Record<string, { team: string; p: number }>;
  badut: BadutInfo;
  compact?: boolean;
  mode?: StandingsMode;
  limit?: number;          // each player's last N games only (0 = all)
  roster?: string[];       // list these players even with no games yet
}

export function StandingsTable({
  matches,
  liveMatch,
  favourites,
  badut,
  compact = false,
  mode = "pts",
  limit = 0,
  roster,
}: StandingsTableProps) {
  const mv = getMovement(matches, liveMatch, mode, limit, roster);
  const st = mv.st;
  if (!st.length) return null;

  const inLive = new Set(liveMatch ? [liveMatch.home_player, liveMatch.away_player] : []);
  const hide = compact ? "hide" : "hide-sm";

  /** The live score from this player's side: "2–1 v Raf", plus W/D/L as it stands. */
  const liveScore = (name: string) => {
    const lm = liveMatch;
    if (!lm) return null;
    const home = lm.home_player === name;
    const mine = home ? lm.home_goals : lm.away_goals;
    const theirs = home ? lm.away_goals : lm.home_goals;
    const opp = home ? lm.away_player : lm.home_player;
    const res = mine > theirs ? "W" : mine < theirs ? "L" : "D";
    const min = lm.ended_minute != null ? Math.floor(lm.ended_minute) : null;
    return { mine, theirs, opp, res, min };
  };

  return (
    <div className="card">
      <table>
        <thead>
          <tr>
            <th className="rank">#</th>
            <th className="name">Player</th>
            <th>P</th>
            <th>W</th>
            <th>D</th>
            <th>L</th>
            <th className={hide}>GF</th>
            <th className={hide}>GA</th>
            <th>GD</th>
            {mode === "ppg" ? (
              <>
                <th className={hide}>Pts</th>
                <th title="Points per game">PPG</th>
              </>
            ) : (
              <th>Pts</th>
            )}
            <th className={hide}>Form</th>
          </tr>
        </thead>
        <tbody>
          {st.map((s, i) => {
            const delta = getMoveDelta(s.name, i, mv);
            const isPlaying = inLive.has(s.name);
            const fav = favourites[s.name];
            const formSlice = s.form.slice(-5);

            return (
              <tr
                key={s.name}
                className={`${i === 0 && s.p > 0 ? "leader" : ""}${isPlaying ? " inlive" : ""}`.trim()}
              >
                <td className="rank">
                  {i + 1}
                  {delta && (
                    <span className={`move ${delta.dir}`} title={delta.title}>
                      {delta.text}
                    </span>
                  )}
                </td>
                <td className="name">
                  <div className="who">
                    <Avatar name={s.name} size="sm" isBadut={badut.names.includes(s.name)} />
                    <div>
                      <b>{s.name}</b>
                      {isPlaying && (() => {
                        const ls = liveScore(s.name);
                        if (!ls) return null;
                        return (
                          <span
                            className={`livescore ${ls.res}`}
                            title={`Playing now${ls.min != null ? ` (${ls.min}')` : ""}: ${ls.mine}–${ls.theirs} v ${ls.opp}, counted as it stands`}
                          >
                            <span className="livepill">LIVE</span>
                            <b>
                              {ls.mine}–{ls.theirs}
                            </b>
                            <span className="ls-opp">v {ls.opp}</span>
                            {ls.min != null && <span className="ls-min">{ls.min}'</span>}
                          </span>
                        );
                      })()}
                      {fav && (
                        <small title={`Most used team: ${fav.team}`}>❤️ {fav.team}</small>
                      )}
                    </div>
                  </div>
                </td>
                <td>{s.p}</td>
                <td>{s.w}</td>
                <td>{s.d}</td>
                <td>{s.l}</td>
                <td className={hide}>{s.gf}</td>
                <td className={hide}>{s.ga}</td>
                <td>{s.gd > 0 ? `+${s.gd}` : s.gd}</td>
                {mode === "ppg" ? (
                  <>
                    <td className={hide}>{s.pts}</td>
                    <td className="pts">{(s.p ? s.pts / s.p : 0).toFixed(2)}</td>
                  </>
                ) : (
                  <td className="pts">{s.pts}</td>
                )}
                <td className={hide}>
                  <span className="form">
                    {formSlice.map((r, k) => {
                      const isLivePill = s.formLive && k === formSlice.length - 1;
                      return (
                        <i
                          key={k}
                          className={`${r}${isLivePill ? " flive" : ""}`}
                          title={
                            isLivePill
                              ? `Playing now: ${{ W: "winning", D: "level", L: "losing" }[r]} as it stands, not decided yet`
                              : undefined
                          }
                        >
                          {r}
                        </i>
                      );
                    })}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
