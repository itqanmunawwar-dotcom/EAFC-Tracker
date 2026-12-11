import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FilterKind, FilterState, LiveRow, Match, Player, TabId, Tournament } from "./types";
import {
  fetchLiveRow,
  fetchMatches,
  fetchPlayers,
  fetchTournaments,
  getConfig,
  rpc,
  uploadPlayerPhoto,
} from "./lib/api";
import { setPlayerPhoto, syncPlayerPhotos } from "./lib/photos";
import {
  STALE_S,
  ago,
  findBadut,
  getFavourites,
  getLiveMatch,
  isLiveNow,
  team,
  timeLabel,
} from "./lib/stats";
import { AwardsTab } from "./components/AwardsTab";
import { DeleteTab } from "./components/DeleteTab";
import { GoalCheer } from "./components/GoalCheer";
import { LiveTab } from "./components/LiveTab";
import { PinLock } from "./components/PinLock";
import { PlayersTab } from "./components/PlayersTab";
import { RivalTab } from "./components/RivalTab";
import { StandingsTab } from "./components/StandingsTab";

const TABS: TabId[] = ["live", "standings", "awards", "rival", "players", "delete"];
const REFRESH_MS = 60_000;
const ALL_TIME = { from: null, to: null, label: "All time" };   // no period filter any more
const LIVE_POLL_MS = 5_000;

function readHashState(): { tab: TabId; filter: FilterState } {
  const h = new URLSearchParams(location.hash.slice(1));
  const rawTab = h.get("tab") === "banter" ? "awards" : h.get("tab");
  const tab: TabId = TABS.includes(rawTab as TabId) ? (rawTab as TabId) : "standings";
  const filter: FilterState = {
    kind: (h.get("kind") as FilterKind) || "session",
    day: h.get("day") || "",
    month: h.get("month") || "",
    from: h.get("from") || "",
    to: h.get("to") || "",
  };
  return { tab, filter };
}

function writeHashState(tab: TabId, F: FilterState) {
  const keep: Record<string, (keyof FilterState)[]> = {
    day: ["day"],
    month: ["month"],
    range: ["from", "to"],
  };
  const params: [string, string][] =
    F.kind === "session"
      ? []
      : [
          ["kind", F.kind],
          ...(keep[F.kind] || [])
            .filter((k) => F[k])
            .map((k): [string, string] => [k, F[k]]),
        ];
  const h = new URLSearchParams(params);
  if (tab !== "standings") h.set("tab", tab);
  const next = h.toString() ? "#" + h.toString() : location.pathname + location.search;
  history.replaceState(null, "", next);
}

