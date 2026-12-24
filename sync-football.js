// sync-football.js
// Node 18+ yerleşik fetch kullanır, ekstra paket gerektirmez.
// Render.com + UptimeRobot uyumlu 7/24 Akıllı Dinamik Güncelleme + CANLI PUAN DURUMU

const http = require('http');
const crypto = require('crypto');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;
const GOAL_API_KEY = process.env.GOAL_API_KEY;
const PORT = process.env.PORT || 3000;

// Render'ın "No open ports detected" hatasını çözen ve UptimeRobot'un ping atacağı mini sunucu
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('FootMetrics veri motoru aktif!');
}).listen(PORT, () => {
  console.log(`🌐 Render health-check sunucusu ${PORT} portunda açıldı.`);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha1 = (obj) => crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex');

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
const DONE_STATUSES = new Set(['FINISHED', 'AWARDED', 'POSTPONED', 'CANCELLED']);

const SAFE_REQ_PER_MIN = 9;
const MIN_DELAY_MS = 7000;
const PRE_MATCH_BUFFER_MS = 5 * 60 * 1000;
const MATCH_DURATION_MS = 135 * 60 * 1000; // 2 saat 15 dk güvenlik sınırı
const FIXTURE_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 saatte bir 3 günlük fikstür güncelle

let todayMatchesCache = [];
let lastFixtureScanTime = 0;
let lastSquadSyncDate = null;
let lastFullStandingsDate = null;
let remainingMinuteQuota = 10;
const hashCache = new Map(); // leagueCode -> son puan durumu hash'i

// Football-Data API isteği (429 + Header Kilidi korumalı)
async function fetchFD(endpoint) {
  const res = await fetch(`https://api.football-data.org/v4${endpoint}`, {
    headers: { 'X-Auth-Token': FOOTBALL_DATA_KEY }
  });

  const avail = res.headers.get('x-requests-available-minute');
  if (avail !== null) {
    remainingMinuteQuota = Number(avail);
  }

  if (res.status === 429) {
    console.warn('⚠️ 429 limit uyarısı! 60 sn bekleniyor...');
    remainingMinuteQuota = 0;
    await sleep(60000);
    return null;
  }

  if (!res.ok) {
    console.error(`API Hatası (${res.status}): ${endpoint}`);
    return null;
  }

  return res.json();
}

// Supabase'e 3 günlük takvimi yaz (Restart sonrası unutulmaması için)
async function upsertUpcomingWindows(matches) {
  if (!matches.length) return;
  const rows = matches.map((m) => ({
    match_id: m.id,
    competition_code: m.competition.code,
    utc_date: m.utcDate,
    status: m.status,
    updated_at: new Date().toISOString()
  }));

  const res = await fetch(`${SUPABASE_URL}/rest/v1/upcoming_windows?on_conflict=match_id`, {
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
    console.error('upcoming_windows yazma hatası:', res.status, await res.text());
  } else {
    console.log(`✅ ${rows.length} maç upcoming_windows tablosuna kaydedildi.`);
  }
}

// Açılışta Supabase'den mevcut takvimi yükle (0 API isteği)
async function loadFixturesFromSupabase() {
  const now = Date.now();
  const minTime = new Date(now - 3 * 60 * 60 * 1000).toISOString();
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/upcoming_windows?utc_date=gte.${encodeURIComponent(minTime)}&select=match_id,competition_code,utc_date,status`,
    {
      headers: {
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`
      }
    }
  );
  if (!res.ok) return;
  const data = await res.json();
  if (Array.isArray(data) && data.length > 0) {
    todayMatchesCache = data.map((r) => ({
      id: r.match_id,
      competition: { code: r.competition_code },
      utcDate: r.utc_date,
      status: r.status
    }));
    console.log(`📥 Supabase'den ${todayMatchesCache.length} kayıtlı maç yüklendi (0 API isteği).`);
  }
}

