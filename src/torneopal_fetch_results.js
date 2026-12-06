import yargs from 'yargs/yargs';
import { hideBin } from 'yargs/helpers';
import dotenv from 'dotenv';
import consolestamp from 'console-stamp';
import { updatePlayer } from './torneopal_update_players.js';
import { DateTime } from 'luxon';
import mysql from 'mysql2/promise';
import { fetchMatch, ownTeamPlayers, saveMatchData, seasonYearForDate, ApiKeyError } from './torneopal_match.js';

dotenv.config();
consolestamp(console, 'yyyy-mm-dd HH:MM:ss.l');
// Käyttö: node src/torneopal_fetch_results.js [--from_date yyyy-MM-dd] [--force]
const argv = yargs(hideBin(process.argv)).boolean('force').argv

let globalTeamPlayers = [];

// Define the MySQL connection pool
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  port: process.env.DB_PORT || 3306,
  waitForConnections: true,
  connectionLimit: 10,
  maxIdle: 10, // max idle connections, the default value is the same as `connectionLimit`
  idleTimeout: 60000, // idle connections timeout, in milliseconds, the default value 60000
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0
});

// Validate and sanitize environment variables
function getEnvVar(name, fallback = null, validator = null) {
  let value = process.env[name];
  if (validator && value && !validator(value)) {
    console.error(`Invalid value for environment variable ${name}: ${value}`);
    process.exit(1);
  }
  return value || fallback;
}

// Remove default secrets for production safety
var token = getEnvVar('token', null);
if (!token) {
  console.error('API token is required. Set the token environment variable.');
  process.exit(1);
}
var club_id = getEnvVar('your_club_id', null);
if (!club_id) {
  console.error('Club ID is required. Set the club_id environment variable.');
  process.exit(1);
}

async function saveGames(game, season) {
  const match_id = game.match_id;
  try {
    const match = await fetchMatch(match_id);
    if (!match) {
      console.error(`Skipping game ${match_id}: no match data from API`);
      return;
    }
    console.log(`Processing game ${match.match_id}: ${match.team_A_name} vs ${match.team_B_name}`);
    const players = ownTeamPlayers(match);
    if (players.length > 0) {
      // lisätään pelaajat globaaliin listaan ilman duplikaatteja
      players.forEach(player => {
        if (!globalTeamPlayers.some(p => p.player_id === player.player_id)) {
          globalTeamPlayers.push(player);
        }
      });
      console.log(`Found ${players.length} ${process.env.your_team_name} players in game ${match.match_id}`);
    } else {
      console.log(`${process.env.your_team_name} team not found in game ${match.match_id}`);
    }
    if (await saveMatchData(pool, season, match) > 0) console.log("Game", match.match_id, "saved to database");
  } catch (e) {
    if (e instanceof ApiKeyError) {
      console.error('API key rejected by Torneopal, aborting run. Check the token in .env.');
      await pool.end();
      process.exit(1);
    }
    const body = e.response ? JSON.stringify(e.response.data).slice(0, 300) : '';
    console.error(`Error fetching game ${match_id}:`, e.message, body);
  }
}

// Montako päivää taaksepäin haetaan uudelleen ottelut, jotka ovat kannassa vielä pelaamattomina
// (pöytäkirja voi valmistua vasta illan ajon jälkeen)
const RECHECK_DAYS = 7;

async function fetchStatsDB(from_date) {

  // validate year from yyy-MM-DD format
  if (!from_date || !DateTime.fromFormat(from_date, 'yyyy-MM-dd').isValid) {
    console.error(`Invalid date format for from_date: ${from_date}. Expected format is yyyy-MM-dd.`);
    process.exit(1);
  }
  console.log(from_date);
  from_date = DateTime.fromFormat(from_date, 'yyyy-MM-dd');
  const db_year = seasonYearForDate(from_date);
  console.log("Fetching games for date:", from_date.toFormat('yyyy-MM-dd'), "from db_year", db_year);
  const connection = await pool.getConnection();
  const tablename = `\`${db_year}_games\``;

  // Päivän ja edellisten RECHECK_DAYS päivän ottelut, joilla ei vielä ole tulosta.
  // Tulosvahdin (torneopal_watch_results.js) jo hakemia pelejä ei haeta uudelleen;
  // --force hakee myös päivän jo pelatut ottelut (esim. korjattu pöytäkirja).
  const notPlayed = `(matchdata->>'$.status' IS NULL OR matchdata->>'$.status' <> 'Played')`;
  let sql = argv.force
    ? `SELECT match_id, date FROM ${tablename} WHERE date = ? OR (date >= ? AND date < ? AND ${notPlayed})`
    : `SELECT match_id, date FROM ${tablename} WHERE date <= ? AND date >= ? AND ${notPlayed}`;
  let games = [];
  try {
    const day = from_date.toFormat('yyyy-MM-dd');
    const recheckFrom = from_date.minus({ days: RECHECK_DAYS }).toFormat('yyyy-MM-dd');
    const params = argv.force ? [day, recheckFrom, day] : [day, recheckFrom];
    const [rows, fields] = await pool.query(sql, params);
    // Lajittelu tehdään täällä: ORDER BY isojen JSON-rivien kanssa ylittää kannan sort-muistin
    games = rows.sort((a, b) => new Date(a.date) - new Date(b.date));
    console.log("Found %s games", games.length);
  } catch (e) {
    console.error(e);
  }
  pool.releaseConnection(connection);
  for (const game of games) {
    await saveGames(game, db_year);
  }
  for (const player of globalTeamPlayers) {
    console.log(`Updating player ${player.player_name}`);
    await updatePlayer(player);
  }
  if (globalTeamPlayers.length == 0) {
    console.log("No team players found in today's games.");
  } else {
    console.log(`Total unique ${process.env.your_team_name} players found: ${globalTeamPlayers.length}`);
  }
  // Close the pool
  await pool.end();

}

async function fetchTodaysResults(from_date) {
  // from_date can be undefined or a string
  let date;
  if (!from_date) {
    console.log("No from_date provided, using today's date");
    date = DateTime.now().toFormat('yyyy-MM-dd');
    console.log("Today:", date);
  } else {
    date = from_date;
    console.log("From date:", date);
  }
  await fetchStatsDB(date);
}

fetchTodaysResults(argv.from_date).catch((error) => {
  console.error(error);
}).then(() => {
  process.exit(0);
});

