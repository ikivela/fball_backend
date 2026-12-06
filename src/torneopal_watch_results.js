// Tulosvahti: hakee ottelun pöytäkirjan pian pelin päättymisen jälkeen.
//
// pm2 ajaa skriptin 10 minuutin välein. Jokainen ajo:
//   1. Hakee kannasta (ei apista) tämän ja edellisen päivän pelit, joiden alkamisesta on kulunut
//      vähintään watch_first_check_min minuuttia ja joilla ei vielä ole tulosta (status <> 'Played').
//   2. Ohittaa pelit, joiden edellisestä tarkistuksesta ei ole kulunut vielä uusintaväliä
//      (väli kasvaa tarkistusten myötä), sekä pelit, joiden alusta on yli watch_max_min minuuttia
//      (ne jäävät iltaajon ja sen 7 päivän jälkitarkistuksen hoidettaviksi).
//   3. Hakee jäljelle jääneet pelit apista yksi kerrallaan, tauko välissä, enintään watch_max_calls kpl.
//   4. Vain juuri valmistuneille peleille: päivittää oman joukkueen pelaajat ja kyseisen sarjan sarjataulukon.
//
// Tarkistusten tila pidetään taulussa match_watch (luodaan automaattisesti).
//
// Ajo käsin: node src/torneopal_watch_results.js [--dry-run] [--now "yyyy-MM-dd HH:mm"]
import yargs from 'yargs/yargs';
import { hideBin } from 'yargs/helpers';
import dotenv from 'dotenv';
import consolestamp from 'console-stamp';
import { DateTime } from 'luxon';
import mysql from 'mysql2/promise';
import { fetchMatch, ownTeamPlayers, saveMatchData, seasonYearForDate, ApiKeyError } from './torneopal_match.js';
import { fetchAndStoreStandings } from './torneopal_standings.js';
import { updatePlayer } from './torneopal_update_players.js';

dotenv.config();
consolestamp(console, 'yyyy-mm-dd HH:MM:ss.l');
const argv = yargs(hideBin(process.argv)).boolean('dry-run').string('now').argv;

const ZONE = 'Europe/Helsinki';

function intEnv(name, fallback) {
  const value = parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// Ensimmäinen tarkistus näin monta minuuttia pelin alkamisajan jälkeen
const FIRST_CHECK_MIN = intEnv('watch_first_check_min', 85);
// Pelin seuranta lopetetaan näin monta minuuttia alkamisajan jälkeen
const MAX_WATCH_MIN = intEnv('watch_max_min', 300);
// Apikutsuja enintään näin monta yhdellä ajolla
const MAX_CALLS = intEnv('watch_max_calls', 20);
// Tauko apikutsujen välissä (ms)
const CALL_DELAY_MS = intEnv('watch_call_delay_ms', 1500);
// true = seurataan vain oman joukkueen (your_team_name) pelejä
const OWN_GAMES_ONLY = process.env.watch_only_own_games === 'true';
// Uusintaväli minuutteina n:nnen epäonnistuneen tarkistuksen jälkeen (viimeistä käytetään loppuun asti)
const RETRY_DELAYS_MIN = [15, 15, 30, 30, 60];

if (!process.env.token || !process.env.your_club_id) {
  console.error('token and your_club_id are required in .env');
  process.exit(1);
}

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT || 3306,
  waitForConnections: true,
  connectionLimit: 5,
  queueLimit: 0,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function initWatchTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS match_watch (
      match_id VARCHAR(10) PRIMARY KEY,
      check_count INT NOT NULL DEFAULT 0,
      last_checked DATETIME NOT NULL,
      done TINYINT(1) NOT NULL DEFAULT 0
    )
  `);
  // Vanhat rivit pois, ettei taulu kasva loputtomiin
  await pool.query('DELETE FROM match_watch WHERE last_checked < NOW() - INTERVAL 14 DAY');
}

async function findCandidates(now) {
  const today = now.toFormat('yyyy-MM-dd');
  const yesterday = now.minus({ days: 1 }).toFormat('yyyy-MM-dd');
  const season = seasonYearForDate(now);

  let sql = `SELECT g.match_id, g.category_id, g.competition_id,
      DATE_FORMAT(g.date, '%Y-%m-%d') AS d, TIME_FORMAT(g.time, '%H:%i') AS t,
      w.check_count, DATE_FORMAT(w.last_checked, '%Y-%m-%d %H:%i:%s') AS last_checked, w.done
    FROM \`${season}_games\` g
    LEFT JOIN match_watch w ON w.match_id = g.match_id
    WHERE g.date IN (?, ?) AND g.time IS NOT NULL
      AND (g.matchdata->>'$.status' IS NULL OR g.matchdata->>'$.status' <> 'Played')
      AND (w.done IS NULL OR w.done = 0)`;
  const params = [yesterday, today];
  if (OWN_GAMES_ONLY) {
    sql += ` AND (LOWER(g.matchdata->>'$.team_A_name') LIKE ? OR LOWER(g.matchdata->>'$.team_B_name') LIKE ?)`;
    const like = `%${(process.env.your_team_name || '').toLowerCase()}%`;
    params.push(like, like);
  }
  const [rows] = await pool.query(sql, params);

  const due = [];
  for (const row of rows) {
    const start = DateTime.fromFormat(`${row.d} ${row.t}`, 'yyyy-MM-dd HH:mm', { zone: ZONE });
    if (!start.isValid) continue;
    const sinceStart = now.diff(start, 'minutes').minutes;
    if (sinceStart < FIRST_CHECK_MIN || sinceStart > MAX_WATCH_MIN) continue;
    const checks = row.check_count || 0;
    if (checks > 0 && row.last_checked) {
      // last_checked tallennetaan Helsingin aikana (ks. markChecked)
      const last = DateTime.fromFormat(row.last_checked, 'yyyy-MM-dd HH:mm:ss', { zone: ZONE });
      const delay = RETRY_DELAYS_MIN[Math.min(checks, RETRY_DELAYS_MIN.length) - 1];
      if (now.diff(last, 'minutes').minutes < delay - 1) continue;
    }
    due.push({ ...row, season, start });
  }
  // Vanhimmat ensin: ne ovat todennäköisimmin valmiita
  due.sort((a, b) => a.start - b.start);
  return due;
}

