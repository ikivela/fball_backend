# fball_backend
Simple backend for serving floorball games for your own team.

## Prerequisites

- Node.js 22 or newer (the Docker image uses `node:22-slim`)
- MySQL database
- Torneopal API key

## Usage

1. `git clone https://github.com/ikivela/fball_backend`
2. `cd fball_backend`
3. `mkdir data`
4. `npm install`
5. `cp .env.example .env` and fill in the database settings, API `token`, club and season
6. `node src/database_init.js` to create the `users`, `players` and `standings` tables (existing tables are left as they are; the other tables are created automatically by the scripts that use them)
7. `node src/torneopal_fetch_games.js --all` to fetch the season's games into the database
8. `./add_user.sh` to add a login user
9. `pm2 start ecosystem.config.js` to start the API and the scheduled jobs (or only the API: `node src/backend.js`)

Docker: `docker compose up -d` runs the same pm2 setup with the settings from `.env`.

## Scheduled jobs

The jobs are defined in `ecosystem.config.js` and run by pm2 (`cron_restart`). Times are server local time.

| pm2 name | Script | Schedule | Purpose |
|---|---|---|---|
| `fball_api` | `src/backend.js` | always on | The API |
| `fball_fetch_games_job` | `src/torneopal_fetch_games.js` | daily 03:00 | Fixture list and start times; removes postponed games |
| `fball_watch_results` | `src/torneopal_watch_results.js` | every 10 min | Result watcher, see below |
| `fball_todays_games` | `src/torneopal_fetch_results.js` | daily 21:30 | Backup: games from today and the past 7 days that still have no result |
| `fball_fetch_standings` | `src/torneopal_generate_standings.js` | Mon 04:40 | Backup: standings of all categories |
| `fball_update_players` | `src/torneopal_fetch_playerdata.js` | Sun 04:30 | All players' data |

Restarting a scheduled job runs it once right away. Restart only the job you changed, not the whole file:

```
pm2 delete fball_fetch_standings
pm2 start ecosystem.config.js --only fball_fetch_standings
pm2 save
```

## Result watcher

`src/torneopal_watch_results.js` fetches a game's result shortly after the game ends, without loading the Torneopal API more than the evening run does.

Each run:

1. Picks from the database, without calling the API, games from today and yesterday that started at least 85 minutes ago and have no result yet (status other than `Played`).
2. Skips games checked too recently. If the result is not ready, the game is checked again after 15, 15, 30, 30 and then every 60 minutes. Watching stops 5 hours after the start time; the evening run handles anything left.
3. Fetches the remaining games one at a time with a 1.5 s pause, at most 20 per run.
4. For games that just finished, updates the own team's players and that category's standings.

Check state is kept in the `match_watch` table, which is created automatically. Rows older than 14 days are deleted.

### Start

```
pm2 start ecosystem.config.js --only fball_watch_results
pm2 save
pm2 logs fball_watch_results
```

### Run manually

```
node src/torneopal_watch_results.js --dry-run --now "2026-12-19 16:30"
```

- `--dry-run` lists the games that are due, without calling the API or saving results. It still creates the `match_watch` table if missing and deletes its rows older than 14 days.
- `--now "yyyy-MM-dd HH:mm"` simulates the given time (Europe/Helsinki).

To refetch a day's results, including games that already have a result (for example a corrected match report):

```
node src/torneopal_fetch_results.js --from_date 2026-11-29 --force
```

### Settings (.env, optional)

| Variable | Default | Meaning |
|---|---|---|
| `watch_first_check_min` | 85 | First check this many minutes after the start time |
| `watch_max_min` | 300 | Stop watching this many minutes after the start time |
| `watch_max_calls` | 20 | Max match API calls per run |
| `watch_call_delay_ms` | 1500 | Pause between API calls |
| `watch_only_own_games` | false | `true` = watch only games of `your_team_name` |
