const Parser = require('rss-parser');
const { createClient } = require('@supabase/supabase-js');

const parser = new Parser();
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const RSS_FEEDS = [
  {
    tag: 'TRANSFER',
    url: 'https://news.google.com/rss/search?q=futbol+transfer+Galatasaray+OR+Fenerbah%C3%A7e+OR+Be%C5%9Fikta%C5%9F+OR+Trabzonspor&hl=tr&gl=TR&ceid=TR:tr'
  },
  {
    tag: 'SÜPER LİG',
    url: 'https://news.google.com/rss/search?q=S%C3%BCper+Lig+futbol&hl=tr&gl=TR&ceid=TR:tr'
  }
];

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

// Haberin linkine gidip tam metni ve kapak fotoğrafını (og:image) çekmeye çalışır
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

    // og:image yakala
    const ogMatch =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const imageUrl = ogMatch ? decodeHtml(ogMatch[1]) : '';

    // <article> varsa onun içindeki paragrafları, yoksa sayfadaki tüm paragrafları al
    const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
    const scope = articleMatch ? articleMatch[1] : html;
    const pMatches = [...scope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)];

    const paragraphs = pMatches
      .map(m => stripTags(m[1]))
      .filter(text => text.length > 50 && !/çerez|cookie|gizlilik|abone ol|tüm hakları saklıdır/i.test(text));

    const fullText = paragraphs.slice(0, 12).join('\n\n');
    return { fullText, imageUrl };
  } catch (_) {
    return { fullText: '', imageUrl: '' };
  }
}

async function run() {
  for (const source of RSS_FEEDS) {
    const feed = await parser.parseURL(source.url);
    const latestItems = feed.items.slice(0, 8);

    for (const item of latestItems) {
      const titleParts = String(item.title || '').split(' - ');
      const title = titleParts[0].trim();
      if (!title) continue;

      // Kaynak/Kurum adını başlıktan veya RSS source alanından al (Örn: Habertürk, Sporx, Fanatik)
      const publisher =
        (item.source && (item.source._ || item.source)) ||
        (titleParts.length > 1 ? titleParts[titleParts.length - 1].trim() : '') ||
        'FootMetrics';

      // Önce aynı başlık var mı kontrol et
      const { data: existing } = await supabase
        .from('news')
        .select('id')
        .eq('title', title)
        .maybeSingle();

      if (existing) continue;

      const link = item.link || '';
      const rawSnippet = stripTags(item.contentSnippet || item.content || '');
      const { fullText, imageUrl } = await fetchArticleDetails(link);

      // Tam metin çekilebildiyse onu kullan, çekilemezse kesintisiz RSS metnini kullan
      const body = fullText || rawSnippet || 'Detaylar ve güncel transfer gelişmeleri için haberi inceleyin.';
      const date = new Date(item.pubDate || Date.now()).toLocaleDateString('tr-TR');

      // Supabase tablonda bu sütunlar varsa kaydeder; ekstra sütun yoksa sadece temel alanlarla tekrar dener
      const fullPayload = {
        tag: source.tag,
        title,
        body,
        date,
        reporter_name: publisher,
        image_url: imageUrl || null,
        link: link || null
      };

      let { error } = await supabase.from('news').insert([fullPayload]);

      if (error && /column|schema/i.test(error.message)) {
        // Tabloda image_url / reporter_name / link sütunları henüz yoksa temel haliyle kaydet
        const fallback = await supabase.from('news').insert([
          { tag: source.tag, title, body, date }
        ]);
        error = fallback.error;
      }

      if (error) console.error('Kayıt hatası:', error.message);
      else console.log(`Eklendi (${publisher}):`, title);
    }
  }
}

run().catch(console.error);
