const Parser = require('rss-parser');
const { createClient } = require('@supabase/supabase-js');

const parser = new Parser({
  timeout: 7000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'application/rss+xml, application/xml, text/xml, */*'
  }
});

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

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

const SPORTS_POSITIVE_FILTER = /maç|gol|lig|kulüp|teknik direktör|futbol|basketbol|voleybol|tenis|transfer|puan|skor|kadro|turnuva|şampiyon|forma|hakem|stadyum|penaltı|ofsayt|kırmızı kart|sarı kart|galatasaray|fenerbahçe|beşiktaş|trabzonspor|premier lig|la liga|serie a|bundesliga|uefa|fifa|euroleague|nba|formula 1|\bf1\b|motogp|atp|wta|espor|e-spor/i;
const LIVE_STREAM_JUNK = /bein sports|\bizle\b|\bcanlı\b/i;

const TRANSFER_KEYWORDS = /transfer|bonservis|sözleşme|imza|kiralık|teklif|anlaştı|kadrosuna kattı|gündeminde|ayrılık|bonservisi/i;
const BASKETBALL_KEYWORDS = /basketbol|euroleague|nba|potanın|bsl|fenerbahçe beko|anadolu efes/i;
const VOLLEYBALL_KEYWORDS = /voleybol|sultanlar ligi|efeler ligi|filenin sultanları|filenin efeleri/i;
const TENNIS_KEYWORDS = /tenis|wimbledon|roland garros|avustralya açık|abd açık|atp|wta/i;
const MOTORSPORT_KEYWORDS = /formula 1|\bf1\b|motogp|grand prix|verstappen|hamilton|leclerc/i;
const ESPORTS_KEYWORDS = /espor|e-spor|valorant|league of legends|cs2|counter-strike/i;
const SUPERLIG_KEYWORDS = /süper lig|galatasaray|fenerbahçe|beşiktaş|trabzonspor|başakşehir|konyaspor|samsunspor|göztepe|eyüpspor|antalyaspor|kasımpaşa|alanyaspor/i;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function decodeHtml(str) {
  const entities = {
    '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'", '&nbsp;': ' ',
    '&ccedil;': 'ç', '&Ccedil;': 'Ç', '&ouml;': 'ö', '&Ouml;': 'Ö', '&uuml;': 'ü', '&Uuml;': 'Ü',
    '&rsquo;': '’', '&lsquo;': '‘', '&rdquo;': '”', '&ldquo;': '“', '&hellip;': '...', '&ndash;': '-', '&mdash;': '—'
  };
  return String(str || '')
    .replace(/&[a-zA-Z0-9#]+;/g, m => entities[m] || m)
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTags(html) {
  return decodeHtml(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/([.!?])([A-ZÇĞİÖŞÜ])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanArticleText(text) {
  return String(text || '')
    .replace(/Font Boyutu[\s\S]*?Oluşturulma Tarihi:[^\n]+/gi, '')
    .replace(/Yazıyı Büyüt|Yazıyı Küçült|Paylaş NSosyal|Linki Kopyala|Flipboard|Whatsapp|Linkedin/gi, '')
    .replace(/Devamı için tıklayınız\.?/gi, '')
    .replace(/^(Önceki haber|Sonraki haber):?.*$/gim, '')
    .replace(/([.!?])([A-ZÇĞİÖŞÜ])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractJsonLdBody(html) {
  const scripts = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const s of scripts) {
    try {
      const data = JSON.parse(s[1].trim());
      const items = Array.isArray(data) ? data : (data['@graph'] ? data['@graph'] : [data]);
      for (const item of items) {
        if (item && typeof item.articleBody === 'string' && item.articleBody.length > 300) {
          return cleanArticleText(decodeHtml(item.articleBody));
        }
      }
    } catch (_) {}
  }
  return '';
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

function parseTrDate(dateStr) {
  const parts = String(dateStr || '').split('.');
  if (parts.length !== 3) return null;
  const [day, month, year] = parts.map(Number);
  if (!day || !month || !year) return null;
  return new Date(year, month - 1, day);
}

async function cleanupOldNews(maxDays = 20) {
  const { data: rows, error } = await supabase.from('news').select('id, date');
  if (error || !rows || rows.length === 0) return;

  const cutoff = Date.now() - maxDays * 24 * 60 * 60 * 1000;
  const oldIds = rows
    .filter(row => {
      const parsed = parseTrDate(row.date);
      return parsed && parsed.getTime() < cutoff;
    })
    .map(row => row.id);

  if (oldIds.length === 0) {
    console.log(`Temizlenecek ${maxDays} günden eski haber yok.`);
    return;
  }

  const { error: deleteError } = await supabase.from('news').delete().in('id', oldIds);
  if (deleteError) console.error('Eski haber silme hatası:', deleteError.message);
  else console.log(`${oldIds.length} adet eski haber (>${maxDays} gün) silindi.`);
}

let discoveredModels = [];
let discoveryAttempted = false;

async function discoverGeminiModels() {
  if (discoveryAttempted) return discoveredModels;
  discoveryAttempted = true;
  if (!GEMINI_API_KEY) return [];

  const found = [];
  for (const version of ['v1beta', 'v1']) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/${version}/models?key=${GEMINI_API_KEY}`);
      if (!res.ok) continue;
      const data = await res.json();
      const models = Array.isArray(data?.models) ? data.models : [];

      for (const m of models) {
        if (
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          !/tts|audio|image|embedding|live|native|robotics|computer-use|veo|imagen/i.test(m.name || '')
        ) {
          found.push({ version, model: m.name.replace(/^models\//, '') });
        }
      }
    } catch (_) {}
  }

  found.sort((a, b) => (/flash/i.test(b.model) ? 1 : 0) - (/flash/i.test(a.model) ? 1 : 0));
  discoveredModels = found;
  console.log(`Keşfedilen uygun model sayısı: ${discoveredModels.length}`);
  return discoveredModels;
}

async function rewriteAndExtractWithGemini(title, rawText) {
  if (!GEMINI_API_KEY) return { notSports: false, body: rawText, rumor: null };
  const models = await discoverGeminiModels();
  if (models.length === 0) return { notSports: false, body: rawText, rumor: null };

  const prompt = `Sen tarafsız bir spor editörüsün. Aşağıdaki metni kontrol et ve SADECE geçerli JSON formatında yanıt ver.

KURALLAR:
1. Eğer metin spor haberi değilse (siyaset, ekonomi, magazin, adliye, hava durumu vb.): {"notSports": true} döndür.
2. Eğer spor haberiyse "body" alanında haberi yeniden yaz:
   - Hiçbir yorum/ek bilgi ekleme, tüm isimleri/kulüpleri/skorları koru.
   - Muhabir, gazeteci, ajans (AA, İHA, DHA) ve site/kanal adlarını ("A Spor'un haberine göre" vb.) tamamen çıkar.
   - 3-4 paragraf yaz, markdown başlığı (#) ekleme.
3. "rumor" alanı için:
   - Bu haberde HENÜZ BİTMEMİŞ, GÜNCEL bir futbolcu transfer söylentisi, görüşmesi veya teklifi var mı?
   - Eğer transfer RESMEN BİTTİYSE (KAP, imza attı, kadrosuna kattı) veya eski bir transferden bahsediliyorsa "rumor": null yap.
   - Eğer net bir hedef kulüp yoksa (sadece "Avrupa", "Süper Lig" yazıyorsa) "rumor": null yap.
   - Eğer net bir oyuncu ve hedef kulüp varsa şu formatta doldur:
     {
       "playerName": "Tam Ad Soyad (ör. Victor Osimhen)",
       "fromTeam": "Mevcut Kulüp (Ülke adı yazma, bilmiyorsan 'Mevcut kulüp')",
       "toTeam": "Hedef Kulüp (ör. Galatasaray)",
       "probability": 40-85 arası tam sayı,
       "status": "Kısa durum (ör. Teklif masada / Görüşmeler sürüyor / İlk temas)"
     }

İstenen JSON Formatı:
{
  "notSports": false,
  "body": "...",
  "rumor": null
}

Başlık: ${title}
Haber Metni:
${rawText}`;

  for (const modelCfg of models) {
    const url = `https://generativelanguage.googleapis.com/${modelCfg.version}/models/${modelCfg.model}:generateContent?key=${GEMINI_API_KEY}`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json'
          }
        })
      });

      if (res.status === 404 || res.status === 400) continue;
      if (!res.ok) {
        console.warn(`Gemini API hatası (${modelCfg.model}): ${res.status}`);
        continue;
      }

      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!text) continue;

      const parsed = JSON.parse(text);
      if (parsed.notSports) return { notSports: true, body: '', rumor: null };

      if (parsed.body && parsed.body.length > 200) {
        discoveredModels = [
          modelCfg,
          ...models.filter(x => x.model !== modelCfg.model || x.version !== modelCfg.version)
        ];
        return {
          notSports: false,
          body: cleanArticleText(parsed.body),
          rumor: parsed.rumor && parsed.rumor.playerName && parsed.rumor.toTeam ? parsed.rumor : null
        };
      }
    } catch (_) {}
  }

  return { notSports: false, body: rawText, rumor: null };
}

