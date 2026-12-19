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

  // Önce flash modelleri dene
  found.sort((a, b) => (/flash/i.test(b.model) ? 1 : 0) - (/flash/i.test(a.model) ? 1 : 0));
  discoveredModels = found;
  return discoveredModels;
}

async function rewriteWithGemini(title, rawText) {
  if (!GEMINI_API_KEY) return rawText;
  const models = await discoverGeminiModels();
  if (models.length === 0) return rawText;

  const prompt = `Sen tarafsız bir spor editörüsün. Aşağıdaki spor haberini yeniden yaz.

KESİN KURALLAR:
1. Hiçbir yorum, tahmin, analiz veya haberde olmayan ek bilgi ekleme.
2. Tüm isimleri, kulüpleri, skorları, sayıları ve tarihleri %100 doğru koru.
3. Haber içinde geçen muhabir, gazeteci, ajans (AA, İHA, DHA vb.) ve yayınlayan site/kanal adlarını ("A Spor'un haberine göre" vb.) tamamen çıkar.
4. Haber metnindeki zaman kipini olgulara uygun tut; maç bitmiş veya ertelenmişse "devam ediyor" gibi anlık ifadeleri haber diline çevir.
5. Cümle sonlarından sonra boşluk bırak; giriş, gelişme ve sonuç düzeninde 3-4 paragraf yaz. Markdown başlığı (#) ekleme.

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
          generationConfig: { temperature: 0.2 }
        })
      });

      if (res.status === 404 || res.status === 400) continue;
      if (!res.ok) {
        console.warn(`Gemini API hatası (${modelCfg.model}): ${res.status}`);
        continue;
      }

      const data = await res.json();
      const rewritten = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (rewritten && rewritten.length > 200) {
        // Çalışan modeli en başa sabitle
        discoveredModels = [modelCfg, ...models.filter(x => x.model !== modelCfg.model || x.version !== modelCfg.version)];
        return cleanArticleText(rewritten);
      }
    } catch (_) {}
  }

  return rawText;
}
