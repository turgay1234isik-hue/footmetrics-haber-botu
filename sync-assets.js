// sync-assets.js
// Node 22/24 yerleşik fetch kullanır, ekstra paket (dotenv vb.) gerektirmez.
// Sadece senede bir kez (veya eksik görselleri tamamlamak için) çalıştırılır.
// Çalıştırma: node sync-assets.js

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const GOAL_API_KEY = process.env.GOAL_API_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !GOAL_API_KEY) {
  console.error('❌ Eksik değişken! SUPABASE_URL, SUPABASE_SERVICE_KEY ve GOAL_API_KEY tanımlı olmalı.');
  process.exit(1);
}

// Senin sync-football.js'deki lig listesinin aynısı (Sadece Süper Lig + Tier 1 ile başlıyoruz)
// İstersen diğer ligleri de sonra ekleyebiliriz.
const TARGET_LEAGUES = [
  { id: 'cmr77dw0q00eprx06rqew3m48', name: 'Trendyol Süper Lig' },
  { id: 'cmr77dw3900f6rx06tuqwft2d', name: 'UEFA Avrupa Ligi' },
  { id: 'cmr77dw3900f9rx06laad8onf', name: 'UEFA Konferans Ligi' }
];

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
let requestCount = 0;

async function fetchGoal(endpoint) {
  requestCount++;
  await sleep(1500); // Hız sınırına (429) takılmamak için 1.5 sn bekle
  const res = await fetch(`https://api.goal-api.com/v1${endpoint}`, {
    headers: { Authorization: `Bearer ${GOAL_API_KEY}` }
  });
  if (!res.ok) {
    console.warn(`⚠️ HTTP ${res.status} -> ${endpoint}`);
    return null;
  }
  return res.json();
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
  if (!res.ok) {
    console.error('❌ teams yazma hatası:', res.status, await res.text());
  } else {
    console.log(`✅ ${rows.length} takım logosu teams tablosuna kaydedildi.`);
  }
}

async function updatePlayerPhoto(apiPlayerId, photoUrl) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/players?api_player_id=eq.${encodeURIComponent(apiPlayerId)}`,
    {
      method: 'PATCH',
      headers: {
        apikey: SUPABASE_SERVICE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ photo_url: photoUrl })
    }
  );
  if (!res.ok) {
    console.warn(`⚠️ Oyuncu güncellenemedi (${apiPlayerId}):`, res.status);
  }
}

async function main() {
  console.log('🚀 Tek seferlik logo ve fotoğraf çekimi başlıyor...\n');
  const teamMap = new Map(); // api_team_id -> { api_team_id, name, logo_url }

  // 1) Liglerden takım ID'lerini ve logolarını al
  for (const league of TARGET_LEAGUES) {
    console.log(`📡 Taranıyor: ${league.name}...`);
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
            updated_at: new Date().toISOString()
          });
        }
      }
    }
  }

  const teamsToSave = Array.from(teamMap.values());
  console.log(`\n🛡️ Toplam ${teamsToSave.length} takım bulundu.`);
  await upsertTeams(teamsToSave);

  // 2) Her takımın oyuncularını ve fotoğraflarını çek
  console.log('\n⚽ Oyuncu fotoğrafları çekiliyor...');
  let photoUpdated = 0;

  for (const team of teamsToSave) {
    const json = await fetchGoal(`/teams/${encodeURIComponent(team.api_team_id)}/players`);
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];

    for (const p of list) {
      const photo = p?.photo || p?.image || p?.photoUrl || p?.avatar || null;
      if (p?.id && photo) {
        await updatePlayerPhoto(`goal_${p.id}`, photo);
        photoUpdated++;
      }
    }
    console.log(`   - ${team.name} tarandı (Toplam istek: ${requestCount})`);
  }

  console.log(`\n🎉 Bitti! ${photoUpdated} oyuncunun fotoğrafı güncellendi. Toplam GOAL API isteği: ${requestCount}`);
}

main().catch(console.error);