async function fetchArticleDetails(url) {
  if (!url) return { fullText: '', imageUrl: '' };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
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

    let fullText = extractJsonLdBody(html);

    const articleMatch =
      html.match(/<div[^>]+itemprop=["']articleBody["'][^>]*>([\s\S]*?)<\/div>/i) ||
      html.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
      html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
    const scope = articleMatch ? articleMatch[1] : html;
    const pMatches = [...scope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)];

    const paragraphs = pMatches
      .map(m => cleanArticleText(stripTags(m[1])))
      .filter(text =>
        text.length > 55 &&
        !/çerez|cookie|gizlilik|abone ol|tüm hakları saklıdır|bildirimleri aç|reklam|uygulamamızı indirin|font boyutu|paylaş|linki kopyala/i.test(text)
      );

    const pText = paragraphs.slice(0, 20).join('\n\n');
    if (pText.length > fullText.length) fullText = pText;

    return { fullText, imageUrl };
  } catch (_) {
    return { fullText: '', imageUrl: '' };
  }
}

async function run() {
  let addedCount = 0;
  let skippedExisting = 0;
  let skippedNonSports = 0;

  for (const source of RSS_FEEDS) {
    let feed;
    try {
      feed = await parser.parseURL(source.url);
    } catch (err) {
      console.warn(`RSS atlandı (${source.sourceName}):`, err.message);
      continue;
    }

    const latestItems = (feed.items || []).slice(0, 3);

    for (const item of latestItems) {
      const title = stripTags(item.title || '').replace(/\s+-\s+[^-]+$/, '').trim();
      if (!title || title.length < 10) continue;
      if (LIVE_STREAM_JUNK.test(title)) continue;

      const rawSnippet = cleanArticleText(stripTags(item['content:encoded'] || item.content || item.contentSnippet || ''));
      if (!SPORTS_POSITIVE_FILTER.test(`${title} ${rawSnippet}`)) {
        skippedNonSports++;
        continue;
      }

      const { data: existing } = await supabase
        .from('news')
        .select('id')
        .eq('title', title)
        .maybeSingle();

      if (existing) {
        skippedExisting++;
        continue;
      }

      const link = item.link || '';
      const { fullText, imageUrl } = await fetchArticleDetails(link);

      if (!fullText || fullText.length < 400) {
        console.log(`Atlandı (tam metin alınamadı - ${source.sourceName}):`, title);
        continue;
      }

      if (!SPORTS_POSITIVE_FILTER.test(fullText)) {
        skippedNonSports++;
        continue;
      }

      const aiResult = await rewriteAndExtractWithGemini(title, fullText);
      if (aiResult.notSports) {
        skippedNonSports++;
        console.log(`Atlandı (spor dışı - Gemini):`, title);
        continue;
      }

      const cleanBody = aiResult.body;
      const date = new Date(item.pubDate || Date.now()).toLocaleDateString('tr-TR');

      // Gemini gerçek ve güncel bir transfer söylentisi bulduysa Transfer Radarı tablosuna kaydet
      if (aiResult.rumor) {
        const { error: rumorErr } = await supabase.from('transfer_rumors').upsert(
          {
            player_name: aiResult.rumor.playerName,
            from_team: aiResult.rumor.fromTeam || 'Mevcut kulüp',
            to_team: aiResult.rumor.toTeam,
            probability: Math.min(90, Math.max(20, Number(aiResult.rumor.probability) || 50)),
            status: aiResult.rumor.status || 'Transfer konuşuluyor',
            news_date: date,
            updated_at: new Date().toISOString()
          },
          { onConflict: 'player_name' }
        );
        if (rumorErr) console.error('Radar kayıt hatası:', rumorErr.message);
        else console.log(`Radar güncellendi: ${aiResult.rumor.playerName} -> ${aiResult.rumor.toTeam}`);
      }

      const tag = detectTag(source.tag, title, cleanBody);

      const fullPayload = {
        tag,
        title,
        body: cleanBody,
        date,
        reporter_name: null,
        image_url: imageUrl || null,
        link: link || null
      };

      let { error } = await supabase.from('news').insert([fullPayload]);

      if (error && /column|schema/i.test(error.message)) {
        const fallback = await supabase.from('news').insert([
          { tag, title, body: cleanBody, date }
        ]);
        error = fallback.error;
      }

      if (error) console.error(`Kayıt hatası (${source.sourceName}):`, error.message);
      else {
        addedCount++;
        console.log(`Eklendi [${tag} | ${cleanBody.length} krk]:`, title);
      }

      await sleep(12000);
    }
  }

  console.log(`Özet: ${addedCount} yeni haber eklendi, ${skippedExisting} mevcut haber atlandı, ${skippedNonSports} spor dışı atlandı.`);
  await cleanupOldNews(20);
}

run().catch(console.error);
