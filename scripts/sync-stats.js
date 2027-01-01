// scripts/sync-stats.js
// Node 22/24 yerleşik fetch kullanır, ekstra paket gerektirmez.
// Çalıştırma: node scripts/sync-stats.js

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('❌ Eksik değişken! SUPABASE_URL ve SUPABASE_SERVICE_KEY tanımlı olmalı.');
  process.exit(1);
}

// Tüm aktif lig klasörlerin (open-matchday/data altındaki birebir klasör adları)
const LEAGUE_FOLDERS = [
  { folder: 'TUR_1_super-lig', code: 'TR1' },
  { folder: 'ENG_1_premier-league', code: 'PL' },
  { folder: 'ESP_1_la-liga', code: 'PD' },
  { folder: 'ITA_1_serie-a', code: 'SA' },
  { folder: 'GER_1_bundesliga', code: 'BL1' },
  { folder: 'FRA_1_ligue-1', code: 'FL1' },
  { folder: 'NED_1_eredivisie', code: 'DED' },
  { folder: 'POR_1_primeira-liga', code: 'PPL' },
  { folder: 'BRA_1_serie-a', code: 'BSA' },
];

const BASE_RAW_URL = 'https://raw.githubusercontent.com/oladeeayo/open-matchday/main/data';

// Türkçe ve özel karakterleri temizleyip eşleştirme anahtarı üretir
function normalizeName(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Basit ve güvenli CSV satır ayrıştırıcı (tırnaklı alanları destekler)
function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

// Supabase'deki mevcut players tablosunu çekip hızlı arama haritası kurar
async function fetchExistingPlayers() {
  let all = [];
  let offset = 0;
  const pageSize = 1000;

  while (true) {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/players?select=api_player_id,name,club_name,league_code&limit=${pageSize}&offset=${offset}`,
      {
        headers: {
          apikey: SUPABASE_SERVICE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        },
      }
    );
    if (!res.ok) throw new Error(`players okuma hatası: ${res.status}`);
    const chunk = await res.json();
    all = all.concat(chunk);
    if (chunk.length < pageSize) break;
    offset += pageSize;
  }

  const byNameClub = new Map();
  const byNameLeague = new Map();
  const byNameOnly = new Map();

  for (const p of all) {
    const nName = normalizeName(p.name);
    const nClub = normalizeName(p.club_name);
    const nLeague = normalizeName(p.league_code);
    if (!nName) continue;

    if (nClub) byNameClub.set(`${nName}|${nClub}`, p.api_player_id);
    if (nLeague) byNameLeague.set(`${nName}|${nLeague}`, p.api_player_id);
    if (!byNameOnly.has(nName)) byNameOnly.set(nName, p.api_player_id);
  }

  console.log(`ℹ️ Supabase'den ${all.length} oyuncu yüklendi.`);
  return { byNameClub, byNameLeague, byNameOnly };
}

async function upsertStats(rows) {
  if (!rows.length) return;
  const CHUNK_SIZE = 500;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const batch = rows.slice(i, i + CHUNK_SIZE);
    const res = await fetch(`${SUPABASE_URL}/rest/v1/player_stats?on_conflict=api_player_id`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_SERVICE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates',
      },
      body: JSON.stringify(batch),
    });
    if (!res.ok) {
      console.error('❌ player_stats yazma hatası:', res.status, await res.text());
    }
  }
}

async function run() {
  const { byNameClub, byNameLeague, byNameOnly } = await fetchExistingPlayers();
  let totalMatched = 0;

  for (const { folder, code } of LEAGUE_FOLDERS) {
    const url = `${BASE_RAW_URL}/${folder}/players_2627.csv`;
    const res = await fetch(url);
    if (!res.ok) {
      console.warn(`⚠️ Atlandı (${res.status}): ${folder}`);
      continue;
    }

    const csvText = await res.text();
    const lines = csvText.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) continue;

    const headers = parseCSVLine(lines[0]);
    const idx = (name) => headers.indexOf(name);

    const iTeam = idx('team');
    const iPlayerId = idx('player_id');
    const iName = idx('name');
    const iMinutes = idx('minutes');
    const iGoals = idx('goals');
    const iAssists = idx('assists');
    const iShots = idx('shots');
    const iSot = idx('sot');
    const iFouls = idx('fouls_committed');
    const iYellow = idx('yellow');
    const iRed = idx('red');
    const iSaves = idx('saves');

    // Maç satırlarını oyuncu bazında topla
    const agg = new Map();

    for (let r = 1; r < lines.length; r++) {
      const cols = parseCSVLine(lines[r]);
      const pName = cols[iName];
      const pTeam = cols[iTeam];
      const pKey = cols[iPlayerId] || `${pName}|${pTeam}`;
      if (!pName) continue;

      if (!agg.has(pKey)) {
        agg.set(pKey, {
          name: pName,
          team: pTeam,
          matches: 0,
          minutes: 0,
          goals: 0,
          assists: 0,
          shots: 0,
          shots_on_target: 0,
          fouls_committed: 0,
          yellow_cards: 0,
          red_cards: 0,
          saves: 0,
        });
      }

      const item = agg.get(pKey);
      const mins = Number(cols[iMinutes] || 0);
      if (mins > 0) item.matches += 1;
      item.minutes += mins;
      item.goals += Number(cols[iGoals] || 0);
      item.assists += Number(cols[iAssists] || 0);
      item.shots += Number(cols[iShots] || 0);
      item.shots_on_target += Number(cols[iSot] || 0);
      item.fouls_committed += Number(cols[iFouls] || 0);
      item.yellow_cards += Number(cols[iYellow] || 0);
      item.red_cards += Number(cols[iRed] || 0);
      item.saves += Number(cols[iSaves] || 0);
    }

    const toUpsert = [];
    for (const item of agg.values()) {
      const nName = normalizeName(item.name);
      const nClub = normalizeName(item.team);
      const apiPlayerId =
        byNameClub.get(`${nName}|${nClub}`) ||
        byNameLeague.get(`${nName}|${normalizeName(code)}`) ||
        byNameOnly.get(nName);

      if (!apiPlayerId) continue;

      toUpsert.push({
        api_player_id: apiPlayerId,
        season: '2026-2027',
        league_code: code,
        matches: item.matches,
        minutes: item.minutes,
        goals: item.goals,
        assists: item.assists,
        shots: item.shots,
        shots_on_target: item.shots_on_target,
        fouls_committed: item.fouls_committed,
        yellow_cards: item.yellow_cards,
        red_cards: item.red_cards,
        saves: item.saves,
        source_primary: 'open-matchday',
        updated_at: new Date().toISOString(),
      });
    }

    await upsertStats(toUpsert);
    totalMatched += toUpsert.length;
    console.log(`✅ ${folder}: ${toUpsert.length} / ${agg.size} oyuncu eşleştirildi ve kaydedildi.`);
  }

  console.log(`\n🎉 Bitti! Toplam ${totalMatched} oyuncunun sezon istatistikleri güncellendi.`);
}

run().catch((err) => {
  console.error('❌ Beklenmeyen hata:', err);
  process.exit(1);
});
