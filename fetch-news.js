const Parser = require('rss-parser');
const { createClient } = require('@supabase/supabase-js');

const parser = new Parser({
  timeout: 10000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/rss+xml, application/xml, text/xml, */*'
  }
});

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Tüm spor dallarını ve transferleri kapsayan doğrudan RSS kaynakları
const RSS_FEEDS = [
  { sourceName: 'Sporx', tag: 'SPOR', url: 'https://www.sporx.com/rss/futbol.xml' },
  { sourceName: 'Sporx', tag: 'TRANSFER', url: 'https://www.sporx.com/rss/transfer.xml' },
  { sourceName: 'Sporx', tag: 'BASKETBOL', url: 'https://www.sporx.com/rss/basketbol.xml' },
  { sourceName: 'TRT Spor', tag: 'SPOR', url: 'https://www.trtspor.com.tr/rss/futbol.rss' },
  { sourceName: 'TRT Spor', tag: 'TRANSFER', url: 'https://www.trtspor.com.tr/rss/transfer.rss' },
  { sourceName: 'NTV Spor', tag: 'SPOR', url: 'https://www.ntvspor.net/rss/kategori/futbol' },
  { sourceName: 'Habertürk', tag: 'SPOR', url: 'https://www.haberturk.com/rss/spor.xml' },
  { sourceName: 'Fanatik', tag: 'SPOR', url: 'https://www.fanatik.com.tr/rss/futbol' },
  { sourceName: 'Fotomaç', tag: 'SPOR', url: 'https://www.fotomac.com.tr/rss/anasayfa.xml' },
  { sourceName: 'A Spor', tag: 'SPOR', url: 'https://www.aspor.com.tr/rss/futbol.xml' },
  { sourceName: 'Milliyet Skorer', tag: 'SPOR', url: 'https://www.milliyet.com.tr/rss/rssnew/skorer.xml' },
  { sourceName: 'Hürriyet Spor', tag: 'SPOR', url: 'https://www.hurriyet.com.tr/rss/spor' },
  { sourceName: 'Sabah Spor', tag: 'SPOR', url: 'https://www.sabah.com.tr/rss/spor.xml' },
  { sourceName: 'Sözcü Skor', tag: 'SPOR', url: 'https://www.sozcu.com.tr/rss/spor.xml' },
  { sourceName: 'Yeni Şafak Spor', tag: 'SPOR', url: 'https://www.yenisafak.com/rss?xml=spor' }
];

const TRANSFER_KEYWORDS = /transfer|bonservis|sözleşme|imza|kiralık|teklif|anlaştı|kadrosuna kattı|gündeminde|ayrılık|bonservisi/i;
const BASKETBALL_KEYWORDS = /basketbol|euroleague|nba|potanın|bsl|fenerbahçe beko|anadolu efes/i;
const VOLLEYBALL_KEYWORDS = /voleybol|sultanlar ligi|efeler ligi|filenin sultanları|filenin efeleri/i;
const TENNIS_KEYWORDS = /tenis|wimbledon|roland garros|avustralya açık|abd açık|atp|wta/i;
const MOTORSPORT_KEYWORDS = /formula 1|\bf1\b|motogp|grand prix|verstappen|hamilton|leclerc/i;
const ESPORTS_KEYWORDS = /espor|e-spor|valorant|league of legends|cs2|counter-strike/i;
const SUPERLIG_KEYWORDS = /süper lig|galatasaray|fenerbahçe|beşiktaş|trabzonspor|başakşehir|konyaspor|samsunspor|göztepe|eyüpspor|antalyaspor|kasımpaşa|alanyaspor/i;

function decodeHtml(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decodeHtml(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function detectTag(defaultTag, title, body) {
  const combined = `${title} ${body}`;
  if (defaultTag === 'TRANSFER' || TRANSFER_KEYWORDS.test(combined)) return 'TRANSFER';
  if (BASKETBALL_KEYWORDS.test(combined)) return 'BASKETBOL';
  if (VOLLEYBALL_KEYWORDS.test(combined)) return 'VOLEYBOL';
  if (TENNIS_KEYWORDS.test(combined)) return 'TENİS';
  if (MOTORSPORT_KEYWORDS.test(combined)) return 'MOTOR SPORLARI';
  if (ESPORTS_KEYWORDS.test(combined)) return 'ESPOR';
  if (SUPERLIG_KEYWORDS.test(combined)) return 'SÜPER LİG';
  return defaultTag || 'SPOR';
}

// Doğrudan haber sayfasına gidip tam metni ve kapak fotoğrafını (og:image) çeker
async function fetchArticleDetails(url) {
  if (!url) return { fullText: '', imageUrl: '' };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'tr-TR,tr;q=0.9'
      }
    });
    clearTimeout(timer);
    if (!res.ok) return { fullText: '', imageUrl: '' };

    const html = await res.text();

    const ogMatch =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const imageUrl = ogMatch ? decodeHtml(ogMatch[1]) : '';

    const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
    const scope = articleMatch ? articleMatch[1] : html;
    const pMatches = [...scope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)];

    const paragraphs = pMatches
      .map(m => stripTags(m[1]))
      .filter(text =>
        text.length > 45 &&
        !/çerez|cookie|gizlilik|abone ol|tüm hakları saklıdır|bildirimleri aç|reklam|uygulamamızı indirin/i.test(text)
      );

    const fullText = paragraphs.slice(0, 15).join('\n\n');
    return { fullText, imageUrl };
  } catch (_) {
    return { fullText: '', imageUrl: '' };
  }
}

async function run() {
  for (const source of RSS_FEEDS) {
    let feed;
    try {
      feed = await parser.parseURL(source.url);
    } catch (err) {
      console.warn(`RSS atlandı (${source.sourceName} - ${source.url}):`, err.message);
      continue;
    }

    // Her kaynaktan en güncel 4 haberi al
    const latestItems = (feed.items || []).slice(0, 4);

    for (const item of latestItems) {
      const title = stripTags(item.title || '').replace(/\s+-\s+[^-]+$/, '').trim();
      if (!title || title.length < 10) continue;

      const { data: existing } = await supabase
        .from('news')
        .select('id')
        .eq('title', title)
        .maybeSingle();

      if (existing) continue;

      const link = item.link || '';
      const rawSnippet = stripTags(item['content:encoded'] || item.content || item.contentSnippet || '');
      const { fullText, imageUrl } = await fetchArticleDetails(link);

      const body = fullText || rawSnippet || 'Detaylar ve güncel gelişmeler için haberi inceleyin.';
      const tag = detectTag(source.tag, title, body);
      const date = new Date(item.pubDate || Date.now()).toLocaleDateString('tr-TR');

      const fullPayload = {
        tag,
        title,
        body,
        date,
        reporter_name: source.sourceName,
        image_url: imageUrl || null,
        link: link || null
      };

      let { error } = await supabase.from('news').insert([fullPayload]);

      if (error && /column|schema/i.test(error.message)) {
        const fallback = await supabase.from('news').insert([
          { tag, title, body, date }
        ]);
        error = fallback.error;
      }

      if (error) console.error(`Kayıt hatası (${source.sourceName}):`, error.message);
      else console.log(`Eklendi [${source.sourceName} | ${tag}]:`, title);
    }
  }
}

run().catch(console.error);