export function App() {
  const cfg = useMemo(() => getConfig(), []);
  const shareConfig = useMemo(
    () => ({ url: cfg.api, key: cfg.key, room: cfg.screenShareRoom, iceServers: cfg.iceServers }),
    [cfg]
  );
  const initial = useMemo(() => readHashState(), []);

  const [tab, setTab] = useState<TabId>(initial.tab);
  const [filter, setFilter] = useState<FilterState>(initial.filter);
  const [all, setAll] = useState<Match[]>([]);
  const [players, setPlayers] = useState<Player[] | null>(null);
  const [tournaments, setTournaments] = useState<Tournament[]>([]);
  const [live, setLive] = useState<LiveRow | null>(null);
  const [liveErr, setLiveErr] = useState("");
  const [status, setStatus] = useState("Loading…");
  const [loadErr, setLoadErr] = useState("");

  const [pin, setPin] = useState(
    () => localStorage.getItem("fifa-pin") || sessionStorage.getItem("fifa-pin") || ""
  );
  const [editing, setEditing] = useState(false);
  const pinRef = useRef(pin);                  // the PIN right after unlocking, before a re-render
  pinRef.current = pin;
  const [lockAsked, setLockAsked] = useState(false);
  const [cheer, setCheer] = useState<{ key: string; who: string } | null>(null);

  const hashGivenRef = useRef(Boolean(location.hash));
  const prevLiveRef = useRef<LiveRow | null>(null);
  const cheeredRef = useRef("");
  const cheerTimerRef = useRef<number | null>(null);
  // Goal alert next to the title, for a goal while you're on another tab
  const [headGoal, setHeadGoal] = useState<
    { key: string; home: string; away: string; hg: number; ag: number; side: string } | null
  >(null);
  const headGoalTimerRef = useRef<number | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useEffect(() => {
    document.title = `${cfg.title} · Standings`;
  }, [cfg.title]);

  const load = useCallback(async () => {
    if (!cfg.api || !cfg.key) {
      setStatus("");
      setLoadErr("missing-config");
      return;
    }
    const playersPromise = fetchPlayers(cfg.api, cfg.key);
    const tournamentsPromise = fetchTournaments(cfg.api, cfg.key);
    try {
      const matches = await fetchMatches(cfg.api, cfg.key);
      const pl = await playersPromise;
      setAll(matches);
      setPlayers(pl);
      setTournaments(await tournamentsPromise);
      syncPlayerPhotos(pl);
      setLoadErr("");
      setStatus(`Updated ${timeLabel(new Date().toISOString())}`);
    } catch (e) {
      setStatus("Couldn't refresh");
      setLoadErr(e instanceof Error ? e.message : String(e));
    }
  }, [cfg.api, cfg.key]);

  const pollLive = useCallback(async () => {
    if (!cfg.api || !cfg.key) return;
    const before = prevLiveRef.current;
    try {
      const row = await fetchLiveRow(cfg.api, cfg.key);
      prevLiveRef.current = row;
      setLive(row);
      setLiveErr("");

      if (
        before &&
        row?.status === "playing" &&
        before.match_id === row.match_id &&
        ago(row.updated_at) < STALE_S
      ) {
        const h = row.home_goals > before.home_goals;
        const a = row.away_goals > before.away_goals;
        const key = `${row.match_id} ${row.home_goals}-${row.away_goals}`;
        if ((h || a) && key !== cheeredRef.current) {
          cheeredRef.current = key;
          const side = h && a ? "" : h ? "home" : "away";
          const who = side ? row[`${side}_player`] || team(row, side) : "";
          if (tabRef.current === "live") {
            setCheer({ key, who });
            if (cheerTimerRef.current) window.clearTimeout(cheerTimerRef.current);
            cheerTimerRef.current = window.setTimeout(() => setCheer(null), 4000);
          } else {
            setHeadGoal({
              key,
              home: row.home_player || team(row, "home"),
              away: row.away_player || team(row, "away"),
              hg: row.home_goals,
              ag: row.away_goals,
              side,
            });
            if (headGoalTimerRef.current) window.clearTimeout(headGoalTimerRef.current);
            headGoalTimerRef.current = window.setTimeout(() => setHeadGoal(null), 8000);
          }
        }
      }

      if (
        before &&
        row &&
        (before.match_id !== row.match_id || before.status !== row.status) &&
        row.status !== "playing"
      ) {
        load();
      }

      if (!hashGivenRef.current && isLiveNow(row) && tabRef.current === "standings") {
        hashGivenRef.current = true;
        setTab("live");
      }
    } catch (e) {
      setLiveErr(e instanceof Error ? e.message : String(e));
    }
  }, [cfg.api, cfg.key, load]);

  const tryRemembered = useCallback(async () => {
    if (!editing && pin && cfg.api && cfg.key) {
      const ok = await rpc<boolean>(cfg.api, cfg.key, "check_pin", { pin }).catch(() => false);
      if (ok) {
        setEditing(true);
        return true;
      }
    }
    return false;
  }, [editing, pin, cfg.api, cfg.key]);

  useEffect(() => {
    load();
    pollLive();
    if (initial.tab === "delete") tryRemembered();

    const refreshId = window.setInterval(() => {
      if (!document.hidden) load();
    }, REFRESH_MS);
    const liveId = window.setInterval(() => {
      if (!document.hidden) pollLive();          // every tab: goal alerts show by the title
    }, LIVE_POLL_MS);
    const onVis = () => {
      if (!document.hidden) load();
    };
    const onHash = () => {
      const next = readHashState();
      setTab(next.tab);
      setFilter(next.filter);
      if (next.tab === "live") pollLive();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.clearInterval(refreshId);
      window.clearInterval(liveId);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("hashchange", onHash);
    };
  }, [load, pollLive, initial.tab, tryRemembered]);

  const liveMatch = useMemo(() => getLiveMatch(live, all), [live, all]);
  const badut = useMemo(() => findBadut(all), [all]);
  const favourites = useMemo(() => getFavourites(all), [all]);

  const roster = useMemo(
    () =>
      (players?.length
        ? players.map((p) => p.name)
        : [...new Set(all.flatMap((m) => [m.home_player, m.away_player]))].filter(
            (n): n is string => Boolean(n)
          )
      ).sort((a, b) => a.localeCompare(b)),
    [players, all]
  );

  function selectTab(next: TabId) {
    if (next === tab) return;
    setTab(next);
    writeHashState(next, filter);
    if (next === "live") pollLive();
    window.scrollTo({ top: 0 });
    if (next === "delete" && !editing) tryRemembered();
  }

  async function handleUnlock(v: string, remember: boolean) {
    const ok = await rpc<boolean>(cfg.api, cfg.key, "check_pin", { pin: v });
    if (!ok) throw new Error("Wrong PIN.");
    setPin(v);
    pinRef.current = v;
    localStorage.removeItem("fifa-pin");
    sessionStorage.removeItem("fifa-pin");
    (remember ? localStorage : sessionStorage).setItem("fifa-pin", v);
    setEditing(true);
    setLockAsked(false);
  }

  const titleParts = cfg.title.split(" ");
  const titleFirst = titleParts[0];
  const titleRest = titleParts.slice(1).join(" ");

  const showPinLock =
    !editing &&
    (tab === "delete" || ((tab === "players" || tab === "standings") && lockAsked));

  return (
    <>
      <main>
        <header>
          <h1 id="title">
            {titleFirst}
            {titleRest ? <> <span>{titleRest}</span></> : null}
            {headGoal && tab !== "live" && (
              <button
                key={headGoal.key}
                type="button"
                className="headgoal"
                title="Open the Live tab"
                onClick={() => {
                  setHeadGoal(null);
                  selectTab("live");
                }}
              >
                <span className="hg-ball" aria-hidden="true">⚽</span>
                <b>GOAL!</b>
                <span className="hg-text">
                  <span className={headGoal.side === "home" ? "hg-who" : ""}>{headGoal.home}</span>{" "}
                  {headGoal.hg}–{headGoal.ag}{" "}
                  <span className={headGoal.side === "away" ? "hg-who" : ""}>{headGoal.away}</span>
                </span>
              </button>
            )}
          </h1>
          <div className="sub" id="status">
            {status}
          </div>
        </header>

        <nav className="tabs" role="tablist" aria-label="Sections">
          <button
            role="tab"
            aria-selected={tab === "live"}
            onClick={() => selectTab("live")}
          >
            📺 Live
            {isLiveNow(live) && <i className="dot" />}
          </button>
          <button
            role="tab"
            aria-selected={tab === "standings"}
            onClick={() => selectTab("standings")}
          >
            📊 Standings
          </button>
          <button
            role="tab"
            aria-selected={tab === "awards"}
            onClick={() => selectTab("awards")}
          >
            🏆 Awards
          </button>
          <button
            role="tab"
            aria-selected={tab === "rival"}
            onClick={() => selectTab("rival")}
          >
            🥊 Musuh
          </button>
          <button
            role="tab"
            aria-selected={tab === "players"}
            onClick={() => selectTab("players")}
          >
            👥 Players
          </button>
          <button
            role="tab"
            aria-selected={tab === "delete"}
            onClick={() => selectTab("delete")}
          >
            🗑️ Delete data
          </button>
        </nav>


        {loadErr === "missing-config" ? (
          <div className="error" style={{ marginTop: 16 }}>
            Not connected yet: put the Supabase <code>url</code> and <b>publishable</b>{" "}
            <code>key</code> in <code>docs/config.js</code>.
          </div>
        ) : loadErr && !all.length ? (
          <div className="error" style={{ marginTop: 16 }}>
            Couldn&apos;t load matches: {loadErr}
          </div>
        ) : (
          <>
            {tab === "live" && (
              <LiveTab live={live} liveErr={liveErr} all={all} badut={badut} share={shareConfig} tournaments={tournaments} />
            )}

            {tab === "standings" && (
              <StandingsTab
                all={all}
                periodMatches={all}
                range={ALL_TIME}
                liveMatch={liveMatch}
                favourites={favourites}
                badut={badut}
                title={cfg.title}
                editing={editing}
                onRequestEdit={() => {
                  tryRemembered().then((ok) => {
                    if (!ok) setLockAsked(true);
                  });
                }}
                onStopEdit={() => {
                  setEditing(false);
                  setLockAsked(false);
                }}
                onEditScore={async (matchId, hg, ag, hp, ap) => {
                  const ok = await rpc<boolean>(cfg.api, cfg.key, "edit_match_score", {
                    pin,
                    match_id: matchId,
                    home_goals: hg,
                    away_goals: ag,
                    home_pens: hp,
                    away_pens: ap,
                  });
                  if (!ok) throw new Error("That match isn't there any more.");
                  await load();
                }}
                onDeleteMatch={async (matchId) => {
                  const ok = await rpc<boolean>(cfg.api, cfg.key, "delete_match", {
                    pin,
                    match_id: matchId,
                  });
                  if (!ok) throw new Error("That match isn't there any more.");
                  await load();
                }}
                tournaments={tournaments}
                roster={roster}
                unlock={async (p) => {
                  if (!p) return tryRemembered();
                  await handleUnlock(p, true);
                  return true;
                }}
                onStartTournament={async (name, names, legs) => {
                  await rpc(cfg.api, cfg.key, "start_tournament", {
                    pin: pinRef.current,
                    tname: name,
                    player_names: names,
                    legs,
                  });
                  await load();
                }}
                onEndTournament={async (id) => {
                  await rpc(cfg.api, cfg.key, "end_tournament", { pin: pinRef.current, tournament_id: id });
                  await load();
                }}
                onDeleteTournament={async (id) => {
                  await rpc(cfg.api, cfg.key, "delete_tournament", { pin: pinRef.current, tournament_id: id });
                  await load();
                }}
              />
            )}

            {tab === "rival" && <RivalTab all={all} badut={badut} />}

            {tab === "awards" && (
              <AwardsTab
                all={all}
                periodMatches={all}
                range={ALL_TIME}
                badut={badut}
                tournaments={tournaments}
              />
            )}

            {showPinLock && (
              <PinLock
                tab={tab}
                onUnlock={handleUnlock}
                onCancel={() => setLockAsked(false)}
              />
            )}

            {tab === "players" && (
              <PlayersTab
                all={all}
                players={players}
                favourites={favourites}
                badut={badut}
                editing={editing}
                onToggleManage={async () => {
                  if (editing) {
                    setEditing(false);
                    setLockAsked(false);
                    return;
                  }
                  if (await tryRemembered()) return;
                  setLockAsked(true);
                }}
                onAddPlayer={async (name) => {
                  const row = await rpc<{ name: string }>(cfg.api, cfg.key, "add_player", {
                    player_name: name,
                    pin,
                  });
                  await load();
                  return row.name;
                }}
                onRenamePlayer={async (from, to) => {
                  const n = await rpc<number>(cfg.api, cfg.key, "rename_player", {
                    from_name: from,
                    to_name: to,
                    pin,
                  });
                  await load();
                  return n;
                }}
                onRemovePlayer={async (name) => {
                  await rpc(cfg.api, cfg.key, "remove_player", { player_name: name, pin });
                  await load();
                }}
                onSetPhoto={async (name, blob) => {
                  const publicUrl = await uploadPlayerPhoto(cfg.api, cfg.key, name, blob);
                  setPlayerPhoto(name, publicUrl);
                  await rpc(cfg.api, cfg.key, "set_player_photo", {
                    player_name: name,
                    photo_url: publicUrl,
                    pin,
                  });
                  await load();
                }}
              />
            )}

            {tab === "delete" && editing && (
              <DeleteTab
                all={all}
                onLock={() => setEditing(false)}
                onDeleteMatches={async (fromDate, toDate) => {
                  const n = await rpc<number>(cfg.api, cfg.key, "delete_matches", {
                    pin,
                    from_date: fromDate,
                    to_date: toDate,
                  });
                  await load();
                  return n;
                }}
              />
            )}
          </>
        )}

        <footer>
          Recorded automatically from the scoreboard and goal banners · 3 pts win, 1 draw · only
          matches played with both players picked count · a rage quit is blamed on whoever was
          losing when the match was abandoned
        </footer>
      </main>
      <GoalCheer cheer={cheer} />
    </>
  );
}
