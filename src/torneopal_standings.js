// Yhden sarjan sarjataulukon haku Torneopalista ja tallennus standings-tauluun.
// Käyttäjät: torneopal_generate_standings.js (kaikki sarjat) ja torneopal_watch_results.js (vain päättyneiden pelien sarjat).
import axios from 'axios';
import dotenv from 'dotenv';
import { BASE_URL } from './torneopal_match.js';

dotenv.config();

export async function fetchAndStoreStandings(pool, seasonYear, category) {
  try {
    const url = `${BASE_URL}getCategory?competition_id=${encodeURIComponent(category.competition_id)}&category_id=${encodeURIComponent(category.category_id)}&api_key=${process.env.token}`;
    const response = await axios.get(url, { timeout: 30000 });

    if (!response.data || !response.data.call || response.data.call.status == 'error') {
      console.error(category.category_id, category.competition_id);
      console.error(response.data && response.data.call ? response.data.call.error : response.data);
      return;
    }
    console.log(`Storing standings for ${response.data.category.category_name} (${category.category_id})`);
    const { category_name, category_id, competition_name } = response.data.category;
    await pool.query(
      `INSERT INTO standings (season, category_id, category_name, competition_name, data)
   VALUES (?, ?, ?, ?, ?)
   ON DUPLICATE KEY UPDATE
     competition_name = VALUES(competition_name),
     category_name = VALUES(category_name),
     data = VALUES(data)`,
      [seasonYear, category_id, category_name, competition_name, JSON.stringify({ groups: response.data.category.groups })]
    );
  } catch (e) {
    console.error(`Error storing standings for ${category.category_id}:`, e.message);
  }
}
