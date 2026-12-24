// sync-football.js
// Node 22/24 yerleşik fetch + WebSocket kullanır, ekstra paket gerektirmez.
// Render.com + UptimeRobot uyumlu 7/24 Akıllı Dinamik Güncelleme
// Football-Data (12 Büyük Lig) + GOAL API (Süper Lig, UEL, UECL, Dünya Ligleri + Token'lı WebSocket Canlı Gol Tetikleyici)

const http = require('http');
const crypto = require('crypto');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;
const GOAL_API_KEY = process.env.GOAL_API_KEY;
const PORT = process.env.PORT || 3000;

// Render health-check sunucusu
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('FootMetrics veri motoru aktif!');
}).listen(PORT, () => {
  console.log(`🌐 Render health-check sunucusu ${PORT} portunda açıldı.`);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha1 = (obj) => crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex');

// ========================
// 1. FOOTBALL-DATA LİGLERİ
// ========================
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
const MATCH_DURATION_MS = 135 * 60 * 1000;
const FIXTURE_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

let todayMatchesCache = [];
let lastFixtureScanTime = 0;
let lastSquadSyncDate = null;
let lastFullStandingsDate = null;
let remainingMinuteQuota = 10;
const hashCache = new Map();

// ========================
// 2. GOAL API LİGLERİ (Net ID'ler)
// ========================
const GOAL_LEAGUES = [
  // Katman 1: Öncelikli / Sık Güncellenen
  { id: 'cmr77dw0q00eprx06rqew3m48', name: 'Trendyol Süper Lig', tier: 1 },
  { id: 'cmr77dw3900f6rx06tuqwft2d', name: 'UEFA Avrupa Ligi', tier: 1 },
  { id: 'cmr77dw3900f9rx06laad8onf', name: 'UEFA Konferans Ligi', tier: 1 },
  { id: 'cmr77dw4800fgrx06rwmig2h8', name: 'UEFA Uluslar Ligi', tier: 1 },

  // Katman 4: Dünya Popüler Ligleri (Saatte 1 kez / günde 1 kez)
  { id: 'cmr77dvtx009krx06tw1t8obh', name: 'MLS', tier: 4 },
  { id: 'cmr77dvsv008srx06mier6t7r', name: 'Liga MX', tier: 4 },
  { id: 'cmr77dx7h00rvrx060kholaxg', name: 'J1 League', tier: 4 },
  { id: 'cmr77dvhg0019rx06c0fx6cwh', name: 'CONMEBOL Libertadores', tier: 4 },
  { id: 'cmr77dvhh002wrx06ezrq4v7y', name: 'CONCACAF Uluslar Ligi', tier: 4 },
  { id: 'cmr77dwv800nyrx06rv1cpvue', name: 'FIFA Kulüpler Dünya Kupası', tier: 4 }
];

const GOAL_LEAGUE_BY_ID = Object.fromEntries(GOAL_LEAGUES.map((l) => [l.id, l]));

const GOAL_DAILY_LIMIT = 900; // 1.000 limit için 100 güvenlik payı
const GOAL_TIER1_INTERVAL_MS = 5 * 60 * 1000;     // 5 dk'da bir güvenlik kontrolü
const GOAL_TIER4_INTERVAL_MS = 60 * 60 * 1000;    // 60 dk'da bir kontrol
const GOAL_LIVE_SCAN_INTERVAL_MS = 2 * 60 * 1000; // 2 dk'da bir canlı maç abonelik kontrolü
const GOAL_WS_DEBOUNCE_MS = 15 * 1000;            // Aynı lig için 15 sn'de en fazla 1 puan durumu isteği

let goalQuotaDate = new Date().toISOString().slice(0, 10);
let goalRequestsToday = 0;
let lastGoalTier1Sync = 0;
let lastGoalTier4Sync = 0;
let lastGoalLiveScan = 0;

// WebSocket Durumları
let goalWs = null;
let goalWsAuthed = false;
const subscribedMatches = new Map();   // matchId -> leagueId
const lastLeagueWsRefresh = new Map(); // leagueId -> timestamp

function canUseGoalApi() {
  if (!GOAL_API_KEY) return false;
  const todayStr = new Date().toISOString().slice(0, 10);
  if (goalQuotaDate !== todayStr) {
    goalQuotaDate = todayStr;
    goalRequestsToday = 0;
  }
  return goalRequestsToday < GOAL_DAILY_LIMIT;
}

async function fetchGoalAPI(endpoint) {
  if (!canUseGoalApi()) return null;
  goalRequestsToday++;

  try {
    const res = await fetch(`https://api.goal-api.com/v1${endpoint}`, {
      headers: { 'Authorization': `Bearer ${GOAL_API_KEY}` }
    });

    if (res.status === 429) {
      console.warn('⚠️ [GOAL API] 429 limit uyarısı! 60 sn bekleniyor...');
      await sleep(60000);
      return null;
    }

    if (!res.ok) {
      console.error(`❌ [GOAL API] Hata (${res.status}): ${endpoint}`);
      return null;
    }

    return res.json();
  } catch (err) {
    console.error(`❌ [GOAL API] Bağlantı hatası (${endpoint}):`, err.message);
    return null;
  }
}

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

// Supabase'e 3 günlük takvimi yaz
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

// Açılışta Supabase'den mevcut takvimi yükle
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

// Puan durumunu Supabase'e yaz (Tekrar eden league+team satırlarını otomatik temizler)
async function upsertStandings(rows) {
  if (!rows.length) return;

  const dedupedMap = new Map();
  for (const r of rows) {
    const key = `${r.league}::${r.team}`;
    const existing = dedupedMap.get(key);
    if (!existing || r.played >= existing.played) {
      dedupedMap.set(key, r);
    }
  }
  const uniqueRows = Array.from(dedupedMap.values());

  const res = await fetch(`${SUPABASE_URL}/rest/v1/standings?on_conflict=league,team`, {
    method: 'POST',
    headers: {
      'apikey': SUPABASE_SERVICE_KEY,
      'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'resolution=merge-duplicates'
    },
    body: JSON.stringify(uniqueRows)
  });

  if (!res.ok) {
    console.error('Standings yazma hatası:', res.status, await res.text());
  } else {
    console.log(`✅ ${uniqueRows.length} takım standings tablosuna güncellendi.`);
  }
}

// Oyuncuları Supabase'e yaz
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
    console.error('Players yazma hatası:', res.status, await res.text());
  } else {
    console.log(`✅ ${rows.length} oyuncu players tablosuna güncellendi.`);
  }
}

