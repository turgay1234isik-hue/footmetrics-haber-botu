// sync-football.js
// Node 18+ yerleşik fetch kullanır, ekstra paket gerektirmez.
// Render.com + UptimeRobot uyumlu 7/24 Akıllı Dinamik Güncelleme + CANLI PUAN DURUMU

const http = require('http');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;
const PORT = process.env.PORT || 3000;

// Render'ın "No open ports detected" hatasını çözen ve UptimeRobot'un ping atacağı mini sunucu
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('FootMetrics veri motoru aktif!');
}).listen(PORT, () => {
  console.log(`🌐 Render health-check sunucusu ${PORT} portunda açıldı.`);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const LEAGUES = [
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

const LEAGUE_MAP = Object.fromEntries(LEAGUES.map((l) => [l.code, l.name]));
const NATIONAL_CODES = new Set(['EC', 'WC']);

const SAFE_REQ_PER_MIN = 9;
const MIN_DELAY_MS = 7000;
const PRE_MATCH_BUFFER_MS = 5 * 60 * 1000;
const MATCH_DURATION_MS = 2.5 * 60 * 60 * 1000;
const FIXTURE_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000; // Günde 2 kez (12 saatte bir) fikstür güncelle

let todayMatchesCache = [];
let lastFixtureScanTime = 0;
let lastSquadSyncDate = null;
let lastFullStandingsDate = null;

// Football-Data API isteği (429 korumalı)
async function fetchFD(endpoint) {
  const res = await fetch(`https://api.football-data.org/v4${endpoint}`, {
    headers: { 'X-Auth-Token': FOOTBALL_DATA_KEY }
  });

  if (res.status === 429) {
    console.warn('⚠️ 429 limit uyarısı! 60 sn bekleniyor...');
    await sleep(60000);
    return null;
  }

  if (!res.ok) {
    console.error(`API Hatası (${res.status}): ${endpoint}`);
    return null;
  }

  return res.json();
}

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
    console.log(`✅ ${rows.length} takım standings tablosuna güncellendi.`);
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
    console.log(`✅ ${rows.length} oyuncu players tablosuna güncellendi.`);
  }
}

// 3. Canlı maçları çek (Tek istek - tüm ligler)
async function fetchLiveMatches() {
  const data = await fetchFD('/matches?status=IN_PLAY,PAUSED,HALFTIME');
  if (!data || !Array.isArray(data.matches)) return [];
  return data.matches.filter((m) => LEAGUE_MAP[m.competition?.code]);
}

// 4. Tek ligin puan durumunu çek + varsa canlı maç skorlarını üstüne ekle
async function syncLeagueStandings(code, liveMatches = []) {
  const leagueName = LEAGUE_MAP[code];
  if (!leagueName) return;

  const data = await fetchFD(`/competitions/${code}/standings`);
  if (!data || !Array.isArray(data.standings)) return;

  const tables = data.standings.filter((s) => s.type === 'TOTAL' || !s.type);
  const rows = [];
  const rowByTeam = new Map();

  for (const st of tables) {
    for (const row of st.table || []) {
      const entry = {
        league: leagueName,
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
      };
      rows.push(entry);
      rowByTeam.set(entry.team, entry);
    }
  }

  // Bu ligde oynanan canlı maçları tabloya yansıt
  const leagueLive = liveMatches.filter((m) => m.competition?.code === code);
  let appliedLive = 0;

  for (const m of leagueLive) {
    const homeName = m.homeTeam?.name;
    const awayName = m.awayTeam?.name;
    const homeGoals = m.score?.fullTime?.home ?? m.score?.halfTime?.home ?? 0;
    const awayGoals = m.score?.fullTime?.away ?? m.score?.halfTime?.away ?? 0;

    const homeRow = rowByTeam.get(homeName);
    const awayRow = rowByTeam.get(awayName);

    if (homeRow && awayRow && homeGoals !== null && awayGoals !== null) {
      homeRow.played += 1;
      homeRow.gf += homeGoals;
      homeRow.ga += awayGoals;
      homeRow.gd = homeRow.gf - homeRow.ga;

      awayRow.played += 1;
      awayRow.gf += awayGoals;
      awayRow.ga += homeGoals;
      awayRow.gd = awayRow.gf - awayRow.ga;

      if (homeGoals > awayGoals) {
        homeRow.won += 1;
        homeRow.pts += 3;
        awayRow.lost += 1;
      } else if (homeGoals < awayGoals) {
        awayRow.won += 1;
        awayRow.pts += 3;
        homeRow.lost += 1;
      } else {
        homeRow.drawn += 1;
        homeRow.pts += 1;
        awayRow.drawn += 1;
        awayRow.pts += 1;
      }
      appliedLive++;
    }
  }

  const liveTag = appliedLive > 0 ? ` (+${appliedLive} canlı maç eklendi)` : '';
  console.log(`🔄 [${new Date().toLocaleTimeString('tr-TR')}] ${leagueName}: ${rows.length} takım çekildi${liveTag}.`);
  await upsertStandings(rows);
}

// 5. Dün–Bugün–Yarın (3 günlük) fikstürü tara (UTC farkından maç kaçırmaz, sadece 1 istek)
async function scanUpcomingFixtures() {
  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  console.log(`\n📅 [${yesterday} → ${tomorrow}] Fikstür taranıyor...`);

  const data = await fetchFD(`/matches?dateFrom=${yesterday}&dateTo=${tomorrow}`);
  if (!data || !Array.isArray(data.matches)) return;

  todayMatchesCache = data.matches.filter((m) => LEAGUE_MAP[m.competition?.code]);
  lastFixtureScanTime = Date.now();

  const uniqueLeagues = [...new Set(todayMatchesCache.map((m) => m.competition.code))];
  console.log(`🎯 Önümüzdeki maçları olan ligler (${uniqueLeagues.length}): ${uniqueLeagues.join(', ') || 'YOK'}`);
}

// 6. O an aktif (canlı / başlamasına 5 dk kalmış) ligleri bul
function getActiveLeagueCodes() {
  const now = Date.now();
  const activeSet = new Set();

  for (const m of todayMatchesCache) {
    if (m.status === 'FINISHED' || m.status === 'POSTPONED' || m.status === 'CANCELLED') continue;
    const kickoff = new Date(m.utcDate).getTime();
    const isLive = ['IN_PLAY', 'PAUSED', 'HALFTIME'].includes(m.status);
    const inWindow = now >= kickoff - PRE_MATCH_BUFFER_MS && now <= kickoff + MATCH_DURATION_MS;
    if (isLive || inWindow) {
      activeSet.add(m.competition.code);
    }
  }

  return [...activeSet];
}

// 7. Oyuncu kadrolarını günde 1 kez güncelle
async function syncAllSquadsOnceDaily() {
  const todayStr = new Date().toISOString().slice(0, 10);
  if (lastSquadSyncDate === todayStr) return;

  console.log(`\n👥 [${todayStr}] Günlük kadro/oyuncu senkronizasyonu başlıyor...`);
  const playerMap = new Map();

  for (const l of LEAGUES) {
    const teamData = await fetchFD(`/competitions/${l.code}/teams`);
    if (teamData && Array.isArray(teamData.teams)) {
      let count = 0;
      for (const team of teamData.teams) {
        if (!Array.isArray(team.squad)) continue;
        for (const p of team.squad) {
          if (NATIONAL_CODES.has(l.code) && playerMap.has(p.id)) continue;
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
          count++;
        }
      }
      console.log(`   - ${l.name}: ${count} oyuncu.`);
    }
    await sleep(MIN_DELAY_MS);
  }

  const allPlayers = Array.from(playerMap.values());
  const chunkSize = 500;
  for (let i = 0; i < allPlayers.length; i += chunkSize) {
    await upsertPlayers(allPlayers.slice(i, i + chunkSize));
  }

  lastSquadSyncDate = todayStr;
}

// 8. Tüm liglerin puan durumunu günde 1 kez (ve açılışta) kesin olarak güncelle
async function syncAllStandingsOnceDaily() {
  const todayStr = new Date().toISOString().slice(0, 10);
  if (lastFullStandingsDate === todayStr) return;

  console.log(`\n🏆 [${new Date().toLocaleTimeString('tr-TR')}] Tüm liglerin puan durumu güncelleniyor...`);
  const liveMatches = await fetchLiveMatches();
  await sleep(MIN_DELAY_MS);

  for (const l of LEAGUES) {
    await syncLeagueStandings(l.code, liveMatches);
    await sleep(MIN_DELAY_MS);
  }
  lastFullStandingsDate = todayStr;
}

// Ana Akıllı Döngü
async function startAdaptiveSync() {
  console.log('🚀 FootMetrics Akıllı Senkronizasyon + Canlı Puan Durumu başlatıldı...');

  while (true) {
    const now = Date.now();
    const todayStr = new Date().toISOString().slice(0, 10);

    // İlk açılışta veya 12 saatte bir 3 günlük fikstürü tara
    if (lastFixtureScanTime === 0 || now - lastFixtureScanTime >= FIXTURE_REFRESH_INTERVAL_MS) {
      await scanUpcomingFixtures();
    }

    // Günde 1 kez tüm liglerin puan durumunu ve kadroları yenile
    if (lastFullStandingsDate !== todayStr) {
      await syncAllStandingsOnceDaily();
    }
    if (lastSquadSyncDate !== todayStr) {
      await syncAllSquadsOnceDaily();
    }

    const activeLeagues = getActiveLeagueCodes();
    const N = activeLeagues.length;

    if (N === 0) {
      console.log(`😴 [${new Date().toLocaleTimeString('tr-TR')}] Şu an aktif/canlı maç yok. Uyku modunda (5 dk sonra tekrar kontrol edilecek)...`);
      await sleep(5 * 60 * 1000);
      continue;
    }

    // Tur başında canlı skorları tek istekte çek
    const liveMatches = await fetchLiveMatches();
    await sleep(MIN_DELAY_MS);

    // Dinamik istek dağıtımı: dakikada maks. 9 istek
    const cycleSec = Math.max(7, Math.round((N * 60) / SAFE_REQ_PER_MIN));
    const delayMs = Math.max(MIN_DELAY_MS, Math.round((cycleSec * 1000) / N));
    console.log(`⚡ Aktif Lig (N=${N}): [${activeLeagues.join(', ')}] | Canlı maç: ${liveMatches.length} | Tur: ~${cycleSec} sn`);

    for (const code of activeLeagues) {
      await syncLeagueStandings(code, liveMatches);
      await sleep(delayMs);
    }
  }
}

startAdaptiveSync().catch(console.error);
