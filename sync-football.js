// sync-football.js
// Node 22/24 yerleşik fetch kullanır, ekstra paket gerektirmez.
// Render.com + UptimeRobot uyumlu 7/24 Akıllı Dinamik Güncelleme
// Football-Data (12 Büyük Lig - Dinamik 9 istek/dk kurgusu AYNEN KORUNUR)
// + GOAL API (1000 günlük limit, tek havuzlu kota, logo + foto + oyuncu bilgileri)
// + Otomatik (Ocak-Şubat, Haziran-Eylül) & Manuel (ENABLE_SQUAD_SYNC=true) Kadro Senkronizasyonu
// + is_manual_locked + manual_fields KORUMASI (Panelden elle düzenlenen oyunculara/takımlara Render dokunmaz)
// + standings_overrides OFFSET KORUMASI (Puan durumu düzeltmeleri her API güncellemesinin üstüne eklenir)

const http = require('http');
const crypto = require('crypto');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_KEY;
const GOAL_API_KEY = process.env.GOAL_API_KEY;
const PORT = process.env.PORT || 3000;

// Manuel anahtar (Render panelinden "true" yaparsanız tarih fark etmeksizin çalışır)
const MANUAL_SQUAD_SYNC = process.env.ENABLE_SQUAD_SYNC === 'true';

// Otomatik transfer dönemi takvimi (Ocak, Şubat, Haziran, Temmuz, Ağustos, Eylül)
const TRANSFER_WINDOW_MONTHS = new Set([1, 2, 6, 7, 8, 9]);

function shouldSyncSquadsToday() {
  const currentMonth = new Date().getMonth() + 1;
  return MANUAL_SQUAD_SYNC || TRANSFER_WINDOW_MONTHS.has(currentMonth);
}

