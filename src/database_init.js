// Luo uuteen kantaan taulut, joita mikään muu skripti ei luo. Olemassa oleviin tauluihin ei kosketa.
//
//   users      kirjautuvat käyttäjät (add_user.sh lisää)
//   players    pelaajat (torneopal_update_players.js / torneopal_fetch_playerdata.js täyttävät)
//   standings  sarjataulukot (torneopal_standings.js täyttää)
//
// Muut taulut syntyvät automaattisesti:
//   sessions, players.player_summary   backend.js käynnistyessään
//   <vuosi>_games                      torneopal_fetch_games.js
//   match_watch                        torneopal_watch_results.js
//   stats                              database_import_stats.js
//
// Käyttö: node src/database_init.js
import dotenv from 'dotenv';
import mysql from 'mysql2/promise';

dotenv.config();

const TABLES = {
  users: `
    CREATE TABLE users (
      username VARCHAR(50) NOT NULL,
      password VARCHAR(100) NOT NULL,
      token VARCHAR(100) NOT NULL,
      valid_login DATETIME NOT NULL,
      PRIMARY KEY (username)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  players: `
    CREATE TABLE players (
      player_id VARCHAR(32) NOT NULL,
      firstname VARCHAR(100) DEFAULT NULL,
      lastname VARCHAR(100) DEFAULT NULL,
      player_data JSON DEFAULT NULL,
      birth_year INT DEFAULT NULL,
      last_updated DATETIME DEFAULT NULL,
      PRIMARY KEY (player_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  standings: `
    CREATE TABLE standings (
      category_id VARCHAR(50) DEFAULT NULL,
      season INT DEFAULT NULL,
      category_name VARCHAR(100) DEFAULT NULL,
      competition_name VARCHAR(100) DEFAULT NULL,
      data JSON DEFAULT NULL,
      UNIQUE KEY uq_category_season (category_id, season)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
};

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: process.env.DB_PORT || 3306,
  });
  try {
    for (const [name, sql] of Object.entries(TABLES)) {
      const [rows] = await conn.query(
        'SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        [name]
      );
      if (rows.length > 0) {
        console.log(`${name}: exists, not changed`);
        continue;
      }
      await conn.query(sql);
      console.log(`${name}: created`);
    }
  } finally {
    await conn.end();
  }
}

main().catch((e) => {
  console.error('Error:', e.message);
  process.exit(1);
});
