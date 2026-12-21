// sync-football.js
// Node 18+ yerleşik fetch kullanır, ekstra paket gerektirmez.

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 1. Puan durumunu Supabase'e yaz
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
    console.error('Standings yazma hatası:', res.status, errText);
  } else {
    console.log(`${rows.length} takım standings tablosuna güncellendi.`);
  }
}

// 2. Oyuncuları Supabase'e yaz
async function upsertPlayers(rows) {
  if (!rows.length) return;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/players?on_conflict=api_player_id`, {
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
    console.error('Players yazma hatası:', res.status, errText);
  } else {
    console.log(`${rows.length} oyuncu players tablosuna güncellendi.`);
  }
}

// Football-Data.org (Ücretsiz plandaki tüm ligler ve turnuvalar)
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
    { code: 'BSA', name: 'Brezilya Serie A' },
    { code: 'EC', name: 'Avrupa Şampiyonası' },
    { code: 'WC', name: 'FIFA Dünya Kupası' }
  ];

  const nationalCodes = new Set(['EC', 'WC']);
  const allStandings = [];
  const playerMap = new Map(); // Aynı oyuncu (örn. CL + PL) iki kez gelmesin diye

  for (let i = 0; i < leagues.length; i++) {
    const l = leagues[i];

    // A) Puan durumu çek
    const resStandings = await fetch(`https://api.football-data.org/v4/competitions/${l.code}/standings`, {
      headers: { 'X-Auth-Token': FOOTBALL_DATA_KEY }
    });

    if (!resStandings.ok) {
      console.error(`${l.name} (${l.code}) standings hatası:`, resStandings.status);
    } else {
      const data = await resStandings.json();
      const tables = (data.standings || []).filter(s => s.type === 'TOTAL' || !s.type);
      let count = 0;
      for (const st of tables) {
        for (const row of (st.table || [])) {
          allStandings.push({
            league: l.name,
            team: row.team.name,
            group_name: st.group || null,
            played: row.playedGames,
            won: row.won,
            drawn: row.draw,
            lost: row.lost,
            gf: row.goalsFor,
            ga: row.goalsAgainst,
            gd: row.goalDifference,
            pts: row.points
          });
          count++;
        }
      }
      console.log(`${l.name}: ${count} takım çekildi.`);
    }

    await sleep(6500);

    // B) Takım kadrolarını (oyuncuları) çek
    const resTeams = await fetch(`https://api.football-data.org/v4/competitions/${l.code}/teams`, {
      headers: { 'X-Auth-Token': FOOTBALL_DATA_KEY }
    });

    if (!resTeams.ok) {
      console.error(`${l.name} (${l.code}) teams/squad hatası:`, resTeams.status);
    } else {
      const teamData = await resTeams.json();
      const teams = teamData.teams || [];
      let leaguePlayerCount = 0;

      for (const team of teams) {
        if (!Array.isArray(team.squad)) continue;
        for (const p of team.squad) {
          // Milli turnuvalar (EC/WC), mevcut bir kulüp oyuncusunun bilgisini ezmesin!
          if (nationalCodes.has(l.code) && playerMap.has(p.id)) {
            continue;
          }

          playerMap.set(p.id, {
            api_player_id: p.id,
            name: p.name,
            club_api_id: team.id,
            club_name: team.name,
            league_code: l.code,
            position: p.position || 'Bilinmiyor',
            birth_date: p.dateOfBirth || null,
            nationality: p.nationality || null,
            updated_at: new Date().toISOString()
          });
          leaguePlayerCount++;
        }
      }
      console.log(`${l.name}: ${leaguePlayerCount} oyuncu çekildi.`);
    }

    if (i < leagues.length - 1) {
      await sleep(6500);
    }
  }

  // Standings ve Players verilerini Supabase'e yaz
  await upsertStandings(allStandings);

  // Binlerce oyuncuyu tek seferde göndermek yerine 500'erli paketler halinde yaz
  const allPlayers = Array.from(playerMap.values());
  const chunkSize = 500;
  for (let i = 0; i < allPlayers.length; i += chunkSize) {
    await upsertPlayers(allPlayers.slice(i, i + chunkSize));
  }
}

syncFootballData().catch(console.error);