// GOAL API Lig ID & Sezon Keşfi (Sadece açılışta 1 istek harcar)
async function logGoalApiLeaguesOnce() {
  if (!GOAL_API_KEY) {
    console.warn('⚠️ GOAL_API_KEY tanımlı değil, keşif atlandı.');
    return;
  }

  const TARGET_KEYWORDS = [
    'super lig', 'süper lig', '1. lig', '2. lig', 'turkiye', 'turkey', 'ziraat', 'super kupa',
    'europa league', 'conference league', 'nations league', 'super cup',
    'libertadores', 'club world cup',
    'saudi', 'mls', 'argentina', 'liga profesional', 'liga mx', 'j1', 'k league'
  ];

  try {
    const res = await fetch('https://api.goal-api.com/v1/leagues', {
      headers: { 'Authorization': `Bearer ${GOAL_API_KEY}` }
    });

    if (!res.ok) {
      console.error(`❌ GOAL API /leagues hatası (${res.status}):`, await res.text());
      return;
    }

    const json = await res.json();
    const list = Array.isArray(json.data) ? json.data : [];
    console.log(`\n🔎 [GOAL API] Toplam ${list.length} lig bulundu. Hedef eşleşmeler:`);
    for (const l of list) {
      const hay = `${l.name || ''} ${l.countryName || ''}`.toLowerCase();
      if (TARGET_KEYWORDS.some((kw) => hay.includes(kw))) {
        console.log(`   ID: ${l.id} | apiId: ${l.apiId} | ${l.countryName} - ${l.name} | Sezon: ${l.season}`);
      }
    }
    console.log('🔎 [GOAL API] Keşif tamamlandı.\n');
  } catch (err) {
    console.error('❌ GOAL API keşif bağlantı hatası:', err.message);
  }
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

// 4. Tek ligin puan durumunu çek + varsa canlı maç skorlarını üstüne ekle (Hash kontrollü)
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

  // Hash kontrolü: Veri değişmediyse Supabase'e gereksiz UPDATE atma
  const newHash = sha1(rows);
  if (hashCache.get(code) === newHash) {
    return;
  }

  const liveTag = appliedLive > 0 ? ` (+${appliedLive} canlı maç eklendi)` : '';
  console.log(`🔄 [${new Date().toLocaleTimeString('tr-TR')}] ${leagueName}: ${rows.length} takım çekildi${liveTag} | Kalan kota: ${remainingMinuteQuota}`);
  await upsertStandings(rows);
  hashCache.set(code, newHash);
}

// 5. Önümüzdeki 3 günü tara (UTC farkından maç kaçırmaz, sadece 1 istek)
async function scanUpcomingFixtures() {
  const now = new Date();
  const dateFrom = now.toISOString().slice(0, 10);
  const dateTo = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  console.log(`\n📅 [${dateFrom} → ${dateTo}] 3 günlük fikstür taranıyor...`);

  const data = await fetchFD(`/matches?dateFrom=${dateFrom}&dateTo=${dateTo}`);
  if (!data || !Array.isArray(data.matches)) return;

  todayMatchesCache = data.matches.filter((m) => LEAGUE_MAP[m.competition?.code]);
  lastFixtureScanTime = Date.now();
  await upsertUpcomingWindows(todayMatchesCache);

  const uniqueLeagues = [...new Set(todayMatchesCache.map((m) => m.competition.code))];
  console.log(`🎯 Önümüzdeki 3 günde maçı olan ligler (${uniqueLeagues.length}): ${uniqueLeagues.join(', ') || 'YOK'}`);
}

// 6. O an aktif (canlı / başlamasına 5 dk kalmış) ligleri bul
function getActiveLeagueCodes() {
  const now = Date.now();
  const activeSet = new Set();

  for (const m of todayMatchesCache) {
    if (DONE_STATUSES.has(m.status)) continue;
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

  // Açılışta önce Supabase'deki mevcut 3 günlük takvimi oku (restart koruması)
  await loadFixturesFromSupabase();

  // GOAL API lig ID'lerini ve güncel sezonu Render loglarına yazdır (1 istek)
  await logGoalApiLeaguesOnce();

  while (true) {
    const now = Date.now();
    const todayStr = new Date().toISOString().slice(0, 10);

    // Header Kilidi: Kalan istek 1 veya altına düştüyse 60 sn dinlen
    if (remainingMinuteQuota <= 1) {
      console.warn('🛑 [KOTA KILIDI] Kalan istek <= 1, 60 sn bekleniyor...');
      await sleep(60000);
      remainingMinuteQuota = 10;
      continue;
    }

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
      console.log(`😴 [${new Date().toLocaleTimeString('tr-TR')}] Şu an aktif/canlı maç yok. Uyku modunda (60 sn sonra kontrol edilecek)...`);
      await sleep(60 * 1000);
      continue;
    }

    // Tur başında canlı skorları tek istekte çek
    const liveMatches = await fetchLiveMatches();
    await sleep(200);

    // Aktif olan TÜM ligleri aynı anda (art arda 200ms arayla) çek
    console.log(`⚡ Aktif Lig (N=${N}): [${activeLeagues.join(', ')}] | Canlı maç: ${liveMatches.length}`);
    for (const code of activeLeagues) {
      await syncLeagueStandings(code, liveMatches);
      if (remainingMinuteQuota <= 1) break;
      await sleep(200);
    }

    // Altın Formül: Hepsini aynı anda çektikten sonra max(7, yuvarla(N * 60 / 9)) sn bekle
    const waitSeconds = Math.max(7, Math.round((N * 60) / SAFE_REQ_PER_MIN));
    console.log(`⏳ Sonraki tur ${waitSeconds} sn sonra.`);
    await sleep(waitSeconds * 1000);
  }
}

startAdaptiveSync().catch(console.error);
