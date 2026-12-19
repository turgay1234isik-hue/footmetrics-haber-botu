// sync-football.js
// Node 18+ yerleşik fetch kullanır, ekstra paket gerektirmez.

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;
const API_FOOTBALL_KEY = process.env.API_FOOTBALL_KEY;

const SEASON = 2026; // 2026/27 sezonu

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

// 1. Football-Data.org (5 Büyük Lig)
async function syncFootballData() {
  const leagues = [
    { code: 'PL', name: 'Premier League' },
    { code: 'PD', name: 'La Liga' },
    { code: 'SA', name: 'Serie A' },
    { code: 'BL1', name: 'Bundesliga' },
    { code: 'FL1', name: 'Ligue 1' }
  ];

  const allRows = [];
  for (const l of leagues) {
    const res = await fetch(`https://api.football-data.org/v4/competitions/${l.code}/standings`, {
      headers: { 'X-Auth-Token': FOOTBALL_DATA_KEY }
    });
    if (!res.ok) {
      console.error(`${l.name} hatası:`, res.status);
      continue;
    }
    const data = await res.json();
    const table = data.standings?.[0]?.table || [];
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
  await upsertStandings(allRows);
}

// 2. API-Football (Süper Lig = 203)
async function syncSuperLig() {
  const res = await fetch(`https://v3.football.api-sports.io/standings?league=203&season=${SEASON}`, {
    headers: { 'x-apisports-key': API_FOOTBALL_KEY }
  });
  if (!res.ok) {
    console.error('Süper Lig (API-Football) hatası:', res.status);
    return;
  }
  const data = await res.json();
  console.log('API-Football yanıtı:', JSON.stringify(data.errors || data.results));
  const table = data.response?.[0]?.league?.standings?.[0] || [];
  const rows = table.map(row => ({
    league: 'Süper Lig',
    team: row.team.name,
    played: row.all.played,
    won: row.all.win,
    drawn: row.all.draw,
    lost: row.all.lose,
    gf: row.all.goals.for,
    ga: row.all.goals.against,
    gd: row.goalsDiff,
    pts: row.points
  }));
  await upsertStandings(rows);
}

async function run() {
  await syncFootballData();
  await syncSuperLig();
}

run().catch(console.error);