// Render health-check sunucusu
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('FootMetrics veri motoru aktif!');
}).listen(PORT, () => {
  console.log(`🌐 Render health-check sunucusu ${PORT} portunda açıldı.`);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha1 = (obj) => crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex');
const norm = (s) => String(s || '').toLowerCase().trim();

// ========================
// 1. FOOTBALL-DATA LİGLERİ (KORUNAN KURGU - DOKUNULMADI)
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
// 2. GOAL API LİGLERİ (31 Lig - 1000 Günlük Tek Havuzlu Limit)
// ========================
const GOAL_LEAGUES = [
  // Tier 1 (Öncelikli)
  { id: 'cmr77dw0q00eprx06rqew3m48', name: 'Trendyol Süper Lig', tier: 1 },
  { id: 'cmr77dw3900f6rx06tuqwft2d', name: 'UEFA Avrupa Ligi', tier: 1 },
  { id: 'cmr77dw3900f9rx06laad8onf', name: 'UEFA Konferans Ligi', tier: 1 },
  { id: 'cmr77dw4800fgrx06rwmig2h8', name: 'UEFA Uluslar Ligi', tier: 1 },

  // Tier 4 (Alt Ligler & Dünya Ligleri)
  { id: 'cmr77dw0q00eqrx06ekzy1wgb', name: 'Trendyol 1. Lig', tier: 4 },
  { id: 'cmr77dw0q00errx0657hn088m', name: 'TFF 2. Lig', tier: 4 },
  { id: 'cmr77dvnt006orx06io7l06lv', name: 'La Liga 2', tier: 4 },
  { id: 'cmr77dvpd006zrx06dmggkel8', name: 'Serie B', tier: 4 },
  { id: 'cmr77dvgm0001rx060h6ivt4p', name: '2. Bundesliga', tier: 4 },
  { id: 'cmr77dvqg007drx06q6y56j5u', name: 'Ligue 2', tier: 4 },
  { id: 'cmr77dvtx009krx06tw1t8obh', name: 'MLS', tier: 4 },
  { id: 'cmr77dvsv008srx06mier6t7r', name: 'Liga MX', tier: 4 },
  { id: 'cmr77dx7h00rvrx060kholaxg', name: 'J1 League', tier: 4 },
  { id: 'cmr77dvhg0019rx06c0fx6cwh', name: 'CONMEBOL Libertadores', tier: 4 },
  { id: 'cmr77dvhh002wrx06ezrq4v7y', name: 'CONCACAF Uluslar Ligi', tier: 4 },
  { id: 'cmr77dwv800nyrx06rv1cpvue', name: 'FIFA Kulüpler Dünya Kupası', tier: 4 },

  // Eklenen 15 Avrupa Üst Ligi
  { id: 'cmr77dw9g00gvrx06jlglb47m', name: 'Belçika Pro League', tier: 4 },
  { id: 'cmr77dwe100j5rx064jkxo63c', name: 'İskoçya Premiership', tier: 4 },
  { id: 'cmr77dvjm005brx062i1cpb4k', name: 'Avusturya Bundesliga', tier: 4 },
  { id: 'cmr77dvyx00egrx06pta3wmnc', name: 'İsviçre Super League', tier: 4 },
  { id: 'cmr77dwfb00jmrx06oapyzogf', name: 'Yunanistan Super League 1', tier: 4 },
  { id: 'cmr77dvua00a4rx061d2jre7p', name: 'Rusya Premier League', tier: 4 },
  { id: 'cmr77dwdf00ixrx06z6havnxo', name: 'Ukrayna Premier League', tier: 4 },
  { id: 'cmr77dw1z00exrx062x6co26u', name: 'Danimarka Superliga', tier: 4 },
  { id: 'cmr77dvr3007lrx061vsn0yjt', name: 'Norveç Eliteserien', tier: 4 },
  { id: 'cmr77dvit0052rx06pj7safds', name: 'İsveç Allsvenskan', tier: 4 },
  { id: 'cmr77dw8j00gerx06xvshbkow', name: 'Polonya Ekstraklasa', tier: 4 },
  { id: 'cmr77dw9200gmrx06o9tqq555', name: 'Çekya First League', tier: 4 },
  { id: 'cmr77dwa300hcrx06k4a5z7z4', name: 'Hırvatistan HNL', tier: 4 },
  { id: 'cmr77dwfu00jsrx06lzqv6ouq', name: 'Sırbistan Super Liga', tier: 4 },
  { id: 'cmr77dwar00horx06biku04et', name: 'Romanya Liga 1', tier: 4 }
];

const GOAL_DAILY_LIMIT = 1000;
const INITIAL_GOAL_DATE = '2026-12-31';
const INITIAL_GOAL_USED_TODAY = 554; // Bugün harcanan kota (kalan: 446)

const GOAL_TIER1_INTERVAL_MS = 5 * 60 * 1000; // Maç varken 5 dk
const GOAL_TIER4_INTERVAL_MS = 2 * 60 * 60 * 1000; // Günlük/aktif kontrol

const nowDateStr = new Date().toISOString().slice(0, 10);
let goalQuotaDate = nowDateStr;
let goalRequestsToday = nowDateStr === INITIAL_GOAL_DATE ? INITIAL_GOAL_USED_TODAY : 0;
let goalConsecutive429 = 0;
let goalBlockedUntil = 0;
let lastGoalTier1Sync = 0;
let lastGoalTier4Sync = 0;
let lastGoalStandingsDate = null;
let lastGoalAssetDate = null;

const goalTeamCache = new Map();       // leagueId -> Map(teamId -> { name, logo_url })
const scannedGoalTeamIds = new Set();  // Kısır döngü kilidi (bir kez tarananı tekrar tarama)

function normalizePosition(rawPos) {
  const p = String(rawPos || '').toLocaleUpperCase('tr').trim();
  if (!p || p === 'BILINMIYOR' || p === 'UNKNOWN') return null;
  if (p.includes('GOAL') || p.includes('KALEC') || p === 'GK') return 'Kaleci';
  if (p.includes('DEF') || p.includes('BACK') || p.includes('BEK') || p.includes('STOPER') || p === 'DF') return 'Defans';
  if (p.includes('MID') || p.includes('ORTA') || p === 'MF') return 'Orta Saha';
  if (p.includes('FORW') || p.includes('ATT') || p.includes('STRIK') || p.includes('WING') || p.includes('FORVET') || p === 'FW') return 'Forvet';
  return rawPos;
}

function canUseGoalApi(reserveForStandings = 0) {
  if (!GOAL_API_KEY) return false;
  const now = Date.now();
  if (now < goalBlockedUntil) return false;

  const todayStr = new Date().toISOString().slice(0, 10);
  if (goalQuotaDate !== todayStr) {
    goalQuotaDate = todayStr;
    goalRequestsToday = 0;
    goalConsecutive429 = 0;
    goalBlockedUntil = 0;
    scannedGoalTeamIds.clear();
  }
  return goalRequestsToday < (GOAL_DAILY_LIMIT - reserveForStandings);
}

async function fetchGoalAPI(endpoint, reserveForStandings = 0) {
  if (!canUseGoalApi(reserveForStandings)) return null;
  goalRequestsToday++;

  try {
    const res = await fetch(`https://api.goal-api.com/v1${endpoint}`, {
      headers: { 'Authorization': `Bearer ${GOAL_API_KEY}` },
      signal: AbortSignal.timeout(15000)
    });

    if (res.status === 429) {
      goalConsecutive429++;
      if (goalConsecutive429 >= 3) {
        console.warn('🛑 [GOAL API] Üst üste 3 kez 429 alındı! 1 saat duraklatılıyor...');
        goalBlockedUntil = Date.now() + 60 * 60 * 1000;
        goalConsecutive429 = 0;
        return null;
      }
      console.warn(`⚠️ [GOAL API] 429 limit uyarısı (${goalConsecutive429}/3)! 60 sn bekleniyor...`);
      await sleep(60000);
      return null;
    }

    goalConsecutive429 = 0;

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

async function fetchFD(endpoint) {
  try {
    const res = await fetch(`https://api.football-data.org/v4${endpoint}`, {
      headers: { 'X-Auth-Token': FOOTBALL_DATA_KEY },
      signal: AbortSignal.timeout(15000)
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
  } catch (err) {
    console.error(`❌ [Football-Data] Bağlantı hatası (${endpoint}):`, err.message);
    return null;
  }
}

async function upsertUpcomingWindows(matches) {
  if (!matches.length) return;
  const rows = matches.map((m) => ({
    match_id: m.id,
    competition_code: m.competition.code,
    utc_date: m.utcDate,
    status: m.status,
    updated_at: new Date().toISOString()
  }));

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/upcoming_windows?on_conflict=match_id`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates'
      },
      body: JSON.stringify(rows),
      signal: AbortSignal.timeout(15000)
    });

    if (!res.ok) {
      console.error('upcoming_windows yazma hatası:', res.status, await res.text());
    } else {
      console.log(`✅ ${rows.length} maç upcoming_windows tablosuna kaydedildi.`);
    }
  } catch (err) {
    console.error('upcoming_windows bağlantı hatası:', err.message);
  }
}

async function loadFixturesFromSupabase() {
  try {
    const now = Date.now();
    const minTime = new Date(now - 3 * 60 * 60 * 1000).toISOString();
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/upcoming_windows?utc_date=gte.${encodeURIComponent(minTime)}&select=match_id,competition_code,utc_date,status`,
      {
        headers: {
          'apikey': SUPABASE_SERVICE_KEY,
          'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`
        },
        signal: AbortSignal.timeout(15000)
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
  } catch (err) {
    console.error('Supabase fikstür okuma hatası:', err.message);
  }
}

async function loadExistingTeamLogos() {
  const logoSet = new Set();
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/teams?select=api_team_id,name,logo_url,is_manual_locked&limit=5000`,
      {
        headers: {
          'apikey': SUPABASE_SERVICE_KEY,
          'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`
        },
        signal: AbortSignal.timeout(15000)
      }
    );
    if (!res.ok) return logoSet;
    const data = await res.json();
    if (Array.isArray(data)) {
      for (const r of data) {
        // Logosu zaten varsa VEYA admin panelinden manuel kilitlendiyse -> bir daha API'den yazma/ezme!
        if (r.logo_url || r.is_manual_locked === true) {
          if (r.api_team_id) logoSet.add(String(r.api_team_id));
          if (r.name) logoSet.add(norm(r.name));
        }
      }
    }
  } catch (err) {
    console.error('Supabase teams logo okuma hatası:', err.message);
  }
  return logoSet;
}

async function upsertTeams(rows) {
  if (!rows.length) return;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/teams?on_conflict=api_team_id`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates'
      },
      body: JSON.stringify(rows),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) {
      console.error('teams yazma hatası:', res.status, await res.text());
    } else {
      console.log(`🛡️ ${rows.length} takım logosu teams tablosuna kaydedildi.`);
    }
  } catch (err) {
    console.error('teams bağlantı hatası:', err.message);
  }
}

async function loadExistingPlayersMap() {
  const byGoalId = new Map();
  const byClubAndName = new Map();
  const byId = new Map();
  const lockedIds = new Set();
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/players?select=api_player_id,name,club_name,league_code,photo_url,position,birth_date,nationality,market_value,is_manual_locked,manual_fields&limit=35000`,
      {
        headers: {
          'apikey': SUPABASE_SERVICE_KEY,
          'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`
        },
        signal: AbortSignal.timeout(20000)
      }
    );
    if (!res.ok) return { byGoalId, byClubAndName, byId, lockedIds };
    const rows = await res.json();
    if (Array.isArray(rows)) {
      for (const r of rows) {
        const idStr = String(r.api_player_id);
        byId.set(idStr, r);
        if (r.is_manual_locked === true) {
          lockedIds.add(idStr);
        }
        if (idStr.startsWith('goal_')) byGoalId.set(idStr, r);
        if (r.club_name && r.name) {
          byClubAndName.set(`${norm(r.club_name)}::${norm(r.name)}`, r);
        }
      }
    }
  } catch (err) {
    console.error('Supabase mevcut oyuncu okuma hatası:', err.message);
  }
  return { byGoalId, byClubAndName, byId, lockedIds };
}