async function markChecked(match_id, now, done) {
  // Tallennetaan Helsingin paikallisaika, jotta vertailu ei riipu kannan tai palvelimen aikavyöhykkeestä
  const ts = now.toFormat('yyyy-MM-dd HH:mm:ss');
  await pool.query(
    `INSERT INTO match_watch (match_id, check_count, last_checked, done) VALUES (?, 1, ?, ?)
     ON DUPLICATE KEY UPDATE check_count = check_count + 1, last_checked = VALUES(last_checked), done = VALUES(done)`,
    [match_id, ts, done ? 1 : 0]
  );
}

async function main() {
  if (argv._.length > 0) throw new Error(`Unknown argument(s): ${argv._.join(' ')}. Did you mean --now "yyyy-MM-dd HH:mm"?`);
  const now = argv.now
    ? DateTime.fromFormat(String(argv.now), 'yyyy-MM-dd HH:mm', { zone: ZONE })
    : DateTime.now().setZone(ZONE);
  if (!now.isValid) throw new Error(`Invalid --now value: ${argv.now}`);
  await initWatchTable();
  const candidates = await findCandidates(now);
  if (candidates.length === 0) {
    console.log('No games due for a result check');
    return;
  }
  const batch = candidates.slice(0, MAX_CALLS);
  console.log(`${candidates.length} games due, checking ${batch.length}${argv['dry-run'] ? ' (dry run)' : ''}`);
  if (argv['dry-run']) {
    batch.forEach((g) => console.log(`  ${g.match_id} ${g.d} ${g.t} checks=${g.check_count || 0}`));
    return;
  }

  const finishedCategories = new Map();
  const players = new Map();
  let apiCalls = 0;

  for (const game of batch) {
    if (apiCalls > 0) await sleep(CALL_DELAY_MS);
    apiCalls++;
    let match;
    try {
      match = await fetchMatch(game.match_id);
    } catch (e) {
      if (e instanceof ApiKeyError) throw e;
      console.error(`Error fetching game ${game.match_id}:`, e.message);
      await markChecked(game.match_id, now, false);
      continue;
    }
    if (!match) {
      await markChecked(game.match_id, now, false);
      continue;
    }
    // Tallennetaan aina: kesken olevankin pelin tilanne päivittyy kantaan
    await saveMatchData(pool, game.season, match);
    const played = match.status === 'Played';
    await markChecked(game.match_id, now, played);
    if (!played) {
      console.log(`Game ${game.match_id} not finished yet (status ${match.status})`);
      continue;
    }
    console.log(`Game ${game.match_id} finished: ${match.team_A_name} ${match.fs_A}-${match.fs_B} ${match.team_B_name}`);
    if (game.category_id && game.competition_id) {
      finishedCategories.set(`${game.competition_id}/${game.category_id}`, {
        competition_id: game.competition_id,
        category_id: game.category_id,
        season: game.season,
      });
    }
    for (const player of ownTeamPlayers(match)) players.set(player.player_id, player);
  }

  for (const player of players.values()) {
    await sleep(CALL_DELAY_MS);
    console.log(`Updating player ${player.player_name}`);
    await updatePlayer(player);
  }
  for (const category of finishedCategories.values()) {
    await sleep(CALL_DELAY_MS);
    await fetchAndStoreStandings(pool, category.season, category);
  }
  console.log(`Done: ${apiCalls} match calls, ${players.size} player updates, ${finishedCategories.size} standings updates`);
}

main()
  .catch(async (e) => {
    if (e instanceof ApiKeyError) console.error('API key rejected by Torneopal, aborting. Check the token in .env.');
    else console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
