-- FIFA session tracker: run once in Supabase → SQL Editor → New query → Run.
--
-- Who can do what:
--   * the standings page uses the PUBLISHABLE (anon) key: it can only READ.
--   * the tracker on the gaming PC uses the SECRET (service_role) key, which
--     bypasses row level security: only it can add or change matches.
-- There is deliberately no insert/update/delete policy, so the public key in
-- the web page can't be used to write fake results.

create table if not exists public.matches (
    id            text primary key,            -- made by the tracker
    played_at     timestamptz not null,        -- kickoff
    session_date  date not null,               -- the evening's date (day starts 06:00)
    home_player   text,                        -- null = nobody picked in the popup
    away_player   text,
    home_code     text,                        -- scoreboard code, e.g. TOT ("?" if none)
    away_code     text,
    home_team     text,                        -- full name from the menus, if seen
    away_team     text,
    home_goals    integer not null,
    away_goals    integer not null,
    ended_early   boolean not null default false,   -- quit / restarted before 90'
    ended_minute  real,
    went_to_pens  boolean not null default false,
    vs_ai         boolean not null default false,   -- unused (always false)
    restart_of    text,
    source        text not null default 'auto',
    deleted       boolean not null default false,   -- "Undo last match" in the tray
    updated_at    timestamptz not null default now()
);

-- penalty shootout score (added later: "add column if not exists" upgrades old tables)
alter table public.matches add column if not exists home_pens integer;
alter table public.matches add column if not exists away_pens integer;
-- true once someone fixed the score by hand on the page (edit_match_score)
alter table public.matches add column if not exists score_edited boolean not null default false;
-- goal timeline: [{"m": minute, "h": home goals, "a": away goals}, ...]
alter table public.matches add column if not exists goals jsonb;

create index if not exists matches_played_at on public.matches (played_at desc);

alter table public.matches enable row level security;

drop policy if exists "standings page can read" on public.matches;
create policy "standings page can read"
    on public.matches for select
    to anon, authenticated
    using (true);


-- ------------------------------------------------------------------- live ---
-- One row ('now'): the match being played right now, for the page's Live tab.
-- The tracker updates it every few seconds while a match is on (secret key);
-- anyone can read it.
create table if not exists public.live (
    id            text primary key default 'now',
    status        text not null default 'idle',   -- playing | ended | idle
    match_id      text,
    home_player   text,
    away_player   text,
    home_code     text,
    away_code     text,
    home_team     text,
    away_team     text,
    home_goals    integer not null default 0,
    away_goals    integer not null default 0,
    minute        real,                             -- clock, in game minutes
    paused        boolean not null default false,   -- board hidden: half time, pause, replay
    went_to_pens  boolean not null default false,
    home_pens     integer,
    away_pens     integer,
    started_at    timestamptz,
    updated_at    timestamptz not null default now()   -- tracker heartbeat
);
alter table public.live add column if not exists home_pens integer;
alter table public.live add column if not exists away_pens integer;
-- goal timeline: [{"m": minute, "h": home goals, "a": away goals}, ...]
alter table public.live add column if not exists goals jsonb;
alter table public.live enable row level security;
drop policy if exists "anyone can watch live" on public.live;
create policy "anyone can watch live"
    on public.live for select
    to anon, authenticated
    using (true);

