import { useMemo, useState } from "react";
import type { BadutInfo, Match, Outcome } from "../types";
import { counts } from "../lib/stats";
import { rivalry, topRivals } from "../lib/extras";
import { Avatar } from "./Avatar";

interface RivalTabProps {
  all: Match[];
  badut: BadutInfo;
}

const flip = (r: Outcome): Outcome => (r === "W" ? "L" : r === "L" ? "W" : r);

function Form({ res }: { res: Outcome[] }) {
  return (
    <span className="form">
      {res.map((r, i) => (
        <i key={i} className={r}>
          {r}
        </i>
      ))}
    </span>
  );
}

export function RivalTab({ all, badut }: RivalTabProps) {
  const names = useMemo(
    () =>
      [...new Set(all.filter((m) => counts(m) && !m.live).flatMap((m) => [m.home_player!, m.away_player!]))]
        .sort((a, b) => a.localeCompare(b)),
    [all]
  );
  const [pick, setPick] = useState<{ a: string; b: string }>({ a: "", b: "" });

  let { a, b } = pick;
  if (!names.includes(a) || !names.includes(b) || a === b) {
    const top = topRivals(all);
    [a, b] = top && top[0] !== top[1] ? top : [names[0] || "", names[1] || ""];
  }
  const r = useMemo(() => (a && b ? rivalry(all, a, b) : null), [all, a, b]);

  if (names.length < 2 || !r) {
    return <div className="empty" style={{ marginTop: 16 }}>Belum ada musuh. Main dulu!</div>;
  }

  function choose(which: "a" | "b", v: string) {
    const next = { a, b, [which]: v };
    if (next.a === next.b) next[which === "a" ? "b" : "a"] = which === "a" ? a : b;   // same twice: swap
    setPick(next);
  }

  const side = (name: string, wins: number) => (
    <div className="lside">
      <Avatar name={name} size="lg" isBadut={badut.names.includes(name)} />
      <b>{name}</b>
      <div className="vs-wins">{wins}</div>
    </div>
  );
  const line = (x: React.ReactNode, label: string, y: React.ReactNode) => (
    <>
      <b>{x}</b>
      <span>{label}</span>
      <b>{y}</b>
    </>
  );

  return (
    <>
      <form className="filter rpick" onSubmit={(e) => e.preventDefault()} aria-label="Pick two players">
        <label className="field">
          <span>Pemain 1</span>
          <select value={a} onChange={(e) => choose("a", e.target.value)}>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Pemain 2</span>
          <select value={b} onChange={(e) => choose("b", e.target.value)}>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </form>

      <div className="livecard vs">
        <div className="lrow">
          {side(a, r.w)}
          <div className="vs-boom" aria-hidden="true">
            🥊
          </div>
          {side(b, r.l)}
        </div>
        {r.n > 0 && (
          <div className="vs-split" aria-hidden="true">
            {r.w > 0 && <i className="x" style={{ flex: r.w }} />}
            {r.d > 0 && <i className="d" style={{ flex: r.d }} />}
            {r.l > 0 && <i className="y" style={{ flex: r.l }} />}
          </div>
        )}
        <p className="vs-verdict">{r.verdict}</p>
        <p className="lfoot">
          {r.n} kali jumpa · {r.d} seri
          {r.streak ? ` · ${r.streak.who} menang ${r.streak.n} berturut` : ""}
        </p>
        {r.n > 0 && (
          <div className="vs-tale">
            {line(r.gf, "gol", r.ga)}
            {line(r.bestA ? r.bestA.join("–") : "–", "menang terbesar", r.bestB ? r.bestB.join("–") : "–")}
            {line(r.quitsA, "kali koyak", r.quitsB)}
            {line(<Form res={r.last5} />, "5 terakhir", <Form res={r.last5.map(flip)} />)}
          </div>
        )}
      </div>
    </>
  );
}
