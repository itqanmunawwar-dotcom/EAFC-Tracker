import { useRef, useState } from "react";
import type { Match } from "../types";
import { addDays, dayLabel, inRange, span } from "../lib/stats";

interface DeleteTabProps {
  all: Match[];
  onLock: () => void;
  onDeleteMatches: (fromDate: string | null, toDate: string | null) => Promise<number>;
}

type DelKind = "all" | "before" | "range";

export function DeleteTab({ all, onLock, onDeleteMatches }: DeleteTabProps) {
  const [kind, setKind] = useState<DelKind>("all");
  const [beforeDate, setBeforeDate] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [armed, setArmed] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tone?: string }>({ text: "" });
  const timerRef = useRef<number | null>(null);

  const spec = (() => {
    if (kind === "all") {
      return { from_date: null, to_date: null, ok: true, cmd: "--all", what: "every match" };
    }
    if (kind === "before") {
      return {
        from_date: null,
        to_date: beforeDate ? addDays(beforeDate, -1) : null,
        ok: Boolean(beforeDate),
        cmd: `--before ${beforeDate || "YYYY-MM-DD"}`,
        what: beforeDate ? `every match before ${dayLabel(beforeDate)}` : "",
      };
    }
    return {
      from_date: fromDate || null,
      to_date: toDate || null,
      ok: Boolean(fromDate && toDate && fromDate <= toDate),
      cmd: `--from ${fromDate || "YYYY-MM-DD"} --to ${toDate || "YYYY-MM-DD"}`,
      what: fromDate && toDate ? `matches from ${span(fromDate, toDate)}` : "",
    };
  })();

  const count = spec.ok
    ? all.filter((m) => inRange(m, { from: spec.from_date, to: spec.to_date })).length
    : 0;

  async function handleDelete() {
    if (!armed) {
      setArmed(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setArmed(false), 4000);
      return;
    }
    setArmed(false);
    setMsg({ text: "Deleting…" });
    try {
      const n = await onDeleteMatches(spec.from_date, spec.to_date);
      setMsg({ text: `Deleted ${n} match${n === 1 ? "" : "es"}.`, tone: "good" });
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Delete failed.", tone: "bad" });
    }
  }

  return (
    <section id="danger-zone">
      <div className="sec-head">
        <h2>Delete matches</h2>
        <button className="btn ghost sm" onClick={onLock}>
          🔓 Lock
        </button>
      </div>
      <div className="card pad danger">
        <p>Wipe test games before you start tracking for real. Deleted matches are gone for good.</p>
        <div className="seg" role="radiogroup" aria-label="What to delete">
          {(
            [
              ["all", "Everything"],
              ["before", "Before a date"],
              ["range", "Between dates"],
            ] as const
          ).map(([val, label]) => (
            <label key={val}>
              <input
                type="radio"
                name="del"
                value={val}
                checked={kind === val}
                onChange={() => {
                  setKind(val);
                  setArmed(false);
                }}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        {kind === "before" && (
          <div className="row" style={{ marginTop: 12 }}>
            <label className="field">
              <span>Delete everything before</span>
              <input
                type="date"
                value={beforeDate}
                onChange={(e) => {
                  setBeforeDate(e.target.value);
                  setArmed(false);
                }}
              />
            </label>
          </div>
        )}

        {kind === "range" && (
          <div className="row" style={{ marginTop: 12 }}>
            <label className="field">
              <span>From</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setArmed(false);
                }}
              />
            </label>
            <label className="field">
              <span>To</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setArmed(false);
                }}
              />
            </label>
          </div>
        )}

        <div className="del-sum">
          {!spec.ok ? (
            "Pick the date(s) first."
          ) : count ? (
            <>
              This deletes{" "}
              <b>
                {count} match{count === 1 ? "" : "es"}
              </b>{" "}
              ({spec.what}) from the standings.
            </>
          ) : (
            "No matches in that period."
          )}
        </div>

        <button
          className={`btn red solid${armed ? " armed" : ""}`}
          disabled={!spec.ok || !count}
          onClick={handleDelete}
        >
          {armed
            ? "Tap again: this can't be undone"
            : count
              ? `Delete ${count} match${count === 1 ? "" : "es"}`
              : "Delete"}
        </button>

        <div className={`msg ${msg.tone || ""}`} style={{ marginTop: 8 }}>
          {msg.text}
        </div>

        <p style={{ margin: "14px 0 0" }}>
          This deletes them online. To also clear them from the gaming PC (pre-filled names, the
          tray&apos;s <i>Today&apos;s matches</i>), run this there with the tracker closed:
          <code className="cmd">{`.\\.venv\\Scripts\\python -m tools.clear_matches ${spec.cmd}`}</code>
        </p>
      </div>
    </section>
  );
}
