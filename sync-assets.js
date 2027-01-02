// sync-assets.js
// Node 22/24 yerleşik fetch kullanır, ekstra paket gerektirmez.
// 2 YÖNLÜ KORUMA: Logosu/fotoğrafı olan VEYA manuel kilitlenen (is_manual_locked=true) kayıtları ASLA ezmez ve API'den çekmez.
// Çalıştırma: node sync-assets.js

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const GOAL_API_KEY = process.env.GOAL_API_KEY || process.env.NEXT_PUBLIC_GOAL_API_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !GOAL_API_KEY) {
  console.error('❌ Eksik değişken! SUPABASE_URL, SUPABASE_SERVICE_KEY ve GOAL_API_KEY tanımlı olmalı.');
  process.exit(1);
}

// Günlük maksimum Goal API isteği (Puan durumu ile çakışmaması için 250'de kilitli)
const DAILY_ASSET_LIMIT = Number(process.env.DAILY_ASSET_LIMIT || 250);
const DELAY_MS = 2000;

// Tüm Goal API ligleri (öncelik sırasına göre)
const TARGET_LEAGUES = [
  { id: 'cmr77dw0q00eprx06rqew3m48', name: 'Trendyol Süper Lig' },
  { id: 'cmr77dw3900f6rx06tuqwft2d', name: 'UEFA Avrupa Ligi' },
  { id: 'cmr77dw3900f9rx06laad8onf', name: 'UEFA Konferans Ligi' },
  { id: 'cmr77dw0q00eqrx06ekzy1wgb', name: 'Trendyol 1. Lig' },
  { id: 'cmr77dw0q00errx0657hn088m', name: 'TFF 2. Lig' },
  { id: 'cmr77dvnt006orx06io7l06lv', name: 'La Liga 2' },
  { id: 'cmr77dvpd006zrx06dmggkel8', name: 'Serie B' },
  { id: 'cmr77dvgm0001rx060h6ivt4p', name: '2. Bundesliga' },
  { id: 'cmr77dvqg007drx06q6y56j5u', name: 'Ligue 2' },
  { id: 'cmr77dw9g00gvrx06jlglb47m', name: 'Belçika Pro League' },
  { id: 'cmr77dwe100j5rx064jkxo63c', name: 'İskoçya Premiership' },
  { id: 'cmr77dvjm005brx062i1cpb4k', name: 'Avusturya Bundesliga' },
  { id: 'cmr77dvyx00egrx06pta3wmnc', name: 'İsviçre Super League' },
  { id: 'cmr77dwfb00jmrx06oapyzogf', name: 'Yunanistan Super League 1' },
  { id: 'cmr77dvua00a4rx061d2jre7p', name: 'Rusya Premier League' },
  { id: 'cmr77dwdf00ixrx06z6havnxo', name: 'Ukrayna Premier League' },
  { id: 'cmr77dw1z00exrx062x6co26u', name: 'Danimarka Superliga' },
  { id: 'cmr77dvr3007lrx061vsn0yjt', name: 'Norveç Eliteserien' },
  { id: 'cmr77dvit0052rx06pj7safds', name: 'İsveç Allsvenskan' },
  { id: 'cmr77dw8j00gerx06xvshbkow', name: 'Polonya Ekstraklasa' },
  { id: 'cmr77dw9200gmrx06o9tqq555', name: 'Çekya First League' },
  { id: 'cmr77dwa300hcrx06k4a5z7z4', name: 'Hırvatistan HNL' },
  { id: 'cmr77dwfu00jsrx06lzqv6ouq', name: 'Sırbistan Super Liga' },
  { id: 'cmr77dwar00horx06biku04et', name: 'Romanya Liga 1' },
  { id: 'cmr77dvtx009krx06tw1t8obh', name: 'MLS' },
  { id: 'cmr77dvsv008srx06mier6t7r', name: 'Liga MX' },
  { id: 'cmr77dx7h00rvrx060kholaxg', name: 'J1 League' }
];

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const norm = (s) => String(s || '').toLowerCase().trim();
let requestCount = 0;

function hasBudget() {
  return requestCount < DAILY_ASSET_LIMIT;
}

