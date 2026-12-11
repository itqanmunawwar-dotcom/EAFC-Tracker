# FIFA Session Tracker

Tracks our daily EA FC 26 1v1 matches automatically by reading the in-game scoreboard
from the screen (never the game's memory, so it's safe with EA's anti-cheat), and shows
the standings on a web page anyone can open.

```
Gaming PC: tracker (tray app)  ──upload──▶  Supabase (database)  ◀──read──  docs/ standings page (GitHub Pages)
   saves to data/matches.db first, so nothing is lost offline
```

## How a match is recorded
**Match Preview is the source of truth** for who plays which team. The scoreboard is
only used for kickoff, the score, the clock and the end: its codes (MUN, TOT) are never
used to work out the teams.

1. **Select Teams**: never shows a popup and never names anything, because people are
   still choosing. If it settles on different teams from the last Match Preview, that
   preview is forgotten.
2. **Match Preview**: **every** time it comes up it asks "Who's Man Utd? / Who's
   Instituto?". The dropdowns are pre-filled with whoever had that team last time. Press
   **Save**: if it's skipped or left for 45 s it closes and **that match doesn't count**. It never steals focus from the game, and the
   tracker's own screenshots can't see it. When both sides pick the **same club**
   (Arsenal v Arsenal) it asks "Who's Arsenal (home)?" and "Who's Arsenal (away)?".
3. **Kickoff**: the first kickoff after Match Preview never asks: it takes the
   preview's teams (left = home) and players. **Rematch** (straight to kickoff, no
   preview) and **Restart** show a "Same players?" popup pre-filled with them: change
   and Save if someone swapped; left alone for 45 s it keeps them. An answer that
   arrives after full time never changes the finished match.
   **Fallback, the goal banner**: only when no preview was seen at all. The first goal
   banner gives the teams and asks who has each.
4. **Kickoff and the score: the banner.** The scoreboard font is too unreliable for the
   score, so the **banner** (`ENG [crest] 0 [ball] 1 [crest] MEX`) is the score:
   * the **0-0 banner** at kickoff starts the match (one read). If it was missed
     (tracker started mid-match), a scoreboard clock counting up starts it instead;
   * every **goal banner** sets the score at once (one read; it's read every second, even
     while the scoreboard is up). It never goes down; a
     jump (0-0 then 2-0) means a banner was missed and is accepted;
   * a 0-0 banner after 90' is the next kickoff (rematch): the finished match ends at once.
   **The scoreboard is the clock only** (its score is ignored). A minute is trusted only if
   it follows on from the previous trusted read (counting up at a plausible rate), or once
   3 new reads count up together (after half time). Each goal is stamped with the last
   trusted minute, so one bad read ("21'" as "81'") can't put a goal at the wrong time.
5. **End**: the **MATCH RESULTS** screen ends the match at once (its score read the same
   twice). It may **add one goal per side** that the banners missed (a late goal whose
   banner was skipped); it never lowers the score. A read that doesn't fit (3-2 read as
   "9-2") is logged and re-read; the screen still proves full time.
   Without that screen, full time is 90'+ and the scoreboard gone for 45 s (so a goal replay in
   added time doesn't end it early); if MATCH RESULTS shows up within 3 minutes after, it
   still corrects the score. Extra time and penalties
   are handled. **Penalties**: after a level game the purple shootout board (`LIV 11 ●●● /
   ARS 10 ●●●`) is read; the full-time screen only says "(PENS)", so the last score on
   that board is the result, saved once the board has been gone for 30 s. If full time
   was already saved (the penalty kick selection screen takes a while), the same match is
   updated with the pens score. **Quits (Pause > Quit Match, closing the game) and restarts count**, saved with the
   score at that moment (a team menu showing while a match is on ends it right away).
   An "oops" 0-0 restart under 10' is dropped. Every match is between two friends: there
   is no CPU / AI handling.

