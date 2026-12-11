import { usePlayerPhoto } from "../lib/photos";
import { hue } from "../lib/stats";
import type { Outcome } from "../types";

export interface PlayerCardStats {
  p: number;
  w: number;
  d: number;
  l: number;
  gf: number;
  ga: number;
  cs: number;
  form: Outcome[];
}

export type CardTier = "bronze" | "silver" | "gold" | "black";

interface PlayerCardProps {
  name: string;
  stats?: PlayerCardStats;
  favTeam?: string;
  isBadut?: boolean;
  tier?: CardTier;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

function computeRatings(stats?: PlayerCardStats) {
  if (!stats || stats.p === 0) {
    return {
      ovr: "--",
      p: "0",
      w: "0",
      d: "0",
      l: "0",
      gd: "0",
      pts: "0",
    };
  }

  const pts = stats.w * 3 + stats.d;
  const gd = stats.gf - stats.ga;
  const ptsRate = pts / (stats.p * 3);
  const gfPg = stats.gf / stats.p;
  const gaPg = stats.ga / stats.p;

  const ovrNum = clamp(
    54 + ptsRate * 36 + (gfPg - gaPg) * 2.5 + Math.min(stats.p, 10) * 0.4,
    50,
    99
  );

  return {
    ovr: String(ovrNum),
    p: String(stats.p),
    w: String(stats.w),
    d: String(stats.d),
    l: String(stats.l),
    gd: gd > 0 ? `+${gd}` : String(gd),
    pts: String(pts),
  };
}

export function PlayerCard({
  name,
  stats,
  favTeam,
  isBadut = false,
  tier = "bronze",
}: PlayerCardProps) {
  const url = usePlayerPhoto(name);
  const initial = name.trim()[0]?.toUpperCase() || "?";
  const r = computeRatings(stats);

  return (
    <div className={`fc-card fc-${tier}`} aria-label={`${name} player card, rating ${r.ovr}`}>
      <div className="fc-card-inner">
        <div className="fc-sheen" aria-hidden="true" />
        <div className="fc-top">
          <div className="fc-meta">
            <span className="fc-ovr">{r.ovr}</span>
            <span className="fc-pos">FC</span>
            {isBadut && (
              <span className="fc-badut" title="Badut: form paling teruk 5 game terakhir" role="img" aria-label="Badut">
                🤡
              </span>
            )}
          </div>
          <div className="fc-portrait">
            {url ? (
              <img src={url} alt={name} />
            ) : (
              <span
                className="fc-initial"
                style={{ background: `hsl(${hue(name)} 45% 40%)` }}
                aria-hidden="true"
              >
                {initial}
              </span>
            )}
          </div>
        </div>

        <div className="fc-lower">
          <div className="fc-name" title={name}>
            {name}
          </div>

          <div className="fc-stats">
            <div>
              <span>P</span>
              <b>{r.p}</b>
            </div>
            <div>
              <span>W</span>
              <b>{r.w}</b>
            </div>
            <div>
              <span>D</span>
              <b>{r.d}</b>
            </div>
            <div>
              <span>L</span>
              <b>{r.l}</b>
            </div>
            <div>
              <span>GD</span>
              <b>{r.gd}</b>
            </div>
            <div>
              <span>PTS</span>
              <b>{r.pts}</b>
            </div>
          </div>

          {favTeam && (
            <div className="fc-club" title={favTeam}>
              {favTeam}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
