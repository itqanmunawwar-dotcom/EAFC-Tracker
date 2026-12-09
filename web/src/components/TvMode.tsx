import { useEffect, useRef } from "react";
import type { LiveRow } from "../types";
import { STALE_S, ago, outcome } from "../lib/stats";
import { Avatar } from "./Avatar";

interface TvModeProps {
  live: LiveRow;
  onClose: () => void;
}

/** A big live score for a TV or second screen. Keeps the screen awake where the browser allows. */
export function TvMode({ live: L, onClose }: TvModeProps) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const wake = () => {
      if (document.visibilityState === "visible") nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    };
    wake();
    document.addEventListener("visibilitychange", wake);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    root.current?.focus();
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("keydown", onKey);
      lock?.release().catch(() => {});
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [onClose]);

  const min = Math.floor(L.minute || 0);
  const stale = L.status === "playing" && ago(L.updated_at) >= STALE_S;
  const state = L.status === "ended" ? "Full time"
    : stale ? "Signal lost"
    : L.went_to_pens ? "Penalties"
    : L.paused ? `Paused · ${min}'`
    : min > 90 ? `ET ${min}'` : `${min}'`;

  const side = (name: string | null, teamName: string | null, code: string | null, lead: boolean) => (
    <div className={`tv-side${lead ? " lead" : ""}`}>
      {name && <Avatar name={name} size="lg" />}
      <b>{name || "?"}</b>
      <small>{teamName || (code && code !== "?" ? code : "")}</small>
    </div>
  );

  return (
    <div className="tv" ref={root} tabIndex={-1} role="dialog" aria-label="TV mode">
      <button type="button" className="btn ghost sm tv-x" onClick={onClose}>
        ✕ Exit
      </button>
      <div className={`tv-state${L.status === "playing" && !L.paused && !stale ? " on" : ""}`}>{state}</div>
      <div className="tv-row">
        {side(L.home_player, L.home_team, L.home_code, outcome(L, "home") === "W")}
        <div className="tv-score">
          {L.home_goals}
          <span>–</span>
          {L.away_goals}
          {L.home_pens != null && L.away_pens != null && (
            <small>
              pens {L.home_pens}–{L.away_pens}
            </small>
          )}
        </div>
        {side(L.away_player, L.away_team, L.away_code, outcome(L, "away") === "W")}
      </div>
    </div>
  );
}