## Scoreboard layouts
FC 26 draws a different scoreboard per competition, so `tracker/layouts.py` has one
template per layout: Premier League, Champions League, La Liga (badges only, so teams
come from the menus; plus its added-time version with `+3` under the clock), and the generic Kick Off board. Each field is cleaned up and pasted
into one line like `TOT 2 0 BVB 27:31`, which is read with Windows' built-in OCR.
Another competition needs a new `LAYOUTS` entry: `python -m tools.calibrate shot.png`.

## Setup on the gaming PC
Needs Windows 10/11, [Python 3.10+](https://www.python.org/downloads/) (tick *Add
python.exe to PATH*) and [Git](https://git-scm.com/download/win).
```powershell
git clone https://github.com/<you>/<repo>.git fifa-tracker
cd fifa-tracker
.\setup.bat
```
`setup.bat` makes `.venv`, installs the packages, creates `config.yaml` from
`config.example.yaml` and opens it in Notepad (fill in the players and the Supabase url
+ **secret** key), then checks that PC: Windows OCR works, the screen can be captured, and
Supabase answers with the secret key (`python -m tools.check_setup` runs the same check).
Add `-Startup` to also start the tracker with Windows: `.\setup.bat -Startup`.

Then **double-click `start.bat`**. It asks once: **1** starts the tracker (also what
happens if you wait 5 seconds), **2** shares this screen right now when a match is
already on (`Ctrl+C` stops that). A green tray icon means the tracker can see the
game. Tray menu: *Today's matches*, *Undo last match*, *Share screen*, *Open data
folder*, *Quit*. *Share screen* sends this PC to the Live tab immediately, including
mid-match. The log is `data\tracker.log`. `setup.bat -Startup` starts the tracker at
login with no question (`start.bat tracker`).

In FC 26: **Settings → Display → Borderless windowed** (needed for screen capture).

**Updating** after changes are pushed: quit the tracker from the tray, then
```powershell
git pull
.\setup.bat -SkipTests
```
and start it again. `config.yaml` and `data\` (the matches database) are never touched
by git, so nothing on the PC is lost.

## Online standings (one-time setup)
### 1. Supabase (the database)
1. Create a free project at supabase.com.
2. **SQL Editor → New query**: paste `supabase/schema.sql`, **change the group PIN** in the
   `admin_pin` line (it's `1234`) and click **Run**. Run it again after any update to
   this repo's `schema.sql`; it's safe to re-run, and it keeps your PIN.
3. **Project Settings → API Keys**: you need the project **URL** and two keys:
   - the **secret** key (`sb_secret_…`, or the legacy `service_role` key) goes in
     `config.yaml` on the gaming PC under `supabase:`. It can write, so it must never be
     committed (`config.yaml` is in `.gitignore`).
   - the **publishable** key (`sb_publishable_…`, or the legacy `anon` key) goes in
     `docs/config.js`. It can only read, so it's fine to be public.
   The same SQL also creates the one-row `live` table for the Live tab. If you set
   Supabase up before the Live tab existed, run `schema.sql` again (it's safe).
4. **Clear your test matches first** (see *Starting fresh* below), otherwise they get
   uploaded too. Then restart the tracker. The log says `upload on: …`, then `uploaded N matches` after
   each match. Earlier matches still on the PC are uploaded too.

### 2. Put the code on GitHub (from the PC where you edit it)
Create an **empty** repo on github.com (no README or .gitignore), then in this folder:
```powershell
git init -b main
git add .
git status            # config.yaml, data\ and .venv\ must NOT be listed
git commit -m "FIFA tracker"
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```
GitHub Pages is free for **public** repos (private needs a paid plan). That's fine: the
secret key only lives in `config.yaml`, which `.gitignore` keeps out, and the page only
has the read-only publishable key. Anyone can see the code, sample screenshots and the
player names in `config.example.yaml`.

### 3. The page (GitHub Pages)
1. Put the Supabase URL and publishable key in `docs/config.js`, then commit and push.
2. GitHub repo → **Settings → Pages → Build and deployment**: Source *Deploy from a
   branch*, branch `main`, folder **`/docs`**. Save.
3. After a minute it's live at `https://<user>.github.io/<repo>/`. It refreshes every
   minute and has six tabs:
   - **📺 Live**: the match being played right now: players, teams, score and minute,
     updated every few seconds, with their head-to-head. A red dot on the tab means a
     match is on, and the page opens on Live by itself if you visit during a match. It
     says *Paused* while the scoreboard is hidden (half time, pause menu, replays),
     *Full time* for a minute when it ends, then *Nothing on* again, and *Signal lost* if
     the tracker goes quiet for 90 s. **📺 TV mode** fills the screen with a big score for
     a TV or second screen, and keeps it awake where the browser allows (Esc or *Exit* to leave).
   - **📊 Standings**: the table with form, head-to-head, and results. **💬 Share recap**
     writes a message for the group chat about the period on screen (champion, clown,
     worst beating, rage quits and the table, with a link to that period). Edit it, then
     *Copy* or *Share*.
   - **🏆 Awards**: the banter awards, in Malay, each with its number big on the card, then
     the **🧾 Hutang Teh Tarik** list and the **Dinding Malu** (both all time).
   - **🥊 Musuh**: pick two players for their full record against each other: wins,
     goals, biggest win each way, rage quits, the last five games and a verdict. It opens
     on the two who have played each other most.
   - **👥 Players**: every player's card with their record, the teams they used (W-D-L with
     each, all time) and their **🎖️ Lencana**. *Manage* (with the PIN) adds, renames and
     removes players and sets their photo.
   - **🗑️ Delete data**: delete matches (asks for the PIN).

   Player pictures: *Manage* → *📷 Photo* on the Players tab, or a file in `docs/photos/`
   (see the README there). The worst player of the last session wears a 🤡 until the next
   one, every result gets a line of commentary, and the Live tab celebrates goals.

   On the first two tabs, the **Period** filter picks what they cover: last session, a
   session day, this week, last week, last 7 days, a month, last 30 days, custom dates, or
   all time. The tab and period are kept in the link, so you can share it.

