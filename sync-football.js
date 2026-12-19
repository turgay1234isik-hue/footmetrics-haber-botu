// sync-football.js
// Node 18+ yerleşik fetch kullanır, ekstra paket gerektirmez.

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;
const API_FOOTBALL_KEY = process.env.API_FOOTBALL_KEY;

const SEASON = 2026; // 2026/27 sezonu
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Çalıştırma modu: "node sync-football.js --live" verilirse SADECE canlı skor çeker (1 istek)
const IS_LIVE_ONLY = process.argv.includes('--live');

// Canlı skorlarda takip edilecek API-Football lig ID'leri (tek istekte filtrelenir)
const LIVE_LEAGUE_IDS = new Set([
  203, // Süper Lig
  204, // 1. Lig
  3,   // Avrupa Ligi
  848, // Konferans Ligi
  144, // Belçika Pro League
  179, // İskoçya Premiership
  218, // Avusturya Bundesliga
  207, // İsviçre Süper Ligi
  39,  // Premier League
  40,  // Championship
  140, // La Liga
  135, // Serie A
  78,  // Bundesliga
  61,  // Ligue 1
  88,  // Eredivisie
  94,  // Primeira Liga
  2,   // Şampiyonlar Ligi
  71   // Brezilya Serie A
]);

async function upsertTable(tableName, conflictCol, rows) {
  if (!rows.length) return;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${tableName}?on_conflict=${conflictCol}`, {
    method: 'POST',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'resolution=merge-duplicates'
    },
    body: JSON.stringify(rows)
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`Supabase (${tableName}) yazma hatası:`, res.status, errText);
  } else {
    console.log(`${rows.length} kayıt '${tableName}' tablosuna güncellendi.`);
  }
}

// 0. Canlı Skorlar (API-Football - TEK İSTEKTE TÜM LİGLER)
async function syncLiveScores() {
  const res = await fetch('https://v3.football.api-sports.io/fixtures?live=all', {
    headers: { 'x-apisports-key': API_FOOTBALL_KEY }
  });

  if (!res.ok) {
    console.error('Canlı skor API hatası:', res.status);
    return;
  }

  const data = await res.json();
  if (data.errors && Object.keys(data.errors).length > 0) {
    console.error('Canlı skor API hatası:', JSON.stringify(data.errors));
    return;
  }

  const fixtures = (data.response || []).filter(f => LIVE_LEAGUE_IDS.has(f.league.id));
  if (!fixtures.length) {
    console.log('Şu an takip edilen liglerde oynanan canlı maç yok.');
    return;
  }

  const rows = fixtures.map(f => ({
    fixture_id: f.fixture.id,
    league_id: f.league.id,
    league_name: f.league.name,
    home_team: f.teams.home.name,
    away_team: f.teams.away.name,
    home_goals: f.goals.home ?? 0,
    away_goals: f.goals.away ?? 0,
    status_short: f.fixture.status.short,
    elapsed: f.fixture.status.elapsed,
    updated_at: new Date().toISOString()
  }));

  await upsertTable('live_matches', 'fixture_id', rows);
}

// 1. Football-Data.org (Ücretsiz plandaki tüm ligler)
async function syncFootballData() {
  const leagues = [
    { code: 'PL', name: 'Premier League' },
    { code: 'ELC', name: 'Championship' },
    { code: 'PD', name: 'La Liga' },
    { code: 'SA', name: 'Serie A' },
    { code: 'BL1', name: 'Bundesliga' },
    { code: 'FL1', name: 'Ligue 1' },
    { code: 'DED', name: 'Eredivisie' },
    { code: 'PPL', name: 'Primeira Liga' },
    { code: 'CL', name: 'Şampiyonlar Ligi' },
    { code: 'BSA', name: 'Brezilya Serie A' }
  ];

  const allRows = [];
  for (let i = 0; i < leagues.length; i++) {
    const l = leagues[i];
    const res = await fetch(`https://api.football-data.org/v4/competitions/${l.code}/standings`, {
      headers: { 'X-Auth-Token': FOOTBALL_DATA_KEY }
    });
    if (!res.ok) {
      console.error(`${l.name} (${l.code}) hatası:`, res.status);
    } else {
      const data = await res.json();
      const table = data.standings?.[0]?.table || [];
      console.log(`${l.name}: ${table.length} takım çekildi.`);
      for (const row of table) {
        allRows.push({
          league: l.name,
          team: row.team.name,
          played: row.playedGames,
          won: row.won,
          drawn: row.draw,
          lost: row.lost,
          gf: row.goalsFor,
          ga: row.goalsAgainst,
          gd: row.goalDifference,
          pts: row.points
        });
      }
    }
    if (i < leagues.length - 1) {
      await sleep(6500);
    }
  }
  await upsertTable('standings', 'league,team', allRows);
}

// 2. API-Football (Eksik 8 lig puan durumu -> sadece 8 istek)
async function syncApiFootball() {
  const leagues = [
    { id: 203, name: 'Süper Lig' },
    { id: 204, name: '1. Lig' },
    { id: 3,   name: 'Avrupa Ligi' },
    { id: 848, name: 'Konferans Ligi' },
    { id: 144, name: 'Belçika Pro League' },
    { id: 179, name: 'İskoçya Premiership' },
    { id: 218, name: 'Avusturya Bundesliga' },
    { id: 207, name: 'İsviçre Süper Ligi' }
  ];

  const allRows = [];
  for (const l of leagues) {
    const res = await fetch(`https://v3.football.api-sports.io/standings?league=${l.id}&season=${SEASON}`, {
      headers: { 'x-apisports-key': API_FOOTBALL_KEY }
    });
    if (!res.ok) {
      console.error(`${l.name} (API-Football) hatası:`, res.status);
      continue;
    }
    const data = await res.json();
    if (data.errors && Object.keys(data.errors).length > 0) {
      console.error(`${l.name} API hatası:`, JSON.stringify(data.errors));
      continue;
    }
    const table = data.response?.[0]?.league?.standings?.[0] || [];
    console.log(`${l.name}: ${table.length} takım çekildi.`);
    for (const row of table) {
      allRows.push({
        league: l.name,
        team: row.team.name,
        played: row.all.played,
        won: row.all.win,
        drawn: row.all.draw,
        lost: row.all.lose,
        gf: row.all.goals.for,
        ga: row.all.goals.against,
        gd: row.goalsDiff,
        pts: row.points
      });
    }
    await sleep(1500);
  }
  await upsertTable('standings', 'league,team', allRows);
}

async function run() {
  if (IS_LIVE_ONLY) {
    await syncLiveScores();
  } else {
    await syncFootballData();
    await syncApiFootball();
  }
}

run().catch(console.error);
