// espn-live.js
// Sitede olmayan ligler için ESPN canlı skor + anlık puan/averaj hesaplama modülü

const ESPN_LEAGUES = {
  'Süper Lig': 'tur.1',
  'UEFA Avrupa Ligi': 'uefa.europa',
  'UEFA Konferans Ligi': 'uefa.europa.conf',
  'İskoçya Premiership': 'sco.1',
  'Belçika Pro League': 'bel.1',
  'Avusturya Bundesliga': 'aut.1',
  'İsviçre Super League': 'sui.1',
  'Yunanistan Super League': 'gre.1',
  'Rusya Premier Liga': 'rus.1',
  'Danimarka Superliga': 'den.1',
  'Norveç Eliteserien': 'nor.1',
  'İsveç Allsvenskan': 'swe.1',
  'La Liga 2': 'esp.2',
  'Serie B': 'ita.2',
  '2. Bundesliga': 'ger.2',
  'Ligue 2': 'fra.2',
  'Suudi Pro Ligi': 'ksa.1',
  'MLS': 'usa.1',
  'Arjantin Primera División': 'arg.1',
  'Meksika Liga MX': 'mex.1',
  'Japonya J1 League': 'jpn.1'
};

let liveRefreshTimer = null;

async function fetchLiveEspnStandings(leagueName) {
  const slug = ESPN_LEAGUES[leagueName];
  if (!slug) return null;

  try {
    const [stRes, sbRes] = await Promise.all([
      fetch(`https://site.api.espn.com/apis/v2/sports/soccer/${slug}/standings`),
      fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/scoreboard`)
    ]);

    if (!stRes.ok || !sbRes.ok) throw new Error('ESPN yanıt vermedi');

    const stData = await stRes.json();
    const sbData = await sbRes.json();

    const entries = stData?.children?.[0]?.standings?.entries || [];
    const teamMap = new Map();

    const getStat = (stats, name) => {
      const found = (stats || []).find(s => s.name === name);
      return found ? Number(found.value) : 0;
    };

    const table = entries.map(entry => {
      const row = {
        team: entry.team.displayName,
        teamId: entry.team.id,
        played: getStat(entry.stats, 'gamesPlayed'),
        won: getStat(entry.stats, 'wins'),
        drawn: getStat(entry.stats, 'ties'),
        lost: getStat(entry.stats, 'losses'),
        gf: getStat(entry.stats, 'pointsFor'),
        ga: getStat(entry.stats, 'pointsAgainst'),
        gd: getStat(entry.stats, 'pointDifferential'),
        pts: getStat(entry.stats, 'points'),
        isLive: false,
        liveScore: null
      };
      teamMap.set(entry.team.id, row);
      return row;
    });

    const events = sbData?.events || [];
    for (const ev of events) {
      const state = ev?.status?.type?.state;
      if (state !== 'in') continue;

      const comp = ev?.competitions?.[0];
      const home = comp?.competitors?.find(c => c.homeAway === 'home');
      const away = comp?.competitors?.find(c => c.homeAway === 'away');
      if (!home || !away) continue;

      const hScore = parseInt(home.score, 10) || 0;
      const aScore = parseInt(away.score, 10) || 0;

      const hRow = teamMap.get(home.team.id);
      const aRow = teamMap.get(away.team.id);

      if (hRow && aRow) {
        hRow.played += 1; aRow.played += 1;
        hRow.gf += hScore; hRow.ga += aScore; hRow.gd = hRow.gf - hRow.ga;
        aRow.gf += aScore; aRow.ga += hScore; aRow.gd = aRow.gf - aRow.ga;

        if (hScore > aScore) {
          hRow.won += 1; hRow.pts += 3; aRow.lost += 1;
        } else if (aScore > hScore) {
          aRow.won += 1; aRow.pts += 3; hRow.lost += 1;
        } else {
          hRow.drawn += 1; hRow.pts += 1; aRow.drawn += 1; aRow.pts += 1;
        }

        hRow.isLive = true; aRow.isLive = true;
        hRow.liveScore = `${hScore}-${aScore}`;
        aRow.liveScore = `${aScore}-${hScore}`;
      }
    }

    table.sort((a, b) => {
      if (b.pts !== a.pts) return b.pts - a.pts;
      if (b.gd !== a.gd) return b.gd - a.gd;
      return b.gf - a.gf;
    });

    return table;
  } catch (err) {
    console.error(`[ESPN] ${leagueName} hatası:`, err);
    return null;
  }
}

// 30 saniyede bir canlı yenileme başlatır
function startLiveRefresh(leagueName, renderCallback) {
  stopLiveRefresh();
  if (!ESPN_LEAGUES[leagueName]) return;

  liveRefreshTimer = setInterval(async () => {
    const updated = await fetchLiveEspnStandings(leagueName);
    if (updated && typeof renderCallback === 'function') {
      renderCallback(updated);
    }
  }, 30000);
}

function stopLiveRefresh() {
  if (liveRefreshTimer) {
    clearInterval(liveRefreshTimer);
    liveRefreshTimer = null;
  }
}