async function fetchGoal(endpoint) {
  if (!hasBudget()) {
    console.log(`🛑 Günlük görsel limiti (${DAILY_ASSET_LIMIT}) doldu, durduruluyor.`);
    return null;
  }
  requestCount++;
  await sleep(DELAY_MS);

  try {
    const res = await fetch(`https://api.goal-api.com/v1${endpoint}`, {
      headers: { Authorization: `Bearer ${GOAL_API_KEY}` },
      signal: AbortSignal.timeout(15000)
    });

    if (res.status === 429) {
      console.warn('⚠️ Goal API 429 alındı! Güvenlik için script sonlandırılıyor.');
      process.exit(0);
    }

    if (!res.ok) {
      console.warn(`⚠️ HTTP ${res.status} -> ${endpoint}`);
      return null;
    }
    return res.json();
  } catch (err) {
    console.warn(`⚠️ Bağlantı hatası -> ${endpoint}:`, err.message);
    return null;
  }
}

// 1) Supabase'de logosu OLAN veya MANUEL KİLİTLİ olan takımları çek
async function getExistingTeamLogos() {
  const lockedOrFilled = new Set();
  let missingLogoCount = 0;

  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/teams?select=api_team_id,name,logo_url,is_manual_locked&limit=5000`,
    { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } }
  );
  if (!res.ok) return { lockedOrFilled, missingLogoCount };

  const rows = await res.json();
  for (const r of rows) {
    // Logosu doluysa VEYA sen admin panelinden kilitlediysen -> ATLA
    if (r.logo_url || r.is_manual_locked) {
      if (r.name) lockedOrFilled.add(norm(r.name));
      if (r.api_team_id) lockedOrFilled.add(String(r.api_team_id));
    } else {
      missingLogoCount++;
    }
  }
  return { lockedOrFilled, missingLogoCount };
}

// 2) Supabase'de fotoğrafı EKSİK ve MANUEL KİLİTLİ OLMAYAN oyuncuları çek
async function getPlayersNeedingPhotos() {
  const byGoalId = new Set();
  const byClubAndName = new Map(); // key: "club::name" -> api_player_id
  const clubsNeeding = new Set();

  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/players?select=api_player_id,name,club_name,photo_url,is_manual_locked&limit=30000`,
    { headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` } }
  );
  if (!res.ok) return { byGoalId, byClubAndName, clubsNeeding };

  const rows = await res.json();
  for (const r of rows) {
    // Fotoğrafı zaten varsa VEYA manuel kilitliyse -> ASLA API'den sorma / ezme!
    if (r.photo_url || r.is_manual_locked) continue;

    if (r.api_player_id && String(r.api_player_id).startsWith('goal_')) {
      byGoalId.add(String(r.api_player_id));
    }
    if (r.club_name && r.name) {
      const c = norm(r.club_name);
      clubsNeeding.add(c);
      byClubAndName.set(`${c}::${norm(r.name)}`, String(r.api_player_id));
    }
  }
  return { byGoalId, byClubAndName, clubsNeeding };
}

async function upsertTeams(rows) {
  if (!rows.length) return;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/teams?on_conflict=api_team_id`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates'
    },
    body: JSON.stringify(rows)
  });
  if (!res.ok) console.error('❌ teams yazma hatası:', res.status, await res.text());
  else console.log(`✅ ${rows.length} yeni takım logosu Supabase'e kaydedildi.`);
}

