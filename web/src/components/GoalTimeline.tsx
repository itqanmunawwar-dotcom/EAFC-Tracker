import type { GoalEvent } from "../types";

interface GoalTimelineProps {
  goals?: GoalEvent[] | null;
  home_player: string | null;
  away_player: string | null;
  home_team: string | null;
  away_team: string | null;
  home_code: string | null;
  away_code: string | null;
  home_goals: number;
  away_goals: number;
  minute: number | null;
  status: "playing" | "ended" | "idle";
}

export function GoalTimeline(props: GoalTimelineProps) {
  const goals = Array.isArray(props.goals) ? props.goals : [];
  if (!goals.length) return null;

  const name = (side: "home" | "away") =>
    props[`${side}_player`] || props[`${side}_team`] || props[`${side}_code`] || side;

  const end = Math.max(90, Math.ceil(props.minute || 0), ...goals.map((g) => g.m));
  const pct = (m: number) => Math.min(100, Math.max(0, (m / end) * 100)).toFixed(1);

  let ph = 0;
  let pa = 0;
  let leadH = 0;
  let leadA = 0;

  const rows: { key: number; pre?: string; side?: "home" | "away" | null; who?: string; m?: number; h?: number; a?: number }[] = [];
  const marks: { key: number; side: "home" | "away"; left: string; title: string }[] = [];

  goals.forEach((g, idx) => {
    if (g.pre) {
      rows.push({
        key: idx,
        pre: `Already ${g.h}–${g.a} at ${g.m}' when tracking started`,
      });
    } else {
      const side = g.h > ph ? "home" : g.a > pa ? "away" : null;
      const diff = g.h - ph + (g.a - pa);
      const who = side ? `⚽ ${name(side)}${diff > 1 ? ` ×${diff}` : ""}` : "";
      rows.push({ key: idx, side, who, m: g.m, h: g.h, a: g.a });
      if (side) {
        marks.push({
          key: idx,
          side,
          left: `${pct(g.m)}%`,
          title: `${g.m}' ${name(side)} · ${g.h}–${g.a}`,
        });
      }
    }
    ph = g.h;
    pa = g.a;
    leadH = Math.max(leadH, g.h - g.a);
    leadA = Math.max(leadA, g.a - g.h);
  });

  const d = props.home_goals - props.away_goals;
  const over = props.status === "ended";
  const tags: { cls?: string; text: string }[] = [];
  const lead = (n: number) => `${n}-goal lead`;

  if (d > 0 && leadA > 0) {
    tags.push({ cls: "comeback", text: `🔄 Comeback: ${name("home")} from ${leadA} down` });
  }
  if (d < 0 && leadH > 0) {
    tags.push({ cls: "comeback", text: `🔄 Comeback: ${name("away")} from ${leadH} down` });
  }
  if (leadH > 0 && (d < 0 || (d === 0 && leadH >= 2))) {
    tags.push({
      cls: "bottle",
      text: `🍾 Bottle job: ${name("home")} ${over ? "blew" : "has blown"} a ${lead(leadH)}`,
    });
  }
  if (leadA > 0 && (d > 0 || (d === 0 && leadA >= 2))) {
    tags.push({
      cls: "bottle",
      text: `🍾 Bottle job: ${name("away")} ${over ? "blew" : "has blown"} a ${lead(leadA)}`,
    });
  }
  if (d === 0 && (leadH === 1 || leadA === 1) && !tags.length) {
    tags.push({ text: `😬 ${name(leadH ? "home" : "away")} let the lead slip` });
  }

  return (
    <div className="lh2h tl">
      <span>Goals</span>
      <div className="tl-bar">
        <div className="now" style={{ width: `${pct(over ? end : props.minute || 0)}%` }} />
        <div className="ht" style={{ left: `${pct(45)}%` }} />
        {marks.map((mk) => (
          <i key={mk.key} className={`tl-g ${mk.side}`} style={{ left: mk.left }} title={mk.title}>
            ⚽
          </i>
        ))}
      </div>
      <div className="tl-ticks">
        <span>0&apos;</span>
        <span>45&apos;</span>
        <span>{end}&apos;</span>
      </div>
      <ol className="tl-list">
        {rows.map((r) =>
          r.pre ? (
            <li key={r.key}>
              <span className="pre">{r.pre}</span>
            </li>
          ) : (
            <li key={r.key}>
              <span className="h">{r.side === "home" ? r.who : ""}</span>
              <span className="mid">
                <small>{r.m}&apos;</small>
                <b>
                  {r.h} – {r.a}
                </b>
              </span>
              <span className="a">{r.side === "away" ? r.who : ""}</span>
            </li>
          )
        )}
      </ol>
      {tags.length > 0 && (
        <div className="tl-tags">
          {tags.map((t, i) => (
            <span key={i} className={t.cls}>
              {t.text}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
