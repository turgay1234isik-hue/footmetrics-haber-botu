// sync-football.js
// Node 18+ yerleşik fetch kullanır, ekstra paket gerektirmez.

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;
const API_FOOTBALL_KEY = process.env.API_FOOTBALL_KEY;

const SEASON = 2026; // 2026/27 sezonu

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function upsertStandings(rows) {
  if (!rows.length) return;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/standings?on_conflict=league,team`, {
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
    console.error('Supabase yazma hatası:', res.status, errText);
  } else {
    console.log(`${rows.length} takım Supabase'e güncellendi.`);
  }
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
    // Rate limit (dakikada 10 istek) yememek için bekleme
    if (i < leagues.length - 1) {
      await sleep(6500);
    }
  }
  await upsertStandings(allRows);
}

// 2. API-Football (Süper Lig, Trendyol 1. Lig, Avrupa Ligi, Konferans Ligi vb.)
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
    // API-Football ücretsiz planında anlık istek sınırına takılmamak için kısa bekleme
    await sleep(1500);
  }
  await upsertStandings(allRows);
}

async function run() {
  await syncFootballData();
  await syncApiFootball();
}

run().catch(console.error);
