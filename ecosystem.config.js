module.exports = {
  /**
   * Application configuration section
   * http://pm2.keymetrics.io/docs/usage/application-declaration/
   */
  log_date_format: 'YYYY-MM-DD HH:mm:ss',
  apps: [
    // Main API Hosting
    {
      name: 'fball_api',
      script: 'node src/backend.js',
      env: {
        PORT: 8882,
        COMMON_VARIABLE: 'true',
      },
      instances: 1,
      watch: false,
      autorestart: true,
    },
   {

      name: 'fball_fetch_games_job',
      script: 'node src/torneopal_fetch_games.js',
      instances: 1,
      exec_mode: 'fork',
      cron_restart: '0 3 * * *',
      watch: false,
      autorestart: false,
    },
    {
      // Kaikkien sarjojen taulukot kerran viikossa (ma 04:40) varmistukseksi;
      // tulosvahti päivittää päättyneiden pelien sarjat heti pelin jälkeen
      name: 'fball_fetch_standings',
      script: 'node src/torneopal_generate_standings.js',
      instances: 1,
      exec_mode: 'fork',
      cron_restart: '40 4 * * 1',
      watch: false,
      autorestart: false,
    },
     {
      // Varmistusajo: hakee vain päivän ja edellisen viikon pelit, joilla ei vielä ole tulosta
      // (tulosvahdilta väliin jääneet). --force hakee myös jo pelatut.
      name: 'fball_todays_games',
      script: 'node src/torneopal_fetch_results.js',
      instances: 1,
      exec_mode: 'fork',
      cron_restart: '30 21 * * *',
      watch: false,
      autorestart: false,
    },
    {
      // Tulosvahti: hakee pöytäkirjan noin 1,5 h pelin alkamisen jälkeen (ks. src/torneopal_watch_results.js).
      // Kutsuu apia vain, kun jokin peli on kannan mukaan päättynyt; illan ajo jää varmistukseksi.
      name: 'fball_watch_results',
      script: 'node src/torneopal_watch_results.js',
      instances: 1,
      exec_mode: 'fork',
      cron_restart: '*/10 * * * *',
      watch: false,
      autorestart: false,
    },
    {
      // Kaikkien pelaajien tiedot kerran viikossa (su 04:30), jotta seuraa vaihtaneet
      // tai lopettaneet pelaajat päivittyvät ja last_updated pysyy ajan tasalla
      name: 'fball_update_players',
      script: 'node src/torneopal_fetch_playerdata.js',
      instances: 1,
      exec_mode: 'fork',
      cron_restart: '30 4 * * 0',
      watch: false,
      autorestart: false,
    },
 /*    {
      name: 'fball_updateStats_job',
      script: 'npm run updateStats',
      instances: 1,
      exec_mode: 'fork',
      cron_restart: '0 22 * * *',
      watch: false,
      autorestart: false,
    },*/
  ],
};
