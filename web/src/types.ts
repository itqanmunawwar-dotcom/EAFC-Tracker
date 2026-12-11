export interface GoalEvent {
  m: number;
  h: number;
  a: number;
  pre?: boolean;
}

export interface Match {
  id: string;
  played_at: string;
  session_date: string;
  home_player: string | null;
  away_player: string | null;
  home_code: string | null;
  away_code: string | null;
  home_team: string | null;
  away_team: string | null;
  home_goals: number;
  away_goals: number;
  home_pens: number | null;
  away_pens: number | null;
  ended_early: boolean;
  ended_minute: number | null;
  went_to_pens: boolean;
  score_edited?: boolean;
  goals?: GoalEvent[] | null;
  live?: boolean;
}

export interface LiveRow {
  id: string;
  status: "playing" | "ended" | "idle";
  match_id: string | null;
  home_player: string | null;
  away_player: string | null;
  home_code: string | null;
  away_code: string | null;
  home_team: string | null;
  away_team: string | null;
  home_goals: number;
  away_goals: number;
  home_pens: number | null;
  away_pens: number | null;
  minute: number | null;
  paused: boolean;
  went_to_pens: boolean;
  started_at: string | null;
  updated_at: string;
  goals?: GoalEvent[] | null;
}

export interface Player {
  name: string;
  added_at: string;
  photo_url?: string | null;
}

export interface Tournament {
  id: number;
  name: string;
  players: string[];
  legs: 1 | 2;
  started_at: string;
  ended_at: string | null;
}

export type TabId = "live" | "standings" | "awards" | "rival" | "players" | "delete";

export type FilterKind =
  | "session"
  | "day"
  | "week"
  | "lastweek"
  | "7d"
  | "month"
  | "30d"
  | "range"
  | "all";

export interface FilterState {
  kind: FilterKind;
  day: string;
  month: string;
  from: string;
  to: string;
}

export interface DateRange {
  from: string | null;
  to: string | null;
  label: string;
}

export type Outcome = "W" | "D" | "L";

export interface TableRow {
  name: string;
  p: number;
  w: number;
  d: number;
  l: number;
  gf: number;
  ga: number;
  pts: number;
  gd: number;
  form: Outcome[];
  formLive?: boolean;
  teams: Record<string, number>;
  fav: string;
}

export interface MovementInfo {
  st: TableRow[];
  before: string[] | null;
  ref: Match | null;
  why: string;
}

export interface RecordTag {
  label: string;
  why: string;
}

export interface BanterCard {
  icon: string;
  title: string;
  who: string;
  stat: string | number;
  unit: string;
  detail: string;
  tone?: "hot" | "cold";
}

export interface BadutInfo {
  names: string[];
  day: string;                              // latest session date
  form?: Record<string, Outcome[]>;         // each Badut's last 5, oldest first
}

export interface FifaConfig {
  url?: string;
  key?: string;
  title?: string;
  /** Screen-share room name. Defaults to "main". */
  screenShareRoom?: string;
  /** WebRTC ICE servers. Defaults to a public STUN server; add a TURN server here for strict networks. */
  iceServers?: RTCIceServer[];
}

declare global {
  interface Window {
    FIFA_CONFIG?: FifaConfig;
  }
}