Standings: 3 points for a win, 1 for a draw, ranked by points, then goal difference,
then goals scored. **A level game settled on penalties counts as a win for the shootout
winner** (3 points, W in form) and a loss for the other; goals stay as played (2-2), shown
as *2 – 2 · pens 4–3*.
*Undo last match* in the tray hides the match on the page too.

**Awards** (follow the Period filter, in local Malay slang): Tengah Panas Weh
(current win streak), Sejuk Beku (current losing streak), Raja Kampung (longest win
streak), Lumur Taik (longest losing run), Pakai Tangkal Bomoh (longest unbeaten run),
Koyak Cabut Lari (rage quits), Bapak Ayam & Anak Ikan (who owns whom), Kena Belasah
Teruk (biggest beating), Kenduri Arwah (most goals in one match), Mesin Cetak Gol (most
goals per game), Gol Lubang Jamban (most conceded per game), Tembok Batu (clean sheets),
Raja Seri (draws), Setia Sampai Mampus (same team most often), and Kaki Pilih Team (best
win rate with a team). The screen doesn't show who quit, so **a rage quit is blamed on whoever was
losing** when the match was abandoned. If it was level, nobody is.

**Hutang Teh Tarik**: every session with 3+ matches has a clown (fewest points per game,
then goal difference per game, among players with 2+ games; nobody if everyone is level),
and each clown owes the group a round. The list counts every player's rounds, all time.
It can't mark a round as paid.

**Lencana** (badges, all time). Good: 🎖️ Veteran (50 games), 👑 Menang 5 berturut (5 wins
in a row), 🎰 50 gol, 🎯 5 gol satu game, 🧱 5 clean sheet, 🥅 Raja penalti (won a
shootout), 🏆 Juara 3 sesi (won 3 sessions outright). Shameful: ⚰️ Kena belasah 5 gol
(lost by 5+), 💩 Kalah 5 berturut, 🏳️ Pernah koyak (a rage quit while losing), 🤡 Badut
tetap (clown 3+ times). Tap or hover a badge to see why it was given.

