// ─── MISTI'X Astroloji Worker (Cloudflare) ───────────────────────────────────
// FreeAstroAPI anahtarını tarayıcıdan saklayan küçük ara sunucu. Site, giriş
// yapmış kullanıcının Firebase kimlik belirteciyle (ID token) buraya istek atar;
// Worker belirteci doğrular, FreeAstroAPI'yi çağırır ve sonucu döndürür.
// Sonucu Firebase'e site kendisi yazar (astro-client.js).
//
// Cloudflare'da tanımlanacaklar (Settings → Variables and Secrets):
//   FREEASTRO_API_KEY  (Secret)  FreeAstroAPI anahtarı
//   FIREBASE_PROJECT_ID (Text)   tarotistan-a6143
//
// Uç noktalar (POST, JSON gövde: { birthInfo }):
//   /natal    → { chart, svg }      doğum haritası verisi + SVG çark (2 istek)
//   /transit  → { sections }        günlük transit yorumu, İngilizce (1 istek)
// ─────────────────────────────────────────────────────────────────────────────

const API_BASE = 'https://api.freeastroapi.com';
const ALLOWED_ORIGINS = ['https://gokhanlones.github.io'];
const JWK_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export default {
    async fetch(request, env) {
        const origin = request.headers.get('Origin') || '';
        const cors = {
            'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            'Access-Control-Max-Age': '86400',
            'Vary': 'Origin'
        };
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        const json = (body, status = 200) =>
            new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

        if (request.method !== 'POST') return json({ error: 'POST bekleniyor' }, 405);
        if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: 'İzin verilmeyen kaynak' }, 403);

        try {
            const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
            await verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID);
        } catch (e) {
            return json({ error: 'Kimlik doğrulanamadı: ' + e.message }, 401);
        }

        let b;
        try { b = (await request.json()).birthInfo; } catch { return json({ error: 'Geçersiz JSON' }, 400); }
        if (!isComplete(b)) return json({ error: 'Doğum bilgisi eksik' }, 400);

        const path = new URL(request.url).pathname;
        try {
            if (path === '/natal') {
                const data = await callApi(env, '/api/v1/natal/calculate', natalBody(b, {
                    house_system: 'placidus', zodiac_type: 'tropical',
                    include_features: ['chiron', 'lilith', 'true_node']
                }), 'json');
                const svg = await callApi(env, '/api/v1/natal/chart/', natalBody(b, {
                    house_system: 'placidus', zodiac_type: 'tropical', format: 'svg', theme_type: 'light'
                }), 'text');
                return json({ chart: pickChart(data), svg: extractSvg(svg) });
            }
            if (path === '/transit') {
                const data = await callApi(env, '/api/v1/transits/calculate', {
                    natal: natalBody(b, {}),
                    transit_date: new Date().toISOString().slice(0, 16),
                    current_city: b.place || b.city, current_lat: b.latitude, current_lng: b.longitude,
                    tz_str: b.timezone || 'AUTO'
                }, 'json');
                return json({ sections: extractSections(data) });
            }
            return json({ error: 'Bilinmeyen adres' }, 404);
        } catch (e) {
            return json({ error: e.message }, e.status === 429 ? 429 : 502);
        }
    }
};

function isComplete(b) {
    return !!(b && b.day && b.month && b.year && (b.place || b.city) &&
        typeof b.latitude === 'number' && typeof b.longitude === 'number' &&
        Number.isInteger(b.hour) && Number.isInteger(b.minute));
}

function natalBody(b, extra) {
    return {
        year: b.year, month: b.month, day: b.day, hour: b.hour, minute: b.minute, time_known: true,
        city: b.place || b.city, lat: b.latitude, lng: b.longitude, tz_str: b.timezone || 'AUTO',
        ...extra
    };
}

async function callApi(env, path, body, kind) {
    const res = await fetch(API_BASE + path, {
        method: 'POST',
        headers: { 'x-api-key': (env.FREEASTRO_API_KEY || '').trim(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    const text = await res.text();
    if (!res.ok) {
        const err = new Error(`FreeAstroAPI ${res.status}: ${text.slice(0, 200)}`);
        err.status = res.status;
        throw err;
    }
    return kind === 'json' ? JSON.parse(text) : text;
}

function pickChart(data) {
    const d = data && data.data ? data.data : data;
    return { planets: d.planets || [], houses: d.houses || [], angles: d.angles || null, aspects: d.aspects || [] };
}

function extractSvg(text) {
    let svg = (text || '').trim();
    if (svg.startsWith('{')) { const j = JSON.parse(svg); svg = j.svg || (j.data && j.data.svg) || ''; }
    return svg.includes('<svg') ? svg : null;
}

function extractSections(data) {
    const sections = (data.interpretation && data.interpretation.sections) || {};
    const out = [];
    for (const list of Object.values(sections)) {
        if (!Array.isArray(list)) continue;
        for (const item of list) if (item && item.body) out.push({ key: item.key || '', title: item.title || '', body: item.body });
    }
    return out;
}

// ─── Firebase ID token doğrulama (RS256, Google'ın açık anahtarlarıyla) ──────
let jwkCache = { keys: null, until: 0 };

function b64urlToBytes(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}

async function getJwks() {
    if (jwkCache.keys && Date.now() < jwkCache.until) return jwkCache.keys;
    const res = await fetch(JWK_URL);
    const body = await res.json();
    const maxAge = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
    jwkCache = { keys: body.keys || [], until: Date.now() + (maxAge ? +maxAge[1] * 1000 : 3600000) };
    return jwkCache.keys;
}

async function verifyFirebaseToken(token, projectId) {
    if (!token || !projectId) throw new Error('belirteç yok');
    const [h, p, s] = token.split('.');
    if (!s) throw new Error('biçim hatalı');
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h)));
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(p)));
    if (header.alg !== 'RS256') throw new Error('algoritma');
    const jwk = (await getJwks()).find(k => k.kid === header.kid);
    if (!jwk) throw new Error('anahtar bulunamadı');
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(s), new TextEncoder().encode(h + '.' + p));
    if (!ok) throw new Error('imza geçersiz');
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp < now) throw new Error('süresi dolmuş');
    if (payload.iat > now + 300) throw new Error('zaman hatalı');
    if (payload.aud !== projectId || payload.iss !== 'https://securetoken.google.com/' + projectId) throw new Error('proje uyuşmuyor');
    if (!payload.sub) throw new Error('kullanıcı yok');
    return payload.sub;
}