// Canlı maçları çek (Football-Data)
async function fetchLiveMatches() {
  const data = await fetchFD('/matches?status=IN_PLAY,PAUSED');
  if (!data || !Array.isArray(data.matches)) return [];
  return data.matches.filter((m) => LEAGUE_MAP[m.competition?.code]);
}

// Football-Data tek lig puan durumu + canlı skor yansıtma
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

  const newHash = sha1(rows);
  if (hashCache.get(code) === newHash) return;

  const liveTag = appliedLive > 0 ? ` (+${appliedLive} canlı maç eklendi)` : '';
  console.log(`🔄 [${new Date().toLocaleTimeString('tr-TR')}] ${leagueName}: ${rows.length} takım çekildi${liveTag} | Kalan kota: ${remainingMinuteQuota}`);
  await upsertStandings(rows);
  hashCache.set(code, newHash);
}

// GOAL API tek lig puan durumu çek + Supabase'e yaz (Esnek JSON eşleştirme + Hash kontrolü)
async function syncGoalLeagueStandings(leagueObj) {
  const json = await fetchGoalAPI(`/standings/${leagueObj.id}`);
  if (!json || !json.data) return;

  const rawList = Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.data.standings)
      ? json.data.standings
      : Array.isArray(json.data.table)
        ? json.data.table
        : [];

  if (!rawList.length) return;

  const rows = [];
  for (const item of rawList) {
    if (Array.isArray(item.table)) {
      for (const t of item.table) {
        const entry = mapGoalStandingRow(leagueObj.name, t, item.group || item.name || null);
        if (entry) rows.push(entry);
      }
    } else {
      const entry = mapGoalStandingRow(leagueObj.name, item, item.group || null);
      if (entry) rows.push(entry);
    }
  }

  if (!rows.length) return;

  const hashKey = `goal:${leagueObj.id}`;
  const newHash = sha1(rows);
  if (hashCache.get(hashKey) === newHash) return;

  console.log(`🌍 [GOAL API] ${leagueObj.name}: ${rows.length} takım güncellendi (Günlük istek: ${goalRequestsToday}/${GOAL_DAILY_LIMIT})`);
  await upsertStandings(rows);
  hashCache.set(hashKey, newHash);
}

function mapGoalStandingRow(leagueName, r, groupName) {
  const teamName = r.team?.name || r.teamName || r.name;
  if (!teamName) return null;

  const gf = Number(r.goalsFor ?? r.gf ?? r.all?.goals?.for ?? 0);
  const ga = Number(r.goalsAgainst ?? r.ga ?? r.all?.goals?.against ?? 0);
  const gd = r.goalDifference ?? r.goalsDiff ?? r.gd ?? (gf - ga);

  return {
    league: leagueName,
    team: teamName,
    group_name: groupName || null,
    played: Number(r.played ?? r.playedGames ?? r.all?.played ?? 0),
    won: Number(r.won ?? r.win ?? r.all?.win ?? 0),
    drawn: Number(r.drawn ?? r.draw ?? r.all?.draw ?? 0),
    lost: Number(r.lost ?? r.lose ?? r.all?.lose ?? 0),
    gf,
    ga,
    gd: Number(gd),
    pts: Number(r.points ?? r.pts ?? 0)
  };
}

