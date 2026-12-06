// Yhteiset apufunktiot yksittäisen ottelun hakuun Torneopalista ja tallennukseen kantaan.
// Käyttäjät: torneopal_fetch_results.js (iltaajo) ja torneopal_watch_results.js (tulosvahti).
import axios from 'axios';
import dotenv from 'dotenv';

dotenv.config();

export const BASE_URL = 'https://salibandy.api.torneopal.com/taso/rest/';

// Heitetään, kun Torneopal hylkää api-avaimen: kutsujan pitää lopettaa koko ajo
export class ApiKeyError extends Error {}

export function validateYear(year) {
  return /^\d{4}$/.test(String(year)) ? String(year) : null;
}

// Kauden tunnus on kauden päättymisvuosi: heinäkuusta eteenpäin pelit kuuluvat seuraavan vuoden tauluun
export function seasonYearForDate(dt) {
  return dt.month > 6 ? dt.plus({ years: 1 }).year : dt.year;
}

function processEmptyToNull(obj) {
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && typeof obj[key] === 'string' && obj[key].trim() === '') {
      obj[key] = null;
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Hakee ottelun tiedot. Palauttaa match-olion tai null, jos API ei palauttanut ottelua.
// Heittää ApiKeyError:n, jos avain hylätään; muut virheet heitetään sellaisenaan.
export async function fetchMatch(match_id) {
  const url = `${BASE_URL}getMatch?match_id=${encodeURIComponent(match_id)}&api_key=${process.env.token}&club_id=${process.env.your_club_id}`;
  // API palauttaa toisinaan vastauksen ilman match-osiota: yritä kerran uudelleen
  for (let attempt = 1; attempt <= 2; attempt++) {
    let res;
    try {
      res = await axios.get(url, { timeout: 30000 });
    } catch (e) {
      if (e.response && e.response.status === 401) throw new ApiKeyError('API key rejected by Torneopal');
      throw e;
    }
    if (res.data == 'Invalid key') throw new ApiKeyError('Invalid API key');
    if (res.data && res.data.match) {
      processEmptyToNull(res.data.match);
      return res.data.match;
    }
    console.warn(`No match data for game ${match_id} (attempt ${attempt}):`, JSON.stringify(res.data && res.data.call ? res.data.call.status : res.data).slice(0, 200));
    if (attempt < 2) await sleep(5000);
  }
  return null;
}

// Oman joukkueen (your_team_name) pelaajat ottelun kokoonpanosta
export function ownTeamPlayers(match) {
  const teamName = (process.env.your_team_name || '').toLowerCase();
  if (!teamName) return [];
  let teamId = null;
  if (match.team_A_name && match.team_A_name.toLowerCase().includes(teamName)) teamId = match.team_A_id;
  else if (match.team_B_name && match.team_B_name.toLowerCase().includes(teamName)) teamId = match.team_B_id;
  if (!teamId || !Array.isArray(match.lineups)) return [];
  return match.lineups.filter((player) => player.team_id === teamId);
}

// Tallentaa ottelun tiedot kauden pelitauluun. Palauttaa päivitettyjen rivien määrän.
export async function saveMatchData(pool, season, match) {
  if (!validateYear(season)) throw new Error(`Invalid year for table name: ${season}`);
  const [result] = await pool.query(
    `UPDATE \`${season}_games\` SET matchdata = CAST(? AS JSON) WHERE match_id = ?`,
    [JSON.stringify(match), match.match_id]
  );
  return result.affectedRows;
}