### Changing the page
The page is a React app in `web/`, built into `docs/` (which GitHub Pages serves). Needs
[Node.js](https://nodejs.org/) 20+.
```powershell
cd web
npm ci            # once, and after package.json changes
npm run dev       # test it at the address it prints (uses docs/config.js)
npm run build     # writes docs/index.html and docs/assets/: commit those too
```
The new parts live in `web/src/lib/extras.ts` (Musuh, recap, Lencana, Teh Tarik) and
`web/src/components/` (`RivalTab`, `RecapButton`, `TvMode`).

## Players and deleting matches
On the page, **Players → 🔒 Manage** asks once for the group PIN (it can be remembered
on that phone). Then you can:
- **add** a player. The tracker picks it up within 5 minutes and adds it to the dropdowns
  after the names in `config.yaml`, and keeps a copy in `data/players.json` for offline use.
- **rename** a player: tap Rename, type the new name, Save. Every match they played is
  renamed too, so their record carries over. Renaming onto a name that already exists
  **merges** the two (it asks first), which fixes typos like "itqan" vs "Itqan". The
  tracker replays renames on the gaming PC within 5 minutes: its saved matches, the
  dropdowns, and even names listed in `config.yaml` follow.
- **remove** a player (tap Remove twice). Their past matches stay in the standings.
  Names that played but aren't in the list are shown with a *not in list* tag and an
  *Add to list* button.
- **delete matches**: everything, everything before a date, or between two dates. It
  shows how many matches will go before you confirm (tap twice), and this **can't be
  undone**.

### Live tab and live table
- **📺 Live** shows the score, a **goal timeline** (a bar from 0' to 90' with every goal,
  and the minute and score after each one) and tags such as *🔄 Comeback: Itqan from 2
  down* or *🍾 Bottle job: Dimas has blown a 2-goal lead*. Under it is the **all-time
  ranking**.
- While a match is on (both players picked), it **counts in the tables as it stands**:
  on the Live tab's ranking and the Standings table, marked **LIVE**, with ▲/▼ showing who
  moved because of the live score. A goal that changes who's ahead moves them within a
  few seconds; at full time the real result takes over.
- The timeline needs the `goals` column in the `live` table: **re-run
  `supabase/schema.sql`** once. Until then the tracker sends live updates without it.

### Results: filter, goal minutes, records, edit and delete
* **Filter**: the player menu next to *Results* shows only that player's matches.
* **Tap a result** to open it: the goal timeline and the minute of every goal (matches
  recorded from now on; older ones have no minutes saved).
* **Record tags**, always compared against every result ever (not just the period
  shown): 🏆 biggest win ever, ⚽ most goals ever, 🔄 biggest comeback ever and 🍾 biggest
  bottle job ever (2+ goals, from the goal minutes), ⚡ fastest goal ever, and 🥊 the biggest
  head-to-head win between those two players. Ties all get the tag; hover for details.
* **✏️ Edit** always asks for the group PIN first. Each result then has **✏️ Edit score**
  (type the right score, and penalties only for a level score; the match shows
  **✏️ fixed** and the table, head to head and awards follow at once) and **🗑️ Delete**
  (asks once more, then removes the match for good).
This needs the `score_edited` and `goals` columns and the `edit_match_score` and
`delete_match` functions: **re-run `supabase/schema.sql`** in the Supabase SQL editor
once (it's safe to re-run). Until then the tracker uploads without the goal minutes.
The fix is made online only: the gaming PC's own copy (pre-filled names, *Today's
matches* in the tray) keeps the old score, and it never re-uploads a match it has
already sent unless that match changes there.

### Starting fresh after testing
Deleting on the page removes matches online. The gaming PC keeps its own copy (used for
pre-filled names and the tray's *Today's matches*), so clear that too, with the tracker
closed:
```powershell
.\.venv\Scripts\python -m tools.clear_matches --all
```
Use `--before 2026-12-10` or `--from 2026-12-01 --to 2026-12-08` for part of it. It lists
the matches, asks you to type `yes`, and backs up the old database to
`data/matches-backup-<time>.db` first. Run it **before** connecting Supabase and the test
games never go online at all.

### The API
| What | Request (body is JSON) |
|---|---|
| List players | `GET  {url}/rest/v1/players?select=name,added_at&order=name` |
| Check the PIN | `POST {url}/rest/v1/rpc/check_pin` `{"pin": "…"}` → `true`/`false` |
| Add a player | `POST {url}/rest/v1/rpc/add_player` `{"player_name": "Arif", "pin": "…"}` |
| Rename a player | `POST {url}/rest/v1/rpc/rename_player` `{"from_name": "Arif", "to_name": "Arip", "pin": "…"}` → matches renamed |
| Rename history | `GET  {url}/rest/v1/player_renames?select=old_name,new_name&order=id` |
| Remove a player | `POST {url}/rest/v1/rpc/remove_player` `{"player_name": "Arif", "pin": "…"}` |
| Delete matches | `POST {url}/rest/v1/rpc/delete_matches` `{"pin": "…", "from_date": "2026-12-01", "to_date": "2026-12-08"}` (either date may be `null`; both `null` = everything) → number deleted |
| Delete one match | `POST {url}/rest/v1/rpc/delete_match` `{"pin": "…", "match_id": "…"}` → `true` (`false` = no such match) |
| Fix a score | `POST {url}/rest/v1/rpc/edit_match_score` `{"pin": "…", "match_id": "…", "home_goals": 3, "away_goals": 2, "home_pens": null, "away_pens": null}` → `true` (`false` = no such match). Goals 0-30; pens both `null`, or both set on a level score with a winner |

Send the publishable key in an `apikey` header. A wrong PIN is refused (after a 1 s delay).
```powershell
$h = @{ apikey = "<publishable key>" }
Invoke-RestMethod "$url/rest/v1/players?select=name&order=name" -Headers $h
Invoke-RestMethod "$url/rest/v1/rpc/add_player" -Method Post -Headers $h -ContentType application/json `
  -Body '{"player_name": "Arif", "pin": "1234"}'
```

## Checking it
```powershell
.\.venv\Scripts\python -m tools.show_matches               # what's saved on this PC (and synced or not)
.\.venv\Scripts\python -m tracker.main --perf --debug        # console log, CPU use, debug screenshots
```
**Debug screenshots** are only saved with `--debug` (never by `start.bat`): one every 15 s
while nothing on screen is recognised, into `data\debug`, keeping the newest 300
(~250 MB). Delete the folder any time.

**Testing (development PC only).** The tests, the sample screenshots and the local
stand-ins (`tests/`, `samples/`, `tools/fake_supabase.py`, `tools/replay_test.py`) are
kept out of the GitHub repo by `.gitignore`, so the gaming PC never gets them and
`setup.bat` skips the self-test there. On the PC that has them:
```powershell
.\.venv\Scripts\python -m pip install pytest
.\.venv\Scripts\python -m pytest -q                        # all tests
.\.venv\Scripts\python -m tools.replay_test samples        # what each screenshot reads as
.\.venv\Scripts\python -m tools.fake_supabase              # local stand-in for Supabase + the page
```
With `fake_supabase` running, open **`http://127.0.0.1:54321/`**: it is a complete
local test environment. The server hands the page its own settings (title *FC Nights
(local test)*, pointing at itself), so `docs/config.js` and the real Supabase are never
touched. It shows this PC's real matches, read-only (add `--demo` for made-up ones).
Score fixes, renames and deletes there only change what it shows until it restarts. Run the tracker with
**`--local`** (`.\.venv\Scripts\python -m tracker.main --local --always`) for a full
local test: matches and live updates both go to the local server, saved in
`data\local-test.db`, so your real database and Supabase are never touched (best with
`fake_supabase --demo`, which keeps uploaded matches). `--local-live` sends only live
updates there; saved matches still go to the real Supabase. Its PIN is `1234`; deleting there only hides
matches until it restarts.

Live updates add one tiny upload when something changes (kickoff, a goal, the minute,
a pause, players picked), at most every 5 s, plus one every 30 s while a match is on.
Nothing is sent between matches.

Measured cost: about 2–4% of one CPU core while in a match, nearly zero when the game
isn't running, at below-normal priority. Check it with `python -m tracker.main --perf`.