-- ---------------------------------------------------------------- players ---
-- The player list (the names in the tracker's "Who's <team>?" dropdowns), and
-- admin actions. Everything that changes data needs the group PIN, which is
-- checked inside the database: the page's public key alone can't change anything.
--
--   list players    GET  /rest/v1/players?select=name,added_at&order=name   (anyone)
--   check the PIN   POST /rest/v1/rpc/check_pin       {"pin"}               -> true/false
--   add a player    POST /rest/v1/rpc/add_player      {"player_name", "pin"}
--   remove a player POST /rest/v1/rpc/remove_player   {"player_name", "pin"} -> true/false
--   rename a player POST /rest/v1/rpc/rename_player   {"from_name", "to_name", "pin"} -> matches changed
--                   (renames them in every match too; renaming to an existing
--                   name merges the two. The tracker replays player_renames on
--                   the gaming PC so its saved matches and dropdowns follow.)
--   rename history  GET  /rest/v1/player_renames?select=old_name,new_name&order=id  (anyone)
--   delete matches  POST /rest/v1/rpc/delete_matches  {"pin", "from_date", "to_date"}
--   delete a match  POST /rest/v1/rpc/delete_match    {"pin", "match_id"}  -> true/false
--   fix a score     POST /rest/v1/rpc/edit_match_score {"pin", "match_id", "home_goals", "away_goals",
--                                                       "home_pens", "away_pens"}  -> true if found
--                   (pens: both null, or both set on a level score)
--                   (session dates, both optional, inclusive)              -> rows deleted
--   tournaments     GET  /rest/v1/tournaments?select=*&order=started_at.desc  (anyone)
--   start one       POST /rest/v1/rpc/start_tournament {"pin", "tname", "player_names", "legs"}
--   end one         POST /rest/v1/rpc/end_tournament   {"pin", "tournament_id"}  -> true if it was running
--   delete one      POST /rest/v1/rpc/delete_tournament {"pin", "tournament_id"} -> true if found
--                   (a tournament is only its players and dates: the page counts the matches
--                   played between them in that time, so the tracker needs no change)

create table if not exists public.players (
    name      text primary key check (length(name) between 1 and 30),
    added_at  timestamptz not null default now(),
    photo_url text
);
alter table public.players add column if not exists photo_url text;
create unique index if not exists players_name_nocase on public.players (lower(name));

alter table public.players enable row level security;
drop policy if exists "anyone can list players" on public.players;
create policy "anyone can list players"
    on public.players for select
    to anon, authenticated
    using (true);

create table if not exists public.player_renames (
    id          bigint generated always as identity primary key,
    old_name    text not null,
    new_name    text not null,
    renamed_at  timestamptz not null default now()
);
alter table public.player_renames enable row level security;
drop policy if exists "anyone can read renames" on public.player_renames;
create policy "anyone can read renames"
    on public.player_renames for select
    to anon, authenticated
    using (true);

-- ------------------------------------------------------------ tournaments ---
-- League (round robin): every player meets every other player `legs` times. Only the
-- players and the dates are stored; the first `legs` matches between each pair,
-- played while the tournament runs, are its fixtures (worked out on the page).
create table if not exists public.tournaments (
    id          bigint generated always as identity primary key,
    name        text not null check (length(name) between 1 and 40),
    players     text[] not null,
    legs        integer not null default 1 check (legs in (1, 2)),
    started_at  timestamptz not null default now(),
    ended_at    timestamptz                    -- null = still running
);
alter table public.tournaments enable row level security;
drop policy if exists "anyone can read tournaments" on public.tournaments;
create policy "anyone can read tournaments"
    on public.tournaments for select
    to anon, authenticated
    using (true);

create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;                 -- not exposed through the API
revoke all on schema private from anon, authenticated;
create table if not exists private.settings (key text primary key, value text not null);

-- >>> CHANGE 1234 to your group's PIN (longer is safer) before the first run.
--     Running this file again keeps the PIN you already have. To change it later, run:
--       update private.settings set value = extensions.crypt('NEW PIN', extensions.gen_salt('bf'))
--        where key = 'admin_pin';
insert into private.settings (key, value)
values ('admin_pin', extensions.crypt('1234', extensions.gen_salt('bf')))
on conflict (key) do nothing;

create or replace function private.require_pin(pin text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    hashed text;
begin
    select value into hashed from private.settings where key = 'admin_pin';
    if hashed is null or extensions.crypt(coalesce(pin, ''), hashed) <> hashed then
        perform pg_sleep(1);                          -- slows down PIN guessing
        raise exception 'wrong PIN' using errcode = '28P01';
    end if;
end;
$$;
revoke all on function private.require_pin(text) from public, anon, authenticated;

create or replace function public.check_pin(pin text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform private.require_pin(pin);
    return true;
exception when sqlstate '28P01' then
    return false;
end;
$$;

drop function if exists public.add_player(text, text);
create function public.add_player(player_name text, pin text)
returns public.players
language plpgsql
security definer
set search_path = ''
as $$
declare
    clean  text := regexp_replace(btrim(coalesce(player_name, '')), '\s+', ' ', 'g');
    result public.players;
begin
    perform private.require_pin(pin);
    if length(clean) < 1 or length(clean) > 30 then
        raise exception 'name must be 1-30 characters' using errcode = '22023';
    end if;
    insert into public.players (name) values (clean) on conflict do nothing;
    select * into result from public.players where lower(name) = lower(clean);
    return result;
end;
$$;

create or replace function public.remove_player(player_name text, pin text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform private.require_pin(pin);
    delete from public.players where lower(name) = lower(btrim(coalesce(player_name, '')));
    return found;                                    -- their past matches are kept
end;
$$;

create or replace function public.rename_player(from_name text, to_name text, pin text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    old_clean text := regexp_replace(btrim(coalesce(from_name, '')), '\s+', ' ', 'g');
    new_clean text := regexp_replace(btrim(coalesce(to_name, '')), '\s+', ' ', 'g');
    existing  text;
    n integer;
    m integer;
begin
    perform private.require_pin(pin);
    if length(new_clean) < 1 or length(new_clean) > 30 then
        raise exception 'name must be 1-30 characters' using errcode = '22023';
    end if;
    if length(old_clean) < 1 or old_clean = new_clean then
        return 0;
    end if;
    select name into existing from public.players
     where lower(name) = lower(new_clean) and lower(name) <> lower(old_clean);
    if existing is not null then                     -- merge into that player
        new_clean := existing;
        delete from public.players where lower(name) = lower(old_clean);
    else
        update public.players set name = new_clean where lower(name) = lower(old_clean);
    end if;
    update public.matches set home_player = new_clean where lower(home_player) = lower(old_clean);
    get diagnostics n = row_count;
    update public.matches set away_player = new_clean where lower(away_player) = lower(old_clean);
    get diagnostics m = row_count;
    insert into public.player_renames (old_name, new_name) values (old_clean, new_clean);
    update public.tournaments t
       set players = array(select distinct case when lower(p) = lower(old_clean) then new_clean else p end
                             from unnest(t.players) p)
     where exists (select 1 from unnest(t.players) p where lower(p) = lower(old_clean));
    return n + m;
end;
$$;

create or replace function public.set_player_photo(player_name text, photo_url text, pin text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    clean text := regexp_replace(btrim(coalesce(player_name, '')), '\s+', ' ', 'g');
begin
    perform private.require_pin(pin);
    if length(clean) < 1 or length(clean) > 30 then
        raise exception 'name must be 1-30 characters' using errcode = '22023';
    end if;
    insert into public.players (name, photo_url)
    values (clean, photo_url)
    on conflict (lower(name)) do update set photo_url = excluded.photo_url;
    return true;
end;
$$;

create or replace function public.delete_matches(pin text, from_date date default null, to_date date default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    n integer;
begin
    perform private.require_pin(pin);
    delete from public.matches
     where (from_date is null or session_date >= from_date)
       and (to_date   is null or session_date <= to_date);
    get diagnostics n = row_count;
    return n;
end;
$$;

create or replace function public.edit_match_score(pin text, match_id text,
                                                   home_goals integer, away_goals integer,
                                                   home_pens integer default null, away_pens integer default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    p record;
begin
    perform private.require_pin(pin);
    select edit_match_score.home_goals as hg, edit_match_score.away_goals as ag,
           edit_match_score.home_pens as hp, edit_match_score.away_pens as ap into p;
    if p.hg is null or p.ag is null or p.hg not between 0 and 30 or p.ag not between 0 and 30 then
        raise exception 'goals must be 0-30' using errcode = '22023';
    end if;
    if (p.hp is null) <> (p.ap is null) then
        raise exception 'give both penalty scores, or neither' using errcode = '22023';
    end if;
    if p.hp is not null and (p.hg <> p.ag or p.hp = p.ap
                             or p.hp not between 0 and 30 or p.ap not between 0 and 30) then
        raise exception 'penalties need a level score and a winner' using errcode = '22023';
    end if;
    update public.matches m
       set home_goals = p.hg, away_goals = p.ag, home_pens = p.hp, away_pens = p.ap,
           went_to_pens = case when p.hp is not null then true
                               when p.hg <> p.ag then false else m.went_to_pens end,
           score_edited = true, updated_at = now()
     where m.id = edit_match_score.match_id;
    return found;
end;
$$;

create or replace function public.delete_match(pin text, match_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform private.require_pin(pin);
    delete from public.matches m where m.id = delete_match.match_id;
    return found;
end;
$$;

create or replace function public.start_tournament(pin text, tname text, player_names text[], legs integer default 1)
returns public.tournaments
language plpgsql
security definer
set search_path = ''
as $$
declare
    clean  text := regexp_replace(btrim(coalesce(tname, '')), '\s+', ' ', 'g');
    names  text[];
    result public.tournaments;
begin
    perform private.require_pin(pin);
    if exists (select 1 from public.tournaments where ended_at is null) then
        raise exception 'a tournament is already running: end it first' using errcode = '22023';
    end if;
    select array_agg(distinct regexp_replace(btrim(n), '\s+', ' ', 'g'))
      into names
      from unnest(coalesce(player_names, '{}')) n
     where length(btrim(n)) between 1 and 30;
    if coalesce(array_length(names, 1), 0) < 3 then
        raise exception 'pick at least 3 players' using errcode = '22023';
    end if;
    if coalesce(legs, 0) not in (1, 2) then
        raise exception 'legs must be 1 or 2' using errcode = '22023';
    end if;
    if length(clean) < 1 then                        -- "Season N"
        select 'Season ' || (count(*) + 1) into clean from public.tournaments;
    end if;
    insert into public.tournaments (name, players, legs)
    values (left(clean, 40), names, start_tournament.legs)
    returning * into result;
    return result;
end;
$$;

create or replace function public.end_tournament(pin text, tournament_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform private.require_pin(pin);
    update public.tournaments set ended_at = now()
     where id = end_tournament.tournament_id and ended_at is null;
    return found;
end;
$$;

create or replace function public.delete_tournament(pin text, tournament_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform private.require_pin(pin);
    delete from public.tournaments where id = delete_tournament.tournament_id;
    return found;                                    -- its matches are kept
end;
$$;

do $$
declare f text;
begin
    foreach f in array array['check_pin(text)', 'add_player(text, text)', 'remove_player(text, text)',
                             'rename_player(text, text, text)', 'set_player_photo(text, text, text)',
                             'delete_matches(text, date, date)', 'delete_match(text, text)',
                             'edit_match_score(text, text, integer, integer, integer, integer)',
                             'start_tournament(text, text, text[], integer)',
                             'end_tournament(text, bigint)', 'delete_tournament(text, bigint)'] loop
        execute format('revoke all on function public.%s from public', f);
        execute format('grant execute on function public.%s to anon, authenticated', f);
    end loop;
end $$;

delete from private.settings where key = 'players_pin';   -- old name of the PIN

-- Table access for the API. Newer Supabase projects don't open tables made in
-- SQL to the API by default, so say it explicitly. Grants decide whether a key
-- may touch a table at all; the row-level-security policies above still decide
-- what it may do: the public (anon) key can only read.
grant usage on schema public to anon, authenticated, service_role;
grant select on public.matches, public.live, public.players, public.player_renames,
    public.tournaments to anon, authenticated;
grant all on public.matches, public.live, public.players, public.player_renames,
    public.tournaments to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ------------------------------------------------------------ player photos ---
-- Public storage bucket for player profile photos uploaded from Manage Players.
insert into storage.buckets (id, name, public)
values ('player-photos', 'player-photos', true)
on conflict (id) do update set public = true;

drop policy if exists "anyone can read player photos" on storage.objects;
create policy "anyone can read player photos"
    on storage.objects for select
    to anon, authenticated
    using (bucket_id = 'player-photos');

drop policy if exists "anyone can upload player photos" on storage.objects;
create policy "anyone can upload player photos"
    on storage.objects for insert
    to anon, authenticated
    with check (bucket_id = 'player-photos');

drop policy if exists "anyone can overwrite player photos" on storage.objects;
create policy "anyone can overwrite player photos"
    on storage.objects for update
    to anon, authenticated
    using (bucket_id = 'player-photos')
    with check (bucket_id = 'player-photos');