async function loadStandingsOverridesMap() {
  const ovMap = new Map();
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/standings_overrides?select=*`,
      {
        headers: {
          'apikey': SUPABASE_SERVICE_KEY,
          'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`
        },
        signal: AbortSignal.timeout(15000)
      }
    );
    if (!res.ok) return ovMap;
    const data = await res.json();
    if (Array.isArray(data)) {
      for (const o of data) {
        ovMap.set(`${norm(o.league_code)}::${norm(o.club_name)}`, o);
      }
    }
  } catch (err) {
    console.error('standings_overrides okuma hatası:', err.message);
  }
  return ovMap;
}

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

  const ovMap = await loadStandingsOverridesMap();
  const uniqueRows = Array.from(dedupedMap.values()).map((r) => {
    const ov = ovMap.get(`${norm(r.league)}::${norm(r.team)}`);
    if (!ov) return r;

    const played = Math.max(0, Number(r.played || 0) + Number(ov.played_offset || 0));
    const won = Math.max(0, Number(r.won || 0) + Number(ov.won_offset || 0));
    const drawn = Math.max(0, Number(r.drawn || 0) + Number(ov.draw_offset || 0));
    const lost = Math.max(0, Number(r.lost || 0) + Number(ov.lost_offset || 0));
    const gf = Math.max(0, Number(r.gf || 0) + Number(ov.gf_offset || 0));
    const ga = Math.max(0, Number(r.ga || 0) + Number(ov.ga_offset || 0));
    const pts = Math.max(0, Number(r.pts || 0) + Number(ov.points_offset || 0));

    return {
      ...r,
      played,
      won,
      drawn,
      lost,
      gf,
      ga,
      gd: gf - ga,
      pts
    };
  });

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/standings?on_conflict=league,team`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates'
      },
      body: JSON.stringify(uniqueRows),
      signal: AbortSignal.timeout(15000)
    });

    if (!res.ok) {
      console.error('Standings yazma hatası:', res.status, await res.text());
    } else {
      console.log(`✅ ${uniqueRows.length} takım standings tablosuna güncellendi.`);
    }
  } catch (err) {
    console.error('Standings bağlantı hatası:', err.message);
  }
}

async function upsertPlayers(rows, existingById = null) {
  if (!rows.length) return;

  let safeRows = rows;
  if (existingById && existingById.size > 0) {
    safeRows = [];
    for (const incoming of rows) {
      const existing = existingById.get(String(incoming.api_player_id));
      if (existing?.is_manual_locked === true) continue;

      const merged = { ...incoming };
      const manualFields = Array.isArray(existing?.manual_fields)
        ? existing.manual_fields
        : [];
      for (const field of manualFields) {
        if (existing && Object.prototype.hasOwnProperty.call(existing, field)) {
          merged[field] = existing[field];
        }
      }
      safeRows.push(merged);
    }
  }

  if (!safeRows.length) return;

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/players?on_conflict=api_player_id`, {
      method: 'POST',
      headers: {
        'apikey': SUPABASE_SERVICE_KEY,
        'Authorization': `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates'
      },
      body: JSON.stringify(safeRows),
      signal: AbortSignal.timeout(15000)
    });

    if (!res.ok) {
      console.error('Players yazma hatası:', res.status, await res.text());
    } else {
      console.log(`✅ ${safeRows.length} oyuncu players tablosuna güncellendi.`);
    }
  } catch (err) {
    console.error('Players bağlantı hatası:', err.message);
  }
}

async function fetchLiveMatches() {
  const data = await fetchFD('/matches?status=IN_PLAY,PAUSED');
  if (!data || !Array.isArray(data.matches)) return [];
  return data.matches.filter((m) => LEAGUE_MAP[m.competition?.code]);
}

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

async function syncGoalLeagueStandings(leagueObj, existingLogos) {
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

  const currentOnly = rawList.filter((item) => {
    const st = String(item.stageName || item.name || item.group || '').toLowerCase();
    return st === 'current' || st === 'regular season';
  });

  const targetList = currentOnly.length > 0 ? currentOnly : rawList;

  const rows = [];
  const newLogos = [];
  const teamMap = goalTeamCache.get(leagueObj.id) || new Map();

  for (const item of targetList) {
    const listToLoop = Array.isArray(item.table) ? item.table : [item];
    for (const t of listToLoop) {
      const tId = t.team?.id || t.teamId;
      const tName = t.team?.name || t.teamName || t.name;
      const tLogo = t.team?.logo || t.team?.image || t.team?.badge || t.teamLogo || t.logo || null;

      if (tId && tName) {
        teamMap.set(String(tId), { name: tName, logo_url: tLogo });
        if (tLogo && existingLogos && !existingLogos.has(String(tId)) && !existingLogos.has(norm(tName))) {
          newLogos.push({
            api_team_id: String(tId),
            name: tName,
            logo_url: tLogo,
            is_manual_locked: false,
            updated_at: new Date().toISOString()
          });
          existingLogos.add(String(tId));
          existingLogos.add(norm(tName));
        }
      }

      const entry = mapGoalStandingRow(
        leagueObj.name,
        t,
        item.group || item.name || item.stageName || null
      );
      if (entry) rows.push(entry);
    }
  }

  goalTeamCache.set(leagueObj.id, teamMap);
  if (newLogos.length > 0) {
    await upsertTeams(newLogos);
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

  const played = Number(r.overallLeaguePlayed ?? r.played ?? 0);
  const won = Number(r.overallLeagueW ?? r.won ?? 0);
  const drawn = Number(r.overallLeagueD ?? r.drawn ?? 0);
  const lost = Number(r.overallLeagueL ?? r.lost ?? 0);
  const gf = Number(r.overallLeagueGF ?? r.goalsFor ?? 0);
  const ga = Number(r.overallLeagueGA ?? r.goalsAgainst ?? 0);
  const gd = gf - ga;
  const pts = Number(r.overallLeaguePTS ?? r.points ?? 0);

  return {
    league: leagueName,
    team: teamName,
    group_name: groupName || null,
    played,
    won,
    drawn,
    lost,
    gf,
    ga,
    gd,
    pts
  };
}

async function syncGoalApiByTier(tier, existingLogos) {
  if (!canUseGoalApi()) return;
  const targets = GOAL_LEAGUES.filter((l) => l.tier === tier);
  for (const l of targets) {
    if (!canUseGoalApi()) break;
    await syncGoalLeagueStandings(l, existingLogos);
    await sleep(6500);
  }
}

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

async function syncAllSquadsOnceDaily() {
  const todayStr = new Date().toISOString().slice(0, 10);
  if (!shouldSyncSquadsToday() || lastSquadSyncDate === todayStr) return;

  console.log(`\n👥 [${todayStr}] (Transfer Modu) Günlük kadro/oyuncu senkronizasyonu başlıyor...`);
  const { byId, lockedIds } = await loadExistingPlayersMap();
  const playerMap = new Map();
  let skippedLocked = 0;

  for (const l of LEAGUES) {
    const teamData = await fetchFD(`/competitions/${l.code}/teams`);
    if (teamData && Array.isArray(teamData.teams)) {
      let count = 0;
      for (const team of teamData.teams) {
        if (!Array.isArray(team.squad)) continue;
        for (const p of team.squad) {
          const strId = String(p.id);
          // Kilitli (elle düzenlenmiş) oyunculara dokunma
          if (lockedIds.has(strId)) {
            skippedLocked++;
            continue;
          }
          if (NATIONAL_CODES.has(l.code) && playerMap.has(strId)) continue;
          playerMap.set(strId, {
            api_player_id: strId,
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

  if (skippedLocked > 0) {
    console.log(`🔒 [Football-Data] ${skippedLocked} manuel kilitli oyuncu atlandı (üzerine yazılmadı).`);
  }

  const allPlayers = Array.from(playerMap.values());
  const chunkSize = 500;
  for (let i = 0; i < allPlayers.length; i += chunkSize) {
    await upsertPlayers(allPlayers.slice(i, i + chunkSize), byId);
  }

  lastSquadSyncDate = todayStr;
}

// Goal API'den kalan kota ile EKSİK LOGO + FOTO + TARİH + MEVKİ + UYRUK + TAKIM tamamla
async function syncGoalAssetsAndPlayersWithRemainingQuota() {
  const todayStr = new Date().toISOString().slice(0, 10);
  if (lastGoalAssetDate === todayStr || !canUseGoalApi()) return;

  const reserve = getActiveLeagueCodes().length > 0 ? 50 : 10;
  if (!canUseGoalApi(reserve)) return;

  const sortedLeagues = [...GOAL_LEAGUES].sort((a, b) => a.tier - b.tier);
  const allTeams = [];
  const seenTeamIds = new Set();

  for (const league of sortedLeagues) {
    const teamMap = goalTeamCache.get(league.id);
    if (!teamMap) continue;
    for (const [teamId, info] of teamMap.entries()) {
      if (seenTeamIds.has(teamId) || scannedGoalTeamIds.has(teamId)) continue;
      seenTeamIds.add(teamId);
      allTeams.push({ teamId, teamName: info.name, leagueName: league.name, tier: league.tier });
    }
  }

  if (!allTeams.length) return;

  const { byGoalId, byClubAndName, byId, lockedIds } = await loadExistingPlayersMap();
  console.log(`\n🌍📸 [${todayStr}] [GOAL API] Kalan kota (${GOAL_DAILY_LIMIT - goalRequestsToday}/${GOAL_DAILY_LIMIT}) ile ${allTeams.length} taranmamış kulüpte foto+bilgi tamamlanıyor...`);

  const playersToUpsert = [];
  let scannedTeams = 0;
  let skippedLocked = 0;

  for (const { teamId, teamName, leagueName } of allTeams) {
    if (!canUseGoalApi(reserve)) {
      console.warn(`🛑 [GOAL API] Günlük kota sınırına yaklaşıldı (${goalRequestsToday}/${GOAL_DAILY_LIMIT}), durduruldu.`);
      break;
    }

    const json = await fetchGoalAPI(`/teams/${encodeURIComponent(teamId)}/players`, reserve);
    scannedGoalTeamIds.add(teamId);
    scannedTeams++;

    const list = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json)
        ? json
        : [];

    for (const p of list) {
      if (!p?.id || !(p?.name || p?.fullName)) continue;
      const apiId = `goal_${p.id}`;
      const pName = String(p.name || p.fullName).trim();
      const existing = byGoalId.get(apiId) || byClubAndName.get(`${norm(teamName)}::${norm(pName)}`);

      if (existing?.is_manual_locked === true || lockedIds.has(apiId) || (existing && lockedIds.has(String(existing.api_player_id)))) {
        skippedLocked++;
        continue;
      }

      const incomingPos = normalizePosition(p.position || p.role);
      const incomingBirth = p.dateOfBirth || p.birthDate || null;
      const incomingNat = p.nationality || p.country || null;
      const incomingPhoto = p.photo || p.image || p.photoUrl || p.avatar || null;

      playersToUpsert.push({
        api_player_id: existing ? existing.api_player_id : apiId,
        name: existing ? existing.name : pName,
        club_name: existing?.club_name || teamName,
        league_code: leagueName,
        position: (existing?.position && existing.position !== 'Bilinmiyor') ? existing.position : (incomingPos || 'Bilinmiyor'),
        birth_date: existing?.birth_date || incomingBirth,
        nationality: existing?.nationality || incomingNat,
        photo_url: existing?.photo_url || incomingPhoto,
        updated_at: new Date().toISOString()
      });
    }

    await sleep(6500);
  }

  if (skippedLocked > 0) {
    console.log(`🔒 [GOAL API] ${skippedLocked} manuel kilitli oyuncu atlandı (üzerine yazılmadı).`);
  }

  const chunkSize = 500;
  for (let i = 0; i < playersToUpsert.length; i += chunkSize) {
    await upsertPlayers(playersToUpsert.slice(i, i + chunkSize), byId);
  }

  console.log(`✅ [GOAL API] ${scannedTeams} kulüp tarandı, ${playersToUpsert.length} oyuncunun foto+bilgileri işlendi. (Günlük istek: ${goalRequestsToday}/${GOAL_DAILY_LIMIT})`);
  lastGoalAssetDate = todayStr;
}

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

async function startAdaptiveSync() {
  console.log(`🚀 FootMetrics Akıllı Senkronizasyon başlatıldı... (Goal API Günlük Limit: ${GOAL_DAILY_LIMIT} | Bugün Başlangıç: ${goalRequestsToday} | Manuel Kadro Sync: ${MANUAL_SQUAD_SYNC ? 'AÇIK' : 'KAPALI'})`);
  await loadFixturesFromSupabase();
  const existingLogos = await loadExistingTeamLogos();
  console.log(`🛡️ Supabase'de logosu hazır/kilitli takım anahtar sayısı: ${existingLogos.size}`);

  while (true) {
    const now = Date.now();
    const todayStr = new Date().toISOString().slice(0, 10);

    // 1) Goal API — Günde 1 kez tüm liglerden takım listesi + eksik logoları + puan durumunu al
    if (lastGoalStandingsDate !== todayStr && canUseGoalApi()) {
      await syncGoalApiByTier(1, existingLogos);
      await syncGoalApiByTier(4, existingLogos);
      lastGoalStandingsDate = todayStr;
      lastGoalTier1Sync = Date.now();
      lastGoalTier4Sync = Date.now();
    } else {
      if (getActiveLeagueCodes().length > 0 && now - lastGoalTier1Sync >= GOAL_TIER1_INTERVAL_MS && canUseGoalApi()) {
        await syncGoalApiByTier(1, existingLogos);
        lastGoalTier1Sync = Date.now();
      }
      if (getActiveLeagueCodes().length > 0 && now - lastGoalTier4Sync >= GOAL_TIER4_INTERVAL_MS && canUseGoalApi()) {
        await syncGoalApiByTier(4, existingLogos);
        lastGoalTier4Sync = Date.now();
      }
    }

    // 2) Goal API — Kalan kota ile (transfer modu veya eksik tarama) foto + tarih + mevki + uyruk tamamla
    if ((lastGoalAssetDate !== todayStr || shouldSyncSquadsToday()) && goalTeamCache.size > 0 && canUseGoalApi()) {
      await syncGoalAssetsAndPlayersWithRemainingQuota();
    }

    // ========================
    // 3) FOOTBALL-DATA DÖNGÜSÜ (AYNEN KORUNDU)
    // ========================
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
    if (shouldSyncSquadsToday() && lastSquadSyncDate !== todayStr) {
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
