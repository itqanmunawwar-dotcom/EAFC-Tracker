import { useMemo } from "react";
import type { BadutInfo, DateRange, Match } from "../types";
import { FRAMES, counts, getBanter, shortDay, winLose } from "../lib/stats";
import { dateShort, tehTarik } from "../lib/extras";
import { Avatar } from "./Avatar";

interface AwardsTabProps {
  all: Match[];
  periodMatches: Match[];
  range: DateRange;
  badut: BadutInfo;
}

export function AwardsTab({ all, periodMatches, range, badut }: AwardsTabProps) {
  const cards = useMemo(() => getBanter(periodMatches), [periodMatches]);

  const worst = useMemo(
    () =>
      all
        .filter((m) => counts(m) && Math.abs(m.home_goals - m.away_goals) >= 3)
        .sort(
          (a, b) =>
            Math.abs(b.home_goals - b.away_goals) - Math.abs(a.home_goals - a.away_goals) ||
            b.home_goals + b.away_goals - (a.home_goals + a.away_goals)
        )
        .slice(0, FRAMES.length),
    [all]
  );

  const debts = useMemo(() => tehTarik(all), [all]);

  return (
    <>
      <h2>{range.label}</h2>
      {cards.length > 0 ? (
        <div className="banter">
          {cards.map((c) => (
            <div key={c.title} className={`bcard ${c.tone || ""}`.trim()}>
              <div className="k">
                <span>{c.icon}</span>
                {c.title}
              </div>
              <div className="bmain">
                <b title={c.who}>{c.who}</b>
                <span className="num">
                  <strong>{c.stat}</strong>
                  <em>{c.unit}</em>
                </span>
              </div>
              <small>{c.detail}</small>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty">
          Belum cukup game nak membahan. Mai main lagi, jangan lembik!
        </div>
      )}

      <h2>🧾 Hutang Teh Tarik · sepanjang zaman</h2>
      {debts.length > 0 ? (
        <div className="card debts">
          {debts.map((d) => (
            <div key={d.name} className="debt">
              <Avatar name={d.name} size="sm" isBadut={badut.names.includes(d.name)} />
              <div className="debt-who">
                <b>{d.name}</b>
                <small>terakhir jadi badut {dateShort(d.last)}</small>
              </div>
              <span className="debt-cups" aria-hidden="true">
                {"🥤".repeat(Math.min(d.owes, 5))}
                {d.owes > 5 ? "+" : ""}
              </span>
              <strong>{d.owes}</strong>
            </div>
          ))}
          <p className="lfoot debt-note">Badut setiap sesi hutang satu round. Bayar dulu baru boleh sembang.</p>
        </div>
      ) : (
        <div className="empty">Takde hutang lagi. Tunggu sesi ada 3 game.</div>
      )}

      <h2>🖼️ Dinding Malu · sepanjang zaman</h2>
      {worst.length > 0 ? (
        <div className="wall">
          {worst.map((m, i) => {
            const wl = winLose(m)!;
            const lo = Math.min(m.home_goals, m.away_goals);
            const hi = Math.max(m.home_goals, m.away_goals);
            return (
              <figure key={m.id} className="frame">
                <Avatar name={wl.L} size="lg" isBadut={badut.names.includes(wl.L)} />
                <b>{wl.L}</b>
                <strong>
                  {lo}–{hi}
                </strong>
                <figcaption>
                  <em>“{FRAMES[i]}”</em>
                  <small>
                    Karya {wl.W} · {shortDay(m.session_date)}
                    {m.ended_early ? " · cabut lari" : ""}
                  </small>
                </figcaption>
              </figure>
            );
          })}
        </div>
      ) : (
        <div className="empty">Dinding masih kosong. Siapa nak jadi yang pertama?</div>
      )}
    </>
  );
}
