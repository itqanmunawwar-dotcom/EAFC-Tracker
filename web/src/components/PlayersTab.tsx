import { useEffect, useMemo, useRef, useState } from "react";
import type { BadutInfo, Match, Outcome, Player } from "../types";
import { buildTeamKeys, counts, isoLocal, outcome, shortDay } from "../lib/stats";
import { lencana } from "../lib/extras";
import { getPlayerPhoto } from "../lib/photos";
import { PlayerCard, type CardTier, type PlayerCardStats } from "./PlayerCard";
import { PhotoCropModal } from "./PhotoCropModal";

interface PlayersTabProps {
  all: Match[];
  players: Player[] | null;
  favourites: Record<string, { team: string; p: number }>;
  badut: BadutInfo;
  editing: boolean;
  onToggleManage: () => void;
  onAddPlayer: (name: string) => Promise<string>;
  onRenamePlayer: (from: string, to: string) => Promise<number>;
  onRemovePlayer: (name: string) => Promise<void>;
  onSetPhoto: (name: string, blob: Blob) => Promise<void>;
}

export function PlayersTab({
  all,
  players,
  favourites,
  badut,
  editing,
  onToggleManage,
  onAddPlayer,
  onRenamePlayer,
  onRemovePlayer,
  onSetPhoto,
}: PlayersTabProps) {
  const [newName, setNewName] = useState("");
  const [msg, setMsg] = useState<{ text: string; tone?: string }>({
    text: "New names reach the tracker's dropdowns within 5 minutes.",
  });
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [armedRemove, setArmedRemove] = useState<string | null>(null);
  const [armedMerge, setArmedMerge] = useState<string | null>(null);
  const [uploadingFor, setUploadingFor] = useState<string | null>(null);
  const [cropJob, setCropJob] = useState<{ name: string; file?: File; imageUrl?: string } | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!editing) {
      setRenaming(null);
      setArmedRemove(null);
      setArmedMerge(null);
    }
  }, [editing]);

  const club = useMemo(() => buildTeamKeys(all), [all]);
  const badges = useMemo(() => lencana(all), [all]);

  const { rec, rows, getTier } = useMemo(() => {
    const recMap: Record<
      string,
      PlayerCardStats & {
        teams: Record<string, { p: number; w: number; d: number; l: number }>;
      }
    > = {};

    for (const m of [...all].reverse()) {
      if (!counts(m)) continue;
      const sides: [string, string, number, number, "home" | "away"][] = [
        [m.home_player!, club.key(m, "home"), m.home_goals, m.away_goals, "home"],
        [m.away_player!, club.key(m, "away"), m.away_goals, m.home_goals, "away"],
      ];
      for (const [me, tm, gf, ga, side] of sides) {
        const res: Outcome = outcome(m, side);
        const s = (recMap[me] ??= { p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, cs: 0, form: [], teams: {} });
        s.p++;
        s.gf += gf;
        s.ga += ga;
        if (ga === 0) s.cs++;
        s.form.push(res);
        if (res === "W") s.w++;
        else if (res === "D") s.d++;
        else s.l++;
        if (!tm) continue;
        const t = (s.teams[tm] ??= { p: 0, w: 0, d: 0, l: 0 });
        t.p++;
        if (res === "W") t.w++;
        else if (res === "D") t.d++;
        else t.l++;
      }
    }

    const listed = new Map((players || []).map((p) => [p.name.toLowerCase(), p]));
    const list = [
      ...(players || []).map((p) => ({ name: p.name, added: p.added_at, listed: true })),
      ...Object.keys(recMap)
        .filter((n) => !listed.has(n.toLowerCase()))
        .map((n) => ({ name: n, added: undefined, listed: false })),
    ].sort((a, b) => (recMap[b.name]?.p || 0) - (recMap[a.name]?.p || 0) || a.name.localeCompare(b.name));

    const ptsValues = Object.values(recMap).map((s) => s.w * 3 + s.d);
    const minPts = ptsValues.length ? Math.min(...ptsValues) : 0;
    const maxPts = ptsValues.length ? Math.max(...ptsValues) : 0;

    const getTier = (name: string): CardTier => {
      const s = recMap[name];
      if (!s || s.p === 0) return "bronze";
      const pts = s.w * 3 + s.d;
      if (pts === 0) return "bronze";
      if (maxPts === minPts) return "black";
      const ratio = (pts - minPts) / (maxPts - minPts);
      if (ratio >= 0.75) return "black";
      if (ratio >= 0.5) return "gold";
      if (ratio >= 0.25) return "silver";
      return "bronze";
    };

    return { rec: recMap, rows: list, getTier };
  }, [all, players, club]);

  function arm(setter: (v: string | null) => void, val: string) {
    setter(val);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setter(null), 4000);
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const clean = newName.trim();
    if (!clean) return;
    if ((players || []).some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
      setMsg({ text: `${clean} is already in the list.`, tone: "bad" });
      return;
    }
    setNewName("");
    setMsg({ text: `Adding ${clean}…` });
    try {
      const added = await onAddPlayer(clean);
      setMsg({
        text: `Added ${added}. It reaches the tracker's dropdowns within 5 minutes.`,
        tone: "good",
      });
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Failed to add player.", tone: "bad" });
    }
  }

  async function doRename(from: string, to: string) {
    setMsg({ text: `Renaming ${from}…` });
    try {
      const n = await onRenamePlayer(from, to);
      setRenaming(null);
      setArmedMerge(null);
      setMsg({
        text:
          `${from} is now ${to}` +
          (n ? ` (${n} match${n === 1 ? "" : "es"} updated)` : "") +
          ". The tracker picks it up within 5 minutes.",
        tone: "good",
      });
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Rename failed.", tone: "bad" });
    }
  }

  function handleRenameSubmit(e: React.FormEvent, from: string) {
    e.preventDefault();
    const to = renameVal.trim().replace(/\s+/g, " ");
    if (!to || to === from) {
      setRenaming(null);
      return;
    }
    const other = (players || []).find(
      (p) =>
        p.name.toLowerCase() === to.toLowerCase() && p.name.toLowerCase() !== from.toLowerCase()
    );
    if (other) {
      if (armedMerge === other.name) {
        doRename(from, other.name);
      } else {
        arm(setArmedMerge, other.name);
      }
      return;
    }
    doRename(from, to);
  }

  async function handleRemove(name: string) {
    if (armedRemove !== name) {
      arm(setArmedRemove, name);
      return;
    }
    setArmedRemove(null);
    setMsg({ text: `Removing ${name}…` });
    try {
      await onRemovePlayer(name);
      setMsg({
        text: `Removed ${name}. Their past matches stay in the standings.`,
        tone: "good",
      });
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "Remove failed.", tone: "bad" });
    }
  }

  function handlePhotoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const target = uploadingFor;
    e.target.value = "";
    setUploadingFor(null);
    if (!file || !target) return;
    if (!file.type.startsWith("image/")) {
      setMsg({ text: "Please choose an image file.", tone: "bad" });
      return;
    }
    setCropJob({ name: target, file });
  }

  async function handleCropSave(blob: Blob) {
    if (!cropJob) return;
    const target = cropJob.name;
    setMsg({ text: `Uploading photo for ${target}…` });
    await onSetPhoto(target, blob);
    setCropJob(null);
    setMsg({ text: `Updated photo for ${target}.`, tone: "good" });
  }

  return (
    <section id="players-sec">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={handlePhotoChange}
      />
      <div className="sec-head">
        <h2>Players</h2>
        <button className="btn ghost sm" onClick={onToggleManage}>
          {editing ? "🔓 Lock" : "🔒 Manage"}
        </button>
      </div>
      <div className="card">
        {editing && (
          <div className="adder pad">
            <form className="row" onSubmit={handleAdd} autoComplete="off">
              <input
                type="text"
                maxLength={30}
                placeholder="New player's name"
                aria-label="New player's name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
              />
              <button className="btn">Add player</button>
            </form>
            <div className={`msg ${msg.tone || ""}`}>{msg.text}</div>
          </div>
        )}
        <ul className="plist">
          {players === null && !rows.length ? (
            <li className="prow">
              <span className="sub">
                Player list not available yet (run supabase/schema.sql).
              </span>
            </li>
          ) : !rows.length ? (
            <li className="prow">
              <span className="sub">
                No players yet{editing ? "" : ": tap Manage to add some"}.
              </span>
            </li>
          ) : (
            rows.map((p) => {
              const s = rec[p.name];
              const bits = [
                s ? `${s.p} match${s.p === 1 ? "" : "es"} · ${s.w}W ${s.d}D ${s.l}L` : "no matches yet",
              ];
              if (p.added) bits.push(`added ${shortDay(isoLocal(new Date(p.added)))}`);
              const fav = favourites[p.name];

              if (editing && renaming === p.name) {
                return (
                  <li key={p.name} className="prow prow-card">
                    <PlayerCard
                      name={p.name}
                      stats={s}
                      favTeam={fav?.team}
                      isBadut={badut.names.includes(p.name)}
                      tier={getTier(p.name)}
                    />
                    <form
                      className="ren"
                      onSubmit={(e) => handleRenameSubmit(e, p.name)}
                      onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
                      autoComplete="off"
                    >
                      <input
                        type="text"
                        maxLength={30}
                        value={renameVal}
                        onChange={(e) => {
                          setRenameVal(e.target.value);
                          setArmedMerge(null);
                        }}
                        aria-label={`New name for ${p.name}`}
                        autoFocus
                        required
                      />
                      <button className={`btn sm${armedMerge ? " armed" : ""}`}>
                        {armedMerge ? `Merge into ${armedMerge}?` : "Save"}
                      </button>
                      <button
                        className="btn ghost sm"
                        type="button"
                        onClick={() => setRenaming(null)}
                      >
                        Cancel
                      </button>
                    </form>
                  </li>
                );
              }

              return (
                <li key={p.name} className={`prow prow-card ${p.listed ? "" : "extra"}`.trim()}>
                  <PlayerCard
                    name={p.name}
                    stats={s}
                    favTeam={fav?.team}
                    isBadut={badut.names.includes(p.name)}
                    tier={getTier(p.name)}
                  />
                  <div className="pinfo">
                    <b>
                      {p.name}
                      {!p.listed && players !== null && (
                        <span className="tag" title="Played, but not in the shared player list">
                          not in list
                        </span>
                      )}
                    </b>
                    <small>{bits.join(" · ")}</small>
                    {fav && (
                      <small className="fav">
                        ❤️ {fav.team} · {fav.p} game{fav.p === 1 ? "" : "s"}
                      </small>
                    )}
                    {(badges[p.name] || []).length > 0 && (
                      <div className="lencana" aria-label="Lencana">
                        {badges[p.name].map((bg) => (
                          <span
                            key={bg.label}
                            className={`lchip${bg.shame ? " shame" : ""}`}
                            title={bg.why}
                          >
                            {bg.icon} {bg.label}
                          </span>
                        ))}
                      </div>
                    )}
                    {s && (
                      <div className="teams">
                        {Object.entries(s.teams)
                          .sort((a, b) => b[1].p - a[1].p || b[1].w - a[1].w || a[0].localeCompare(b[0]))
                          .map(([tm, t]) => (
                            <span
                              key={tm}
                              className={`tchip ${t.w > t.l ? "up" : t.w < t.l ? "down" : ""}`.trim()}
                              title={`${club.label(tm)}: ${t.p} played`}
                            >
                              <b>{club.label(tm)}</b>
                              {t.w}W {t.d}D {t.l}L
                            </span>
                          ))}
                      </div>
                    )}
                  </div>
                  {editing && (
                    <span className="pact">
                      <button
                        className="btn ghost sm"
                        onClick={() => {
                          const existing = getPlayerPhoto(p.name);
                          if (existing) {
                            setCropJob({ name: p.name, imageUrl: existing });
                          } else {
                            setUploadingFor(p.name);
                            fileInputRef.current?.click();
                          }
                        }}
                      >
                        📷 Photo
                      </button>
                      <button
                        className="btn ghost sm"
                        onClick={() => {
                          setRenaming(p.name);
                          setRenameVal(p.name);
                          setArmedMerge(null);
                        }}
                      >
                        Rename
                      </button>
                      {p.listed ? (
                        <button
                          className={`btn red sm${armedRemove === p.name ? " armed" : ""}`}
                          onClick={() => handleRemove(p.name)}
                        >
                          {armedRemove === p.name ? "Tap to confirm" : "Remove"}
                        </button>
                      ) : (
                        <button
                          className="btn ghost sm"
                          onClick={async () => {
                            setMsg({ text: `Adding ${p.name}…` });
                            try {
                              const added = await onAddPlayer(p.name);
                              setMsg({
                                text: `Added ${added}. It reaches the tracker's dropdowns within 5 minutes.`,
                                tone: "good",
                              });
                            } catch (err) {
                              setMsg({
                                text: err instanceof Error ? err.message : "Failed to add player.",
                                tone: "bad",
                              });
                            }
                          }}
                        >
                          Add to list
                        </button>
                      )}
                    </span>
                  )}
                </li>
              );
            })
          )}
        </ul>
      </div>
      {cropJob && (
        <PhotoCropModal
          playerName={cropJob.name}
          file={cropJob.file}
          imageUrl={cropJob.imageUrl}
          onChangePhoto={() => {
            setUploadingFor(cropJob.name);
            fileInputRef.current?.click();
          }}
          onCancel={() => setCropJob(null)}
          onSave={handleCropSave}
        />
      )}
    </section>
  );
}