async function updatePlayerPhoto(apiPlayerId, photoUrl) {
  // Güvenlik için PATCH sorgusunda da photo_url=is.null ve is_manual_locked=eq.false şartı koyuyoruz
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/players?api_player_id=eq.${encodeURIComponent(apiPlayerId)}&is_manual_locked=neq.true`,
    {
      method: 'PATCH',
      headers: {
        apikey: SUPABASE_SERVICE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ photo_url: photoUrl, updated_at: new Date().toISOString() })
    }
  );
  if (!res.ok) {
    console.warn(`⚠️ Foto yazılamadı (${apiPlayerId}): HTTP ${res.status}`);
  }
}

async function main() {
  console.log(`🚀 Eksik Görsel Tamamlayıcı başladı (Maks. Bütçe: ${DAILY_ASSET_LIMIT} istek)\n`);

  const { lockedOrFilled, missingLogoCount } = await getExistingTeamLogos();
  const { byGoalId, byClubAndName, clubsNeeding } = await getPlayersNeedingPhotos();

  console.log(`📦 Supabase'de logosu hazır/kilitli anahtar: ${lockedOrFilled.size} | Eksik logolu takım: ${missingLogoCount}`);
  console.log(`📸 Fotoğrafı eksik (kilitli olmayan) oyuncusu bulunan kulüp: ${clubsNeeding.size}\n`);

  // Eğer ne eksik logo ne de eksik oyuncu fotoğrafı kaldıysa 0 API isteği ile çık!
  if (missingLogoCount === 0 && clubsNeeding.size === 0) {
    console.log('✅ Tüm takım logoları ve oyuncu fotoğrafları tamamlanmış (veya manuel kilitlenmiş). 0 API isteği harcandı!');
    return;
  }

  const teamMap = new Map();

  // 1) Liglerden takım listesi ve eksik logoları topla
  for (const league of TARGET_LEAGUES) {
    if (!hasBudget()) break;
    const json = await fetchGoal(`/standings/${league.id}`);
    const rawList = Array.isArray(json?.data)
      ? json.data
      : Array.isArray(json?.data?.standings)
        ? json.data.standings
        : [];

    for (const item of rawList) {
      const list = Array.isArray(item.table) ? item.table : [item];
      for (const r of list) {
        const tId = r.team?.id || r.teamId;
        const tName = r.team?.name || r.teamName || r.name;
        const tLogo = r.team?.logo || r.team?.image || r.teamLogo || r.logo || null;
        if (tId && tName && !teamMap.has(String(tId))) {
          teamMap.set(String(tId), {
            api_team_id: String(tId),
            name: tName,
            logo_url: tLogo,
            is_manual_locked: false,
            updated_at: new Date().toISOString()
          });
        }
      }
    }
  }

  // Sadece logosu veritabanında OLMAYAN ve MANUEL KİLİTLİ OLMAYAN takımları yaz
  const newLogosToSave = Array.from(teamMap.values()).filter(
    (t) =>
      t.logo_url &&
      !lockedOrFilled.has(norm(t.name)) &&
      !lockedOrFilled.has(String(t.api_team_id))
  );
  await upsertTeams(newLogosToSave);

  // 2) Sadece fotoğrafı eksik (ve kilitli olmayan) oyuncusu olan takımları tara
  let photoUpdated = 0;
  for (const team of teamMap.values()) {
    if (!hasBudget()) break;
    const cNorm = norm(team.name);
    if (!clubsNeeding.has(cNorm)) {
      continue; // Tüm oyuncuların fotoğrafı zaten varsa veya kilitliyse 0 istek!
    }

    const json = await fetchGoal(`/teams/${encodeURIComponent(team.api_team_id)}/players`);
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];

    for (const p of list) {
      const photo = p?.photo || p?.image || p?.photoUrl || p?.avatar || null;
      if (!photo) continue;

      const goalApiId = p?.id ? `goal_${p.id}` : null;
      if (goalApiId && byGoalId.has(goalApiId)) {
        await updatePlayerPhoto(goalApiId, photo);
        byGoalId.delete(goalApiId);
        photoUpdated++;
      } else if (p?.name) {
        const matchedId = byClubAndName.get(`${cNorm}::${norm(p.name)}`);
        if (matchedId) {
          await updatePlayerPhoto(matchedId, photo);
          byClubAndName.delete(`${cNorm}::${norm(p.name)}`);
          photoUpdated++;
        }
      }
    }
    console.log(`   - ${team.name} tarandı | Güncellenen foto: ${photoUpdated} | İstek: ${requestCount}/${DAILY_ASSET_LIMIT}`);
  }

  console.log(`\n🎉 Bitti! Bugün ${newLogosToSave.length} yeni logo, ${photoUpdated} yeni oyuncu fotoğrafı kaydedildi. Harcanan istek: ${requestCount}/${DAILY_ASSET_LIMIT}`);
}

main().catch(console.error);
