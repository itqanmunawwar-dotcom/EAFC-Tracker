import { useMemo, useState } from "react";
import type { BadutInfo, DateRange, Match, Tournament } from "../types";
import { FRAMES, counts, getBanter, shortDay, winLose } from "../lib/stats";
import { dateShort, tehTarik } from "../lib/extras";
import { gauntlets, tournamentView } from "../lib/tournament";
import { Avatar } from "./Avatar";

interface AwardsTabProps {
  all: Match[];
  periodMatches: Match[];
  range: DateRange;
  badut: BadutInfo;
  tournaments: Tournament[];
}

/** Infinity stone colours (space, mind, reality, power, time, soul) and two spares. */
const STONES = ["#3b82f6", "#facc15", "#ef4444", "#a855f7", "#22c55e", "#f97316", "#ec4899", "#06b6d4"];

export function AwardsTab({ all, range, badut, tournaments }: AwardsTabProps) {
  const [scope, setScope] = useState<number | "all">("all");
  const tour = scope === "all" ? null : tournaments.find((t) => t.id === scope) || null;
  // All time, or one round robin's matches only
  const ms = useMemo(() => (tour ? tournamentView(tour, all, null).allMatches : all), [tour, all]);
  const label = tour ? tour.name : range.label;
  const cards = useMemo(() => getBanter(ms), [ms]);

  const worst = useMemo(
    () =>
      ms
        .filter((m) => counts(m) && Math.abs(m.home_goals - m.away_goals) >= 3)
        .sort(
          (a, b) =>
            Math.abs(b.home_goals - b.away_goals) - Math.abs(a.home_goals - a.away_goals) ||
            b.home_goals + b.away_goals - (a.home_goals + a.away_goals)
        )
        .slice(0, FRAMES.length),
    [ms]
  );

  const debts = useMemo(() => tehTarik(all), [all]);
  const gaunt = useMemo(() => gauntlets(ms), [ms]);
  const [replay, setReplay] = useState(0);            // tap a full set to play its animation again
  const stoneOf = useMemo(() => {
    const names = gaunt.map((g) => g.name).sort((a, b) => a.localeCompare(b));
    return (n: string) => STONES[names.indexOf(n) % STONES.length];   // one colour per person
  }, [gaunt]);

  return (
    <>
      <div className="sec-head aw-head">
        <h2>{label}</h2>
        {tournaments.length > 0 && (
          <select
            aria-label="Awards for"
            value={scope}
            onChange={(e) => setScope(e.target.value === "all" ? "all" : Number(e.target.value))}
          >
            <option value="all">All time</option>
            {tournaments.map((t) => (
              <option key={t.id} value={t.id}>
                🏆 {t.name}
                {t.ended_at ? "" : " (running)"}
              </option>
            ))}
          </select>
        )}
      </div>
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

      <h2>🔪 Koleksi Sembelihan{tour ? ` · ${tour.name}` : ""}</h2>
      {gaunt.length >= 2 ? (
        <div className="card gauntlet">
          {gaunt.map((g) => {
            const total = g.others.length;
            const n = g.beaten.size;
            const snap = n === total && total >= 2;
            return (
              <div
                key={`${g.name}-${snap ? replay : 0}`}
                className={`gl-row${snap ? " snap" : ""}`}
                style={{ ["--n" as string]: total }}
                title={snap ? "Tekan untuk tengok lagi" : undefined}
                onClick={snap ? () => setReplay((r) => r + 1) : undefined}
              >
                {snap && (
                  <span className="gl-fx" aria-hidden="true">
                    {Array.from({ length: 14 }, (_, i) => (
                      <i key={i} style={{ ["--d" as string]: i }} />
                    ))}
                  </span>
                )}
                <div className="gl-who">
                  <Avatar name={g.name} size="sm" isBadut={badut.names.includes(g.name)} />
                  <div>
                    <b>{g.name}</b>
                    <small>
                      {snap ? (
                        <>
                          <span className="gl-sb">SAPU BERSIH 🔪</span>
                          <br />
                          Semua dah kena sembelih
                        </>
                      ) : n > 0
                          ? `${total - n} lagi tanpa kalah${g.best > n ? ` · terbaik ${g.best}` : ""}`
                          : g.lostOn
                            ? `Batu hilang ${dateShort(g.lostOn)}${g.best ? ` · terbaik ${g.best}` : ""}`
                            : "Belum ada batu"}
                    </small>
                  </div>
                </div>
                <div className="gl-stones">
                  {g.others.map((o, i) => {
                    const when = g.beaten.get(o);
                    return (
                      <span
                        key={o}
                        className={`gl-stone${when ? " got" : ""}`}
                        style={{ ["--stone" as string]: stoneOf(o), ["--i" as string]: i }}
                        title={when ? `Kalahkan ${o} ${dateShort(when)}` : `Belum kalahkan ${o} sejak kalah terakhir`}
                      >
                        <Avatar name={o} size="sm" />
                      </span>
                    );
                  })}
                </div>
                <strong className="gl-count">
                  {n}
                  <em>/{total}</em>
                </strong>
              </div>
            );
          })}
          <p className="lfoot debt-note">
            Satu batu untuk setiap orang yang kau sembelih. Kalah sekali, semua batu hilang (seri tak apa). Sembelih semua tanpa kalah: sapu bersih.
          </p>
        </div>
      ) : (
        <div className="empty">Belum cukup orang main untuk kumpul batu.</div>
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

      <h2>🖼️ Dinding Malu{tour ? ` · ${tour.name}` : " · sepanjang zaman"}</h2>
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
