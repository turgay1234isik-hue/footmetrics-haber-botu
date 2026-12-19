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

async function run() {
  for (const source of RSS_FEEDS) {
    const feed = await parser.parseURL(source.url);
    const latestItems = feed.items.slice(0, 5);

    for (const item of latestItems) {
      const title = item.title.split(' - ')[0].trim();
      const body = item.contentSnippet
        ? item.contentSnippet.slice(0, 140) + '...'
        : 'Detaylar ve güncel transfer gelişmeleri için haberi inceleyin.';
      const date = new Date(item.pubDate || Date.now()).toLocaleDateString('tr-TR');

      const { data: existing } = await supabase
        .from('news')
        .select('id')
        .eq('title', title)
        .maybeSingle();

      if (!existing) {
        const { error } = await supabase.from('news').insert([
          { tag: source.tag, title, body, date }
        ]);
        if (error) console.error('Kayıt hatası:', error.message);
        else console.log('Eklendi:', title);
      }
    }
  }
}

run().catch(console.error);