// GOAL API Katmanlı Senkronizasyon
async function syncGoalApiByTier(tier) {
  if (!canUseGoalApi()) return;
  const targets = GOAL_LEAGUES.filter((l) => l.tier === tier);
  for (const l of targets) {
    if (!canUseGoalApi()) break;
    await syncGoalLeagueStandings(l);
    await sleep(500);
  }
}

// ========================
// 3. GOAL API WEBSOCKET (TOKEN'LI CANLI GOL TETİKLEYİCİSİ)
// ========================
async function connectGoalWebSocket() {
  if (!GOAL_API_KEY) return;
  if (typeof WebSocket === 'undefined') {
    console.warn('⚠️ Bu Node.js sürümünde yerleşik WebSocket bulunamadı.');
    return;
  }

  // Adım 1: Tek kullanımlık 60 sn'lik WS token al
  let wsToken = null;
  try {
    const tokenRes = await fetch('https://api.goal-api.com/v1/ws/token', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${GOAL_API_KEY}` }
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      console.error(`❌ [GOAL WS] Token alınamadı (${tokenRes.status}):`, errText);
      // Free planda kapalıysa logu şişirmemek için 10 dk sonra tekrar dene
      setTimeout(connectGoalWebSocket, tokenRes.status === 403 ? 10 * 60 * 1000 : 30 * 1000);
      return;
    }

    const tokenJson = await tokenRes.json();
    wsToken = tokenJson?.data?.token;
    if (!wsToken) {
      console.error('❌ [GOAL WS] Token yanıtı boş geldi:', tokenJson);
      setTimeout(connectGoalWebSocket, 30 * 1000);
      return;
    }
  } catch (err) {
    console.error('❌ [GOAL WS] Token istek hatası:', err.message);
    setTimeout(connectGoalWebSocket, 30 * 1000);
    return;
  }

  // Adım 2: Token ile WebSocket'e bağlan
  try {
    goalWs = new WebSocket(`wss://api.goal-api.com/ws?wsToken=${encodeURIComponent(wsToken)}`);
  } catch (err) {
    console.error('❌ [GOAL WS] Başlatma hatası:', err.message);
    setTimeout(connectGoalWebSocket, 15000);
    return;
  }

  goalWs.addEventListener('open', () => {
    console.log('🔌 [GOAL WS] Bağlandı, token ile kimlik doğrulanıyor...');
    goalWsAuthed = false;
    goalWs.send(JSON.stringify({ type: 'auth', token: wsToken }));
  });

  goalWs.addEventListener('message', async (event) => {
    let msg;
    try {
      msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
    } catch {
      return;
    }

    if (msg.type === 'auth_success') {
      goalWsAuthed = true;
      console.log('✅ [GOAL WS] Kimlik doğrulandı! Canlı maç abonelikleri aktif.');
      for (const matchId of subscribedMatches.keys()) {
        goalWs.send(JSON.stringify({ type: 'subscribe', resource: 'match', matchId }));
      }
      return;
    }

    if (msg.type === 'match_update') {
      const matchId = msg.matchId || msg.data?.matchId || msg.data?.id;
      const leagueId = subscribedMatches.get(matchId) || msg.data?.leagueId;
      const leagueObj = GOAL_LEAGUE_BY_ID[leagueId];
      if (!leagueObj) return;

      const lastTs = lastLeagueWsRefresh.get(leagueId) || 0;
      if (Date.now() - lastTs < GOAL_WS_DEBOUNCE_MS) return;

      lastLeagueWsRefresh.set(leagueId, Date.now());
      console.log(`⚡ [GOAL WS] Canlı maç güncellemesi (${leagueObj.name}) -> Puan durumu yenileniyor...`);
      await syncGoalLeagueStandings(leagueObj);
      return;
    }

    if (msg.type === 'error') {
      console.error('❌ [GOAL WS] Sunucu hatası:', msg.message || msg);
    }
  });

  goalWs.addEventListener('close', () => {
    goalWsAuthed = false;
    console.warn('⚠️ [GOAL WS] Bağlantı koptu. 15 sn sonra yeni token ile tekrar bağlanılacak...');
    setTimeout(connectGoalWebSocket, 15000);
  });

  goalWs.addEventListener('error', (err) => {
    console.error('❌ [GOAL WS] Bağlantı hatası:', err.message || err);
  });
}

// Canlı GOAL API maçlarını bul ve WebSocket'e abone ol (maks. 25 eşzamanlı abonelik)
async function refreshGoalLiveSubscriptions() {
  if (!canUseGoalApi() || !goalWsAuthed || !goalWs) return;

  const json = await fetchGoalAPI('/fixtures/live');
  if (!json || !Array.isArray(json.data)) return;

  const liveOurLeagues = json.data.filter((m) => GOAL_LEAGUE_BY_ID[m.leagueId]);
  const liveIds = new Set(liveOurLeagues.map((m) => m.id));

  // Biten maçlardan çık
  for (const oldId of [...subscribedMatches.keys()]) {
    if (!liveIds.has(oldId)) {
      goalWs.send(JSON.stringify({ type: 'unsubscribe', resource: 'match', matchId: oldId }));
      subscribedMatches.delete(oldId);
    }
  }

  // Yeni canlı maçlara abone ol
  for (const m of liveOurLeagues) {
    if (subscribedMatches.size >= 25) break;
    if (!subscribedMatches.has(m.id)) {
      goalWs.send(JSON.stringify({ type: 'subscribe', resource: 'match', matchId: m.id }));
      subscribedMatches.set(m.id, m.leagueId);
      console.log(`📡 [GOAL WS] Abone olundu: ${GOAL_LEAGUE_BY_ID[m.leagueId].name} (Maç ID: ${m.id})`);
    }
  }
}

// 3 günlük Football-Data fikstür taraması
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

// Günlük kadro senkronizasyonu (Football-Data)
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

// Günlük tüm puan durumları (Football-Data)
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
  console.log('🚀 FootMetrics Akıllı Senkronizasyon (Football-Data + GOAL API + WebSocket) başlatıldı...');
  await loadFixturesFromSupabase();

  // Canlı gol tetikleyicisi WebSocket bağlantısını başlat
  connectGoalWebSocket();

  while (true) {
    const now = Date.now();
    const todayStr = new Date().toISOString().slice(0, 10);

    // GOAL API canlı maç aboneliklerini 2 dk'da bir kontrol et
    if (now - lastGoalLiveScan >= GOAL_LIVE_SCAN_INTERVAL_MS) {
      await refreshGoalLiveSubscriptions();
      lastGoalLiveScan = Date.now();
    }

    // GOAL API Katman 1 (Süper Lig, UEL, UECL, Uluslar Ligi) — 5 dk'da bir güvenlik kontrolü
    if (now - lastGoalTier1Sync >= GOAL_TIER1_INTERVAL_MS) {
      await syncGoalApiByTier(1);
      lastGoalTier1Sync = Date.now();
    }

    // GOAL API Katman 4 (Dünya Ligleri) — 60 dk'da bir
    if (now - lastGoalTier4Sync >= GOAL_TIER4_INTERVAL_MS) {
      await syncGoalApiByTier(4);
      lastGoalTier4Sync = Date.now();
    }

    // Football-Data kota kilidi
    if (remainingMinuteQuota <= 1) {
      console.warn('🛑 [KOTA KILIDI] Kalan istek <= 1, 60 sn bekleniyor...');
      await sleep(60000);
      remainingMinuteQuota = 10;
      continue;
    }

    if (lastFixtureScanTime === 0 || now - lastFixtureScanTime >= FIXTURE_REFRESH_INTERVAL_MS) {
      await scanUpcomingFixtures();
    }

    if (lastFullStandingsDate !== todayStr) {
      await syncAllStandingsOnceDaily();
    }
    if (lastSquadSyncDate !== todayStr) {
      await syncAllSquadsOnceDaily();
    }

    const activeLeagues = getActiveLeagueCodes();
    const N = activeLeagues.length;

    if (N === 0) {
      console.log(`😴 [${new Date().toLocaleTimeString('tr-TR')}] Aktif Football-Data maçı yok. 60 sn sonra kontrol edilecek...`);
      await sleep(60 * 1000);
      continue;
    }

    const liveMatches = await fetchLiveMatches();
    await sleep(200);

    console.log(`⚡ Aktif Lig (N=${N}): [${activeLeagues.join(', ')}] | Canlı maç: ${liveMatches.length}`);
    for (const code of activeLeagues) {
      await syncLeagueStandings(code, liveMatches);
      if (remainingMinuteQuota <= 1) break;
      await sleep(200);
    }

    const waitSeconds = Math.max(7, Math.round((N * 60) / SAFE_REQ_PER_MIN));
    console.log(`⏳ Sonraki tur ${waitSeconds} sn sonra.`);
    await sleep(waitSeconds * 1000);
  }
}

startAdaptiveSync().catch(console.error);
