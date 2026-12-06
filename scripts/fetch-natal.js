'use strict';

// ─── Doğum Haritası ve Günlük Gökyüzü (FreeAstroAPI) ─────────────────────────
// FreeAstroAPI anahtarı tarayıcıya konamaz, bu yüzden istekler buradan,
// GitHub Actions'ta (15 dakikada bir) atılır. Anahtar FREEASTRO_API_KEY
// repository secret'ında durur.
//
// 1) Doğum haritası: birth-sheet.js kaydederken users/{uid}.natalStatus =
//    'pending' yazar. Bu betik bekleyenleri alır, haritayı çeker ve
//    users/{uid}.natalChart'a yazar (natalStatus = 'ready' | 'error').
//    Doğum bilgisi değişmediyse yeniden istek atılmaz (natalChart.inputKey).
// 2) Günlük gökyüzü: günde bir kez gezegen konumlarını çekip
//    astroDaily/{YYYY-MM-DD} belgesine yazar. Transit açıları uygulamada,
//    kullanıcının kayıtlı haritasıyla karşılaştırılarak hesaplanır.
//
// Ücretsiz plan kotası küçük (200 istek), bu yüzden her çalıştırmada en fazla
// MAX_NATAL_PER_RUN harita çekilir.
// 4) Harita görseli: haritası hazır kullanıcılar için FreeAstroAPI'nin SVG
//    çarkı (/api/v1/natal/chart/) bir kez çekilip users/{uid}.natalChartSvg'ye
//    yazılır; doğum bilgisi değişirse (inputKey) yeniden çekilir.
// 3) Günlük harita yorumu: haritası hazır kullanıcılar için günde bir kez
//    transit yorumu çekilir (/api/v1/transits/calculate), Gemini ile Türkçeye
//    çevrilir ve users/{uid}.dailyReading'e yazılır. Belge her gün üzerine
//    yazılır, birikmez. Gemini anahtarı Firebase Remote Config'teki
//    gemini_api_key parametresinden okunur (sitenin kullandığı anahtar).
// ─────────────────────────────────────────────────────────────────────────────

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getRemoteConfig } = require('firebase-admin/remote-config');

const API_BASE = 'https://api.freeastroapi.com';
const MAX_NATAL_PER_RUN = 10;
const MAX_ATTEMPTS = 3;
const MAX_READINGS_PER_RUN = 20;
let GEMINI_KEY = '';
const READING_TZ = 'Europe/Istanbul';

const API_KEY = process.env.FREEASTRO_API_KEY;
if (!process.env.FIREBASE_SERVICE_ACCOUNT || !API_KEY) {
    console.error('FIREBASE_SERVICE_ACCOUNT veya FREEASTRO_API_KEY tanımlı değil.');
    process.exit(1);
}
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = getFirestore();

async function callApi(path, body) {
    // body yoksa GET (sorgu parametreleri path içinde)
    const res = await fetch(API_BASE + path, body === undefined
        ? { method: 'GET', headers: { 'x-api-key': API_KEY } }
        : { method: 'POST', headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) {
        const err = new Error(`FreeAstroAPI ${res.status}: ${text.slice(0, 300)}`);
        err.status = res.status;
        throw err;
    }
    return JSON.parse(text);
}

function isComplete(b) {
    return !!(b && b.day && b.month && b.year && (b.place || b.city) &&
        typeof b.latitude === 'number' && typeof b.longitude === 'number' &&
        Number.isInteger(b.hour) && Number.isInteger(b.minute));
}

// Haritayı etkileyen alanlar; değişmediyse yeniden çekmeye gerek yok.
function inputKey(b) {
    return [b.year, b.month, b.day, b.hour, b.minute,
        b.latitude.toFixed(4), b.longitude.toFixed(4), b.timezone || 'AUTO'].join('|');
}

// API yanıtından sadece kullandığımız alanları saklarız (belge boyutu için).
function pickChart(data) {
    const d = data && data.data ? data.data : data;
    return {
        planets: d.planets || [],
        houses: d.houses || [],
        angles: d.angles || null,
        aspects: d.aspects || []
    };
}

async function fetchNatal(b, withInterpretation) {
    return callApi('/api/v1/natal/calculate', {
        year: b.year, month: b.month, day: b.day,
        hour: b.hour, minute: b.minute, time_known: true,
        city: b.place || b.city,
        lat: b.latitude, lng: b.longitude,
        tz_str: b.timezone || 'AUTO',
        house_system: 'placidus',
        zodiac_type: 'tropical',
        include_features: ['chiron', 'lilith', 'true_node'],
        // Yorum metinleri ancak açıkça istenince gelir
        ...(withInterpretation ? { interpretation: { enable: true, style: 'improved' } } : {})
    });
}

async function processPendingNatal() {
    const pending = await db.collection('users')
        .where('natalStatus', '==', 'pending')
        .limit(MAX_NATAL_PER_RUN)
        .get();
    if (pending.empty) { console.log('Bekleyen doğum haritası yok.'); return; }

    let fetched = 0;
    for (const doc of pending.docs) {
        const user = doc.data();
        const b = user.birthInfo;
        if (!isComplete(b)) {
            await doc.ref.update({ natalStatus: 'incomplete' });
            continue;
        }
        const key = inputKey(b);
        if (user.natalChart && user.natalChart.inputKey === key) {
            await doc.ref.update({ natalStatus: 'ready' }); // değişiklik yok, kota harcama
            continue;
        }
        try {
            const chart = pickChart(await fetchNatal(b));
            await doc.ref.update({
                natalChart: { ...chart, inputKey: key, source: 'freeastroapi', fetchedAt: FieldValue.serverTimestamp() },
                natalStatus: 'ready',
                natalAttempts: 0,
                natalError: FieldValue.delete()
            });
            fetched++;
        } catch (err) {
            console.error(doc.id, err.message);
            if (err.status === 429) { console.error('Kota/limit doldu, durduruluyor.'); break; }
            const attempts = (user.natalAttempts || 0) + 1;
            await doc.ref.update({
                natalAttempts: attempts,
                natalStatus: attempts >= MAX_ATTEMPTS ? 'error' : 'pending',
                natalError: err.message.slice(0, 300)
            });
        }
    }
    console.log(`Doğum haritası çekildi: ${fetched}`);
}

// Günün gezegen konumları (Greenwich, 12:00 UTC), herkes için ortak.
async function processDailySky() {
    const now = new Date();
    const id = now.toISOString().slice(0, 10);
    const ref = db.collection('astroDaily').doc(id);
    if ((await ref.get()).exists) return;

    const data = await callApi('/api/v1/natal/calculate', {
        year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate(),
        hour: 12, minute: 0, time_known: true,
        city: 'Greenwich', lat: 51.4779, lng: 0, tz_str: 'UTC',
        include_features: ['chiron', 'lilith', 'true_node']
    });
    const chart = pickChart(data);
    await ref.set({
        date: id,
        planets: chart.planets,
        aspects: chart.aspects,
        source: 'freeastroapi',
        fetchedAt: FieldValue.serverTimestamp()
    });
    console.log(`Günlük gökyüzü kaydedildi: ${id}`);
}

// Günün tarihi Türkiye saatine göre (YYYY-MM-DD)
function todayLocal() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: READING_TZ }).format(new Date());
}

// "aspect.sun.trine.moon" ya da "Transit Sun Trine Natal Moon" → ikonlar için
// { a: 'sun', type: 'trine', b: 'moon' }. Önce anahtar, olmazsa İngilizce başlık denenir.
const PLANETS = ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto',
    'true_node', 'north_node', 'chiron', 'lilith'];
const ASPECTS = ['conjunction', 'opposition', 'trine', 'square', 'sextile'];
function parseAspect(key, title) {
    // "Transit Sun Square Natal Moon": a = transit gezegeni, b = doğum gezegeni
    const tw = String(title || '').toLowerCase().replace(/north node|true node/g, 'true_node').split(/[^a-z_]+/);
    const ti = tw.indexOf('transit'), ni = tw.indexOf('natal');
    if (ti >= 0 && ni >= 0) {
        const after = i => tw.slice(i + 1).find(w => PLANETS.includes(w));
        const type = tw.find(w => ASPECTS.includes(w));
        const a = after(ti), b = after(ni);
        if (a && b && type) return { a, type, b };
    }
    const m = /^aspect\.([a-z_]+)\.([a-z_]+)\.([a-z_]+)$/.exec(key || '');
    if (m) return { a: m[1], type: m[2], b: m[3] };
    for (const src of [key, title]) {
        const words = String(src || '').toLowerCase().replace(/north node|true node/g, 'true_node').split(/[^a-z_]+/);
        const planets = words.filter(w => PLANETS.includes(w));
        const type = words.find(w => ASPECTS.includes(w));
        if (planets.length >= 2 && type) return { a: planets[0], type, b: planets[1] };
    }
    return null;
}

// ─── Dereceler: gezegenin burçtaki yeri ve açının orb'u ─────────────────────
const SIGN_ORDER = ['Ari', 'Tau', 'Gem', 'Can', 'Leo', 'Vir', 'Lib', 'Sco', 'Sag', 'Cap', 'Aqu', 'Pis'];
const ASPECT_ANGLE = { conjunction: 0, sextile: 60, square: 90, trine: 120, opposition: 180 };
function absOf(p) {
    if (!p) return null;
    if (typeof p.abs_pos === 'number') return p.abs_pos;
    const si = SIGN_ORDER.indexOf(p.sign);
    return typeof p.pos === 'number' && si >= 0 ? si * 30 + p.pos : null;
}
function placeOf(p) {
    const abs = absOf(p);
    if (abs == null) return null;
    const n = ((abs % 360) + 360) % 360;
    return { sign: SIGN_ORDER[Math.floor(n / 30)], pos: Math.round((n % 30) * 100) / 100 };
}
// Yanıtta gezegen listelerini arar (id + konum alanları olan nesne dizileri).
// Yolunda "natal" geçmeyen ilk liste transit gezegenleri sayılır.
function findTransitPlanets(data) {
    let found = null;
    (function walk(v, path) {
        if (found || !v || typeof v !== 'object') return;
        if (Array.isArray(v)) {
            if (v.length && v.every(x => x && typeof x.id === 'string' && absOf(x) != null) && !/natal/i.test(path)) found = v;
            else v.forEach((x, i) => walk(x, path + '.' + i));
            return;
        }
        for (const [k, x] of Object.entries(v)) if (k !== 'interpretation') walk(x, path + '.' + k);
    })(data, '');
    return found;
}
function degreesFor(asp, transitPlanets, natalPlanets) {
    const tp = (transitPlanets || []).find(p => p.id === asp.a);
    const np = (natalPlanets || []).find(p => p.id === asp.b);
    const out = {};
    const a = placeOf(tp), b = placeOf(np);
    if (a) out.a = a;
    if (b) out.b = b;
    if (a && b && asp.type in ASPECT_ANGLE) {
        let sep = Math.abs(absOf(tp) - absOf(np)) % 360;
        if (sep > 180) sep = 360 - sep;
        const orb = Math.abs(sep - ASPECT_ANGLE[asp.type]);
        if (orb <= 12) out.orb = Math.round(orb * 10) / 10; // daha büyükse eşleşme yanlıştır, gösterme
    }
    return Object.keys(out).length ? out : null;
}

// Transit yorumundan başlık + metin listesi çıkarır.
// API'de "body" bazen düz metin değil nesne/dizi olarak geliyor; içindeki
// metinler birleştirilir (yoksa ekranda "[object Object]" çıkıyordu).
// Etiket gibi duran (boşluksuz, tireli) kısa metinler: "emotional-volatility" vb.
const SKIP_KEYS = ['tags', 'tag', 'keywords', 'themes', 'id', 'key', 'category', 'tone', 'created_at', 'updated_at'];
function isSlug(str) { return /^[\p{L}\d]+([-_][\p{L}\d]+)+$/u.test(String(str).trim()); }
function textOf(v) {
    if (v == null) return '';
    if (typeof v === 'string') return isSlug(v) ? '' : v.trim();
    if (typeof v === 'number') return '';
    if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join('\n\n');
    if (typeof v === 'object') {
        for (const k of ['text', 'content', 'body', 'summary', 'description']) {
            if (typeof v[k] === 'string' && v[k].trim()) return v[k].trim();
        }
        return Object.entries(v).filter(([k]) => !SKIP_KEYS.includes(k))
            .map(([, x]) => textOf(x)).filter(Boolean).join('\n\n');
    }
    return '';
}

// Gemini nadiren metnin içine Çince/Japonca karakter karıştırıyor; bunlar atılır.
const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
function cleanTr(str) {
    return String(str || '').replace(new RegExp(CJK.source, 'g'), '').split('\n')
        .filter(line => !isSlug(line)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function extractSections(data) {
    const sections = (data.interpretation && data.interpretation.sections) || {};
    const out = [];
    for (const list of Object.values(sections)) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
            // Açı maddelerinde metin "body" yerine "content" alanında gelir
            const body = item && textOf(item.body != null ? item.body : item.content);
            if (body) out.push({
                key: item.key || '', title: textOf(item.title), body,
                p1: item.p1, p2: item.p2, type: item.type
            });
        }
    }
    return out;
}

// JSON.parse; olmazsa geçersiz kaçışları (\x, \' vb.) ve kontrol karakterlerini onarıp tekrar dener
function parseLooseJson(text) {
    try { return JSON.parse(text); } catch (e) {
        const fixed = String(text)
            .replace(/\\'/g, "'")
            .replace(/\\(?!["\\\/bfnrtu])/g, '\\\\')
            .replace(/\\u(?![0-9a-fA-F]{4})/g, '\\\\u')
            .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
        return JSON.parse(fixed);
    }
}

async function translateWithGemini(sections, what) {
    sections = sections.map(({ title, body }, i) => ({ i, title, body }));
    const prompt = 'Aşağıdaki JSON, ' + (what || 'bir kişinin bugünkü transit astroloji yorumudur') + ' (İngilizce). ' +
        'Her öğenin "title" ve "body" alanlarını doğal, akıcı ve samimi bir Türkçeye çevir. ' +
        'Anlamı koru, ekleme veya çıkarma yapma. Gezegen ve açı adlarını Türkçe astroloji terimleriyle yaz ' +
        '(ör. Sun=Güneş, Moon=Ay, Trine=Üçgen, Square=Kare, Opposition=Karşıt, Conjunction=Kavuşum, Sextile=Altmışlık, ' +
        'Transit=Transit, Natal=Doğum). Yalnızca Türkçe yaz, başka dilden karakter kullanma. Aynı sırayla, aynı yapıda bir JSON dizisi döndür ve her öğenin "i" değerini aynen koru: [{"i": 0, "title": "...", "body": "..."}].\n\n' +
        JSON.stringify(sections);
    // Gemini bazen geçersiz JSON (hatalı kaçış karakteri vb.) döndürüyor:
    // önce onarmayı dener, olmazsa bir kez daha ister.
    async function ask() {
        const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
            method: 'POST',
            headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0.3, responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } }
            })
        });
        const data = await res.json();
        if (data.error) throw new Error('Gemini: ' + JSON.stringify(data.error).slice(0, 300));
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        return parseLooseJson(text || '[]');
    }
    let parsed, lastErr;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
        try { parsed = await ask(); } catch (e) { lastErr = e; console.log('Gemini yanıtı okunamadı, tekrar deneniyor:', e.message); }
    }
    if (!parsed) throw lastErr;
    if (!Array.isArray(parsed) || !parsed.length) throw new Error('Gemini boş yanıt döndü');
    return parsed.map((x, n) => ({ i: Number.isInteger(x.i) ? x.i : n, title: cleanTr(textOf(x.title)), body: cleanTr(textOf(x.body)) }))
        .filter(x => x.body);
}

async function processDailyReadings() {
    const template = await getRemoteConfig().getTemplate();
    const param = template.parameters && template.parameters.gemini_api_key;
    GEMINI_KEY = String((param && param.defaultValue && param.defaultValue.value) || '').trim();
    if (!GEMINI_KEY) { console.log("Remote Config'te gemini_api_key yok, günlük yorum atlandı."); return; }
    const today = todayLocal();
    const ready = await db.collection('users').where('natalStatus', '==', 'ready').get();
    const due = ready.docs.filter(d => {
        const r = d.data().dailyReading;
        const a = d.data().dailyReadingAttempts;
        const failedToday = a && a.date === today && a.count >= 2; // kota için günde en fazla 2 deneme
        // Bozuk yorum (nesne metni, etiket satırı, yabancı karakter) aynı gün yeniden üretilir
        const broken = r && Array.isArray(r.sections) && r.sections.some(x => {
            const b = String(x.body);
            return b.includes('[object Object]') || CJK.test(b) || b.split('\n').some(isSlug);
        });
        const old = r && (r.v || 1) < 2; // dereceler eklenmeden önce yazılmış yorum
        return (!(r && r.date === today) || broken || old) && !failedToday && isComplete(d.data().birthInfo);
    }).slice(0, MAX_READINGS_PER_RUN);
    if (!due.length) { console.log('Günlük yorumu bekleyen kullanıcı yok.'); return; }

    let done = 0;
    for (const doc of due) {
        const b = doc.data().birthInfo;
        await new Promise(r => setTimeout(r, 1100)); // ücretsiz plan: saniyede 1 istek
        try {
            const data = await callApi('/api/v1/transits/calculate', {
                natal: {
                    year: b.year, month: b.month, day: b.day, hour: b.hour, minute: b.minute,
                    time_known: true, city: b.place || b.city, lat: b.latitude, lng: b.longitude,
                    tz_str: b.timezone || 'AUTO'
                },
                transit_date: new Date().toISOString().slice(0, 16),
                current_city: b.place || b.city, current_lat: b.latitude, current_lng: b.longitude,
                tz_str: b.timezone || 'AUTO'
            });
            const sections = extractSections(data);
            if (!sections.length) throw new Error('Transit yanıtında yorum yok');
            const tr = await translateWithGemini(sections);
            const transitPlanets = findTransitPlanets(data);
            if (!transitPlanets) console.log('Transit gezegen konumları bulunamadı; yanıt alanları:', Object.keys(data).join(','));
            const natalPlanets = (doc.data().natalChart && doc.data().natalChart.planets) || [];
            // Çeviri aynı sırada döner; ikon bilgisi API anahtarından eklenir.
            tr.sort((x, y) => x.i - y.i).forEach(t => {
                const src = sections[t.i];
                const asp = src && parseAspect(src.key, src.title);
                if (asp) {
                    t.aspect = asp;
                    const deg = degreesFor(asp, transitPlanets, natalPlanets);
                    if (deg) t.degrees = deg;
                }
                delete t.i;
            });
            // Üzerine yazılır: her gün tek belge
            await doc.ref.update({
                dailyReading: { date: today, v: 2, sections: tr, source: 'freeastroapi+gemini', updatedAt: FieldValue.serverTimestamp() }
            });
            done++;
        } catch (err) {
            console.error(doc.id, err.message);
            const a = doc.data().dailyReadingAttempts;
            const count = (a && a.date === today ? a.count : 0) + 1;
            await doc.ref.update({ dailyReadingAttempts: { date: today, count } });
            if (err.status === 429) { console.error('FreeAstroAPI limiti doldu, durduruluyor.'); break; }
        }
    }
    console.log(`Günlük yorum yazıldı: ${done}`);
}

// ─── Doğum haritası yorumu: kişi başı bir kez çekilir, Türkçeye çevrilir ─────
const MAX_NATAL_READINGS_PER_RUN = 5;
const NATAL_BATCH = 15;          // Gemini'ye tek seferde gönderilen madde sayısı
const MAX_NATAL_READING_BYTES = 250 * 1024; // harita görseliyle aynı belgede durur

// "planet.sun.sign.taurus" / "planet.moon.house.4" → { planet: 'moon' }
function parsePlanetKey(key) {
    const m = /^(?:planet|point|angle)\.([a-z_]+)\./.exec(key || '');
    return m && PLANETS.includes(m[1]) ? m[1] : null;
}

async function processNatalReadings() {
    if (!GEMINI_KEY) return;
    const ready = await db.collection('users').where('natalStatus', '==', 'ready').get();
    const due = ready.docs.filter(d => {
        const u = d.data();
        if (!isComplete(u.birthInfo)) return false;
        if ((u.natalReadingAttempts || 0) >= MAX_ATTEMPTS) return false;
        return !u.natalReading || u.natalReading.inputKey !== inputKey(u.birthInfo);
    }).slice(0, MAX_NATAL_READINGS_PER_RUN);
    if (!due.length) { console.log('Doğum haritası yorumu bekleyen kullanıcı yok.'); return; }

    let done = 0;
    for (const doc of due) {
        const u = doc.data();
        await new Promise(r => setTimeout(r, 1100)); // ücretsiz plan: saniyede 1 istek
        try {
            const data = await fetchNatal(u.birthInfo, true);
            const d = data && data.data ? data.data : data;
            const sections = extractSections(d);
            if (!sections.length) throw new Error('Doğum haritası yanıtında yorum yok');
            const planets = d.planets || (u.natalChart && u.natalChart.planets) || [];
            const out = [];
            for (let s = 0; s < sections.length; s += NATAL_BATCH) {
                const part = sections.slice(s, s + NATAL_BATCH);
                const tr = await translateWithGemini(part, 'bir kişinin doğum haritası yorumudur');
                tr.sort((x, y) => x.i - y.i).forEach(t => {
                    const src = part[t.i];
                    if (!src) return;
                    const sec = { title: t.title, body: t.body };
                    let asp = src.p1 && src.p2 && ASPECTS.includes(String(src.type).toLowerCase())
                        ? { a: String(src.p1).toLowerCase(), type: String(src.type).toLowerCase(), b: String(src.p2).toLowerCase() }
                        : null;
                    if (!asp && /^aspect\./.test(src.key)) asp = parseAspect(src.key, src.title);
                    if (asp) {
                        sec.aspect = asp;
                        const deg = degreesFor(asp, planets, planets);
                        if (deg) sec.degrees = deg;
                    } else {
                        const planet = parsePlanetKey(src.key);
                        if (planet) {
                            sec.planet = planet;
                            const house = /\.house\.(\d+)$/.exec(src.key);
                            if (house) sec.house = Number(house[1]);
                            const place = placeOf(planets.find(p => p.id === planet));
                            if (place) sec.place = place;
                        }
                    }
                    out.push(sec);
                });
                await new Promise(r => setTimeout(r, 500));
            }
            while (out.length && Buffer.byteLength(JSON.stringify(out)) > MAX_NATAL_READING_BYTES) out.pop();
            if (!out.length) throw new Error('Çeviri boş döndü');
            await doc.ref.update({
                natalReading: { inputKey: inputKey(u.birthInfo), sections: out, source: 'freeastroapi+gemini', updatedAt: FieldValue.serverTimestamp() },
                natalReadingAttempts: 0
            });
            done++;
        } catch (err) {
            console.error(doc.id, err.message);
            await doc.ref.update({ natalReadingAttempts: (u.natalReadingAttempts || 0) + 1 });
            if (err.status === 429) { console.error('FreeAstroAPI limiti doldu, durduruluyor.'); break; }
        }
    }
    console.log(`Doğum haritası yorumu yazıldı: ${done}`);
}

// ─── Günlük burç yorumu: FreeAstroAPI'den burç başına günde bir kez ──────────
// Her burç için tek istek (en fazla 12/gün); Türkçeye çevrilip horoscopeDaily/{tarih}
// belgesinde saklanır ve o burçtaki her kullanıcının belgesine
// users/{uid}.dailyHoroscope = { date, sign, text } olarak kopyalanır.
const SUN_SIGNS = [
    ['aries', 'Koç', [3, 21], [4, 19]], ['taurus', 'Boğa', [4, 20], [5, 20]], ['gemini', 'İkizler', [5, 21], [6, 20]],
    ['cancer', 'Yengeç', [6, 21], [7, 22]], ['leo', 'Aslan', [7, 23], [8, 22]], ['virgo', 'Başak', [8, 23], [9, 22]],
    ['libra', 'Terazi', [9, 23], [10, 22]], ['scorpio', 'Akrep', [10, 23], [11, 21]], ['sagittarius', 'Yay', [11, 22], [12, 21]],
    ['capricorn', 'Oğlak', [12, 22], [1, 19]], ['aquarius', 'Kova', [1, 20], [2, 18]], ['pisces', 'Balık', [2, 19], [3, 20]]
];
// Ana sayfadaki getZodiacSign ile aynı tarih aralıkları
function sunSignOf(b) {
    const m = Number(b && b.month), d = Number(b && b.day);
    if (!m || !d) return null;
    const s = SUN_SIGNS.find(([, , [sm, sd], [em, ed]]) => (m === sm && d >= sd) || (m === em && d <= ed));
    return s ? s[0] : null;
}

async function processDailyHoroscopes() {
    if (!GEMINI_KEY) return;
    const today = todayLocal();
    const ref = db.collection('horoscopeDaily').doc(today);
    const snap = await ref.get();
    const texts = (snap.exists && snap.data().signs) || {};
    const users = await db.collection('users').get();
    const bySign = {};
    users.docs.forEach(d => {
        const sign = sunSignOf(d.data().birthInfo);
        if (sign) (bySign[sign] = bySign[sign] || []).push(d);
    });
    const attempts = (snap.exists && snap.data().attempts) || 0;
    const missing = Object.keys(bySign).filter(sign => !texts[sign]);
    if (missing.length && attempts < 2) { // günde en fazla 2 deneme
        const fetched = [];
        for (const sign of missing) {
            await new Promise(r => setTimeout(r, 1100)); // ücretsiz plan: saniyede 1 istek
            try {
                const data = await callApi(`/api/v2/horoscope/daily/sign?sign=${sign}&date=${today}&tz_str=${encodeURIComponent(READING_TZ)}&lang=en`);
                const c = (data && data.data ? data.data : data).content || {};
                const body = textOf(c.text);
                if (body) fetched.push({ sign, title: c.theme ? textOf(c.theme) : sign, body });
                else console.log('Burç yorumu boş geldi:', sign, JSON.stringify(data).slice(0, 200));
            } catch (err) {
                console.error('Burç yorumu alınamadı:', sign, err.message);
                if (err.status === 429) break;
            }
        }
        if (fetched.length) {
            try {
                const tr = await translateWithGemini(fetched, 'burçlar için günlük burç yorumlarıdır');
                tr.forEach(t => { const src = fetched[t.i]; if (src && t.body) texts[src.sign] = t.body; });
            } catch (err) { console.error('Burç yorumu çevrilemedi:', err.message); }
        }
        const stillMissing = missing.filter(sign => !texts[sign]);
        await ref.set({ date: today, signs: texts, attempts: stillMissing.length ? attempts + 1 : attempts, source: 'freeastroapi+gemini' });
    }
    let copied = 0;
    for (const [sign, docs] of Object.entries(bySign)) {
        if (!texts[sign]) continue;
        const signTr = SUN_SIGNS.find(s => s[0] === sign)[1];
        for (const d of docs) {
            const h = d.data().dailyHoroscope;
            if (h && h.date === today && h.sign === signTr && h.text === texts[sign]) continue;
            await d.ref.update({ dailyHoroscope: { date: today, sign: signTr, text: texts[sign], source: 'freeastroapi' } });
            copied++;
        }
    }
    console.log(`Günlük burç yorumu: ${Object.keys(texts).length} burç, ${copied} kullanıcıya yazıldı`);
}

// ─── Yıllık profeksiyon: kullanıcının içinde bulunduğu yıl ve 12 aylık dönemi ──
// Doğum gününden doğum gününe geçerli; dönem bitince yenisi çekilir (kişi başı yılda 1 istek).
const MAX_PROFECTIONS_PER_RUN = 10;
function profectionYear(b) {
    const today = todayLocal(); // YYYY-MM-DD
    const y = Number(today.slice(0, 4));
    const md = today.slice(5);
    const bd = String(b.month).padStart(2, '0') + '-' + String(b.day).padStart(2, '0');
    return md >= bd ? y : y - 1;
}
function slimPeriod(x) {
    return {
        house: x.activated_house, sign: x.activated_sign_id || x.activated_sign_name || '',
        lord: String(x.time_lord_id || x.time_lord_name || '').toLowerCase(),
        start: x.period && x.period.start, end: x.period && x.period.end
    };
}
async function processProfections() {
    const ready = await db.collection('users').where('natalStatus', '==', 'ready').get();
    const due = ready.docs.filter(d => {
        const u = d.data();
        if (!isComplete(u.birthInfo)) return false;
        const key = inputKey(u.birthInfo) + '|' + profectionYear(u.birthInfo);
        const a = u.profectionAttempts;
        if (a && a.key === key && a.count >= MAX_ATTEMPTS) return false;
        return !u.profection || u.profection.key !== key;
    }).slice(0, MAX_PROFECTIONS_PER_RUN);
    if (!due.length) { console.log('Profeksiyonu bekleyen kullanıcı yok.'); return; }

    let done = 0;
    for (const doc of due) {
        const b = doc.data().birthInfo;
        const year = profectionYear(b);
        const key = inputKey(b) + '|' + year;
        await new Promise(r => setTimeout(r, 1100)); // ücretsiz plan: saniyede 1 istek
        try {
            const data = await callApi('/api/v1/western/profections/annual?include=monthly_profections', {
                year: b.year, month: b.month, day: b.day, hour: b.hour, minute: b.minute, time_known: true,
                city: b.place || b.city, lat: b.latitude, lng: b.longitude, tz_str: b.timezone || 'AUTO',
                annual_profection: { year, settings: { zodiac_type: 'Tropical' } }
            });
            const p = (data && data.data ? data.data : data).profection || {};
            if (!p.annual) throw new Error('Profeksiyon yanıtı boş: ' + JSON.stringify(data).slice(0, 200));
            await doc.ref.update({
                profection: {
                    key, year, age: p.annual.age,
                    annual: slimPeriod(p.annual),
                    monthly: (p.monthly_profections || []).map(slimPeriod),
                    source: 'freeastroapi', updatedAt: FieldValue.serverTimestamp()
                },
                profectionAttempts: FieldValue.delete()
            });
            done++;
        } catch (err) {
            console.error(doc.id, err.message);
            const a = doc.data().profectionAttempts;
            await doc.ref.update({ profectionAttempts: { key, count: (a && a.key === key ? a.count : 0) + 1 } });
            if (err.status === 429) { console.error('FreeAstroAPI limiti doldu, durduruluyor.'); break; }
        }
    }
    console.log(`Profeksiyon yazıldı: ${done}`);
}

// ─── Haftalık kişisel yorum: kişi başı haftada bir istek (Pazartesi başlar) ───
// /api/v3/horoscope/weekly/personal → tema + özet Türkçeye çevrilir,
// users/{uid}.weeklyReading'e yazılır (üzerine, birikmez).
const MAX_WEEKLY_PER_RUN = 10;
const WEEKLY_V = 2; // 2: düz çeviri yerine okunur Türkçe yorum

// API metninde &#39; gibi HTML karakter kodları geliyor
function decodeEntities(str) {
    return String(str || '')
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// API'nin haftalık metni teknik ve tekrarlı (pencere sayıları, puanlar, aynı açı iki kez).
// Gemini bunu aynı anlamı koruyarak okunur bir Türkçe yoruma dönüştürür.
async function rewriteWeekly(theme, text, insights) {
    const src = { theme: decodeEntities(theme), text: decodeEntities(text), notes: insights.map(decodeEntities) };
    const prompt = 'Aşağıdaki JSON, bir astroloji servisinin bir kişi için ürettiği haftalık kişisel yorumdur (İngilizce, teknik ve tekrarlı). ' +
        'Bunu o kişiye hitap eden (sen diliyle), doğal, sıcak ve akıcı bir Türkçe haftalık yorum olarak yeniden yaz. Kurallar:\n' +
        '- Anlamı koru, uydurma bilgi ekleme.\n' +
        '- Puanları, sayıları, "pencere", "zaman çizelgesi", "destekleyici/baskılı pencere" gibi teknik ifadeleri kullanma.\n' +
        '- Aynı açı birden fazla geçiyorsa bir kez an (Lilith ve Gerçek Lilith aynı noktadır, tek "Lilith" de). Tarih aralığını yazma.\n' +
        '- Gezegen ve açı adlarını Türkçe yaz (Venus=Venüs, Mercury=Merkür, Moon=Ay, opposition=karşıt açı, square=kare açı, trine=üçgen açı, conjunction=kavuşum, sextile=altmışlık açı, natal=doğum).\n' +
        '- Türkçe karakterleri (ç, ğ, ı, İ, ö, ş, ü) mutlaka doğru kullan; başka dilden karakter kullanma.\n' +
        '- "theme": 1-3 kelimelik Türkçe hafta teması. "text": 3-5 cümlelik tek paragraf.\n' +
        'Yalnızca şu JSON nesnesini döndür: {"theme": "...", "text": "..."}\n\n' + JSON.stringify(src);
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
                method: 'POST',
                headers: { 'x-goog-api-key': GEMINI_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ role: 'user', parts: [{ text: prompt }] }],
                    generationConfig: { temperature: 0.5, responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } }
                })
            });
            const data = await res.json();
            if (data.error) throw new Error('Gemini: ' + JSON.stringify(data.error).slice(0, 300));
            let out = parseLooseJson(data.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
            if (Array.isArray(out)) out = out[0] || {};
            const t = cleanTr(decodeEntities(textOf(out.text)));
            if (!t) throw new Error('Gemini boş haftalık yorum döndü');
            return { theme: cleanTr(decodeEntities(textOf(out.theme))), text: t };
        } catch (e) { lastErr = e; console.log('Haftalık yorum yeniden yazılamadı, tekrar deneniyor:', e.message); }
    }
    throw lastErr;
}
function weekStartLocal() {
    const today = todayLocal();
    const d = new Date(today + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
}
async function processWeeklyReadings() {
    if (!GEMINI_KEY) { console.log('Gemini anahtarı yok, haftalık yorum atlandı.'); return; }
    const week = weekStartLocal();
    const ready = await db.collection('users').where('natalStatus', '==', 'ready').get();
    const due = ready.docs.filter(d => {
        const u = d.data();
        if (!isComplete(u.birthInfo)) return false;
        const key = inputKey(u.birthInfo) + '|' + week;
        const a = u.weeklyReadingAttempts;
        if (a && a.key === key && a.count >= 2) return false; // kota için haftada en fazla 2 deneme
        return !u.weeklyReading || u.weeklyReading.key !== key || (u.weeklyReading.v || 1) < WEEKLY_V;
    }).slice(0, MAX_WEEKLY_PER_RUN);
    if (!due.length) { console.log('Haftalık yorumu bekleyen kullanıcı yok.'); return; }

    let done = 0;
    for (const doc of due) {
        const b = doc.data().birthInfo;
        const key = inputKey(b) + '|' + week;
        await new Promise(r => setTimeout(r, 1100)); // ücretsiz plan: saniyede 1 istek
        try {
            const data = await callApi('/api/v3/horoscope/weekly/personal', {
                birth: {
                    year: b.year, month: b.month, day: b.day, hour: b.hour, minute: b.minute,
                    city: b.place || b.city, lat: b.latitude, lng: b.longitude,
                    ...(b.timezone ? { tz_str: b.timezone } : {}), time_known: true
                },
                week_start: week,
                tz_str: READING_TZ
            });
            const d = (data && data.data) || {};
            const c = d.content || {};
            const text = textOf(c.text || c.weekly_summary);
            if (!text) throw new Error('Haftalık yanıtta metin yok: ' + JSON.stringify(data).slice(0, 200));
            const insights = (Array.isArray(c.supporting_insights) ? c.supporting_insights : []).map(textOf).filter(Boolean);
            const w = await rewriteWeekly(textOf(c.theme), text, insights);
            await doc.ref.update({
                weeklyReading: {
                    key, v: WEEKLY_V, week, start: (d.period && d.period.start) || week, end: (d.period && d.period.end) || '',
                    theme: w.theme, text: w.text,
                    scores: d.scores || null,
                    source: 'freeastroapi+gemini', updatedAt: FieldValue.serverTimestamp()
                },
                weeklyReadingAttempts: FieldValue.delete()
            });
            done++;
        } catch (err) {
            console.error(doc.id, err.message);
            const a = doc.data().weeklyReadingAttempts;
            await doc.ref.update({ weeklyReadingAttempts: { key, count: (a && a.key === key ? a.count : 0) + 1 } });
            if (err.status === 429) { console.error('FreeAstroAPI limiti doldu, durduruluyor.'); break; }
        }
    }
    console.log(`Haftalık yorum yazıldı: ${done}`);
}

// ─── Uyum (sinastri): kullanıcının eklediği kişilerle uyum kartları ──────────
// Tarayıcı kişiyi users/{uid}.partners.{id}'ye yazar ve synastryPending = true yapar.
// Burada /api/v2/western/synastrycards çağrılır (kişi başı tek istek), metinler
// Türkçeye çevrilir ve users/{uid}.synastry.{id}'ye yazılır. rev eşleşmesi:
// kişi düzenlenince yeniden hesaplanır.
const MAX_SYNASTRY_PER_RUN = 8;
const SYN_ASPECT_TYPES = ['conjunction', 'opposition', 'trine', 'square', 'sextile', 'quincunx', 'semisextile', 'semisquare', 'sesquiquadrate'];
function synPerson(x) {
    const dt = `${x.year}-${String(x.month).padStart(2, '0')}-${String(x.day).padStart(2, '0')}T${String(x.hour).padStart(2, '0')}:${String(x.minute).padStart(2, '0')}:00`;
    return { datetime: dt, location: { city: x.place || x.city, lat: x.latitude, lng: x.longitude }, tz_str: x.timezone || 'AUTO' };
}
// "aspect.a_mars_opposition_b_jupiter" → { a: 'mars', type: 'opposition', b: 'jupiter' }
function parseSynKey(key) {
    const m = new RegExp('a_([a-z_]+?)_(' + SYN_ASPECT_TYPES.join('|') + ')_b_([a-z_]+)$').exec(String(key || ''));
    return m ? { a: m[1] === 'north_node' ? 'true_node' : m[1], type: m[2], b: m[3] === 'north_node' ? 'true_node' : m[3] } : null;
}
// Kart metni: blocks içinde başlığı olan ilk varyant (önce kartın kutbu: supportive/challenging)
function pickBlock(obj, pol, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 4) return null;
    if (typeof obj.title === 'string' || typeof obj.insight === 'string' || typeof obj.one_liner === 'string') return obj;
    const keys = Object.keys(obj).sort((x, y) => (y === pol) - (x === pol));
    for (const k of keys) { const r = pickBlock(obj[k], pol, (depth || 0) + 1); if (r) return r; }
    return null;
}
// Uyum kişisinin tanımı serbest metin (ör. "Sevgilim", "Annem"). Site yalnızca
// romantic / friendship ayırıyor: sevgili/eş gibi tanımlar romantik, diğerleri arkadaşlık.
const ROMANTIC_RE = /sevgil|(^|\s)eş(im)?(\s|$)|karım|kocam|nişanl|flört|flort|aşk|partner|hayat arkada|sözlü|yarim|yârim|darling|lover|wife|husband|boyfriend|girlfriend/i;
function synContext(p) {
    if (p.label) return ROMANTIC_RE.test(p.label) ? 'romantic' : 'friendship';
    return p.relation === 'friendship' ? 'friendship' : 'romantic';
}

async function processSynastry() {
    if (!GEMINI_KEY) { console.log('Gemini anahtarı yok, uyum atlandı.'); return; }
    const snap = await db.collection('users').where('synastryPending', '==', true).get();
    if (snap.empty) { console.log('Uyum bekleyen kullanıcı yok.'); return; }
    let done = 0;
    outer:
    for (const doc of snap.docs) {
        const u = doc.data();
        if (!isComplete(u.birthInfo)) continue;
        const partners = u.partners || {};
        const syn = u.synastry || {};
        const due = Object.entries(partners).filter(([id, p]) => !(syn[id] && syn[id].rev === p.rev));
        for (const [id, p] of due) {
            if (done >= MAX_SYNASTRY_PER_RUN) break outer;
            const tries = ((u.synastryAttempts || {})[id] || {});
            const attempt = (tries.rev === p.rev ? tries.count : 0) + 1;
            await new Promise(r => setTimeout(r, 1100)); // ücretsiz plan: saniyede 1 istek
            try {
                const ctx = synContext(p);
                const data = await callApi('/api/v2/western/synastrycards?relationship_context=' + ctx, {
                    person_a: synPerson(u.birthInfo), person_b: synPerson(p),
                    settings: { zodiac: 'tropical', house_system: 'placidus', aspect_set: 'major' }
                });
                const d = (data && data.data) || data || {};
                const sum = d.summary || {};
                const arch = sum.archetype || {};
                const bands = sum.bands || {};
                const aspects = (Array.isArray(d.aspects) ? d.aspects : []).slice(0, 15).map(a => {
                    const pol = a.polarity === 'challenging' ? 'challenging' : 'supportive';
                    const blk = pickBlock(a.blocks, pol) || {};
                    return { key: a.key || a.aspect_id, polarity: a.polarity || '', title: textOf(blk.title) || textOf(a.label),
                        short: textOf(blk.one_liner), text: textOf(blk.insight) };
                });
                if (!aspects.length && !sum.scores) throw new Error('Uyum yanıtı boş: ' + JSON.stringify(data).slice(0, 300));
                // Çeviri: her metin ayrı madde, i ile geri eşlenir
                const items = [], slots = [];
                const add = (title, body, set) => { if (body || title) { items.push({ title: title || '', body: body || title }); slots.push(set); } };
                const out = { rev: p.rev, relation: ctx, overall: (sum.scores || {}).overall ?? null, scores: sum.scores || {},
                    archetype: '', archetypeText: '', tone: '', core: '', watch: '', narrative: '', aspects: [] };
                add(textOf(arch.label), textOf(arch.one_liner), t => { out.archetype = t.title; out.archetypeText = t.body; });
                add('', textOf(bands.bond_tone), t => { out.tone = t.body; });
                add('', textOf(bands.core_dynamic), t => { out.core = t.body; });
                add('', textOf(bands.watch_for), t => { out.watch = t.body; });
                add('', textOf(sum.narrative), t => { out.narrative = t.body; });
                aspects.forEach((a, n) => {
                    const ak = parseSynKey(a.key) || {};
                    out.aspects[n] = { key: a.key || '', a: ak.a || '', b: ak.b || '', type: ak.type || '', polarity: a.polarity, title: a.title, short: a.short, text: a.text };
                    add(a.title, a.short || a.title, t => { out.aspects[n].title = t.title; out.aspects[n].short = a.short ? t.body : ''; });
                    if (a.text) add('', a.text, t => { out.aspects[n].text = t.body; });
                });
                if (items.length) {
                    const tr = await translateWithGemini(items, 'iki kişinin astrolojik uyum (sinastri) yorumudur; "sen" diye hitap edilen kişi ile eklediği kişi arasındaki ilişkiyi anlatır');
                    tr.forEach(t => { const set = slots[t.i]; if (set) set({ title: t.title, body: t.body }); });
                }
                out.updatedAt = FieldValue.serverTimestamp();
                await doc.ref.update({ ['synastry.' + id]: out, ['synastryAttempts.' + id]: FieldValue.delete() });
                syn[id] = out;
                done++;
            } catch (err) {
                console.error(doc.id, id, err.message);
                const upd = { ['synastryAttempts.' + id]: { rev: p.rev, count: attempt } };
                if (attempt >= MAX_ATTEMPTS) { upd['synastry.' + id] = { rev: p.rev, error: true }; syn[id] = { rev: p.rev }; }
                await doc.ref.update(upd);
                if (err.status === 429) { console.error('FreeAstroAPI limiti doldu, durduruluyor.'); break outer; }
            }
        }
        // Bu kullanıcıda bekleyen kalmadıysa işareti kaldır
        if (Object.entries(partners).every(([id, p]) => syn[id] && syn[id].rev === p.rev)) {
            await doc.ref.update({ synastryPending: false });
        }
    }
    console.log(`Uyum yazıldı: ${done}`);
}

// ─── Numeroloji (FreeAstroAPI /api/v1/numerology/profile, Pisagor) ──────────
// Kullanıcı numeroloji sayfasında doğum adını girer: users/{uid}.numerologyName
// = {birth, rev}, numerologyPending = true. Sonuç users/{uid}.numerology =
// {rev, month, items:[{key,label,value,title,text}]}. Kişisel yıl/ay değiştiği için
// ayda bir yenilenir.
const MAX_NUMEROLOGY_PER_RUN = 8;
const NUM_KEYS = [
    ['life_path', 'Yaşam Yolu'], ['expression', 'İfade'], ['soul_urge', 'Ruh Dürtüsü'],
    ['personality', 'Kişilik'], ['birthday', 'Doğum Günü'], ['maturity', 'Olgunluk'],
    ['personal_year', 'Kişisel Yıl'], ['personal_month', 'Kişisel Ay']
];
function monthLocal() { return todayLocal().slice(0, 7); }
function translitTr(str) {
    const map = { 'ç': 'c', 'Ç': 'C', 'ğ': 'g', 'Ğ': 'G', 'ı': 'i', 'İ': 'I', 'ö': 'o', 'Ö': 'O', 'ş': 's', 'Ş': 'S', 'ü': 'u', 'Ü': 'U' };
    return String(str).replace(/[çÇğĞıİöÖşŞüÜ]/g, c => map[c])
        .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z\s'-]/g, ' ').replace(/\s+/g, ' ').trim();
}
// Yanıtta anahtarı (ör. life_path) taşıyan ilk nesneyi derinlemesine arar.
function findNode(obj, key, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 5) return null;
    if (obj[key] != null) return obj[key];
    for (const v of Object.values(obj)) {
        const f = findNode(v, key, (depth || 0) + 1);
        if (f != null) return f;
    }
    return null;
}
function numValue(n) {
    if (n == null) return '';
    if (typeof n === 'number' || typeof n === 'string') return String(n);
    return String(n.value_display ?? n.display ?? n.value ?? n.number ?? n.reduced ?? '');
}
function numText(n, interp) {
    const pick = o => {
        if (!o || typeof o !== 'object') return typeof o === 'string' ? o.trim() : '';
        for (const k of ['interpretation', 'interpretations', 'meaning', 'description', 'text', 'content', 'summary']) {
            const t = textOf(o[k]);
            if (t) return t;
        }
        return '';
    };
    let title = '';
    if (n && typeof n === 'object') {
        const it = n.interpretation;
        if (it && typeof it === 'object') title = textOf(it.title) || textOf(it.headline) || textOf(it.keyword);
        title = title || textOf(n.title) || textOf(n.keyword);
    }
    let text = pick(n);
    if (!text && interp != null) text = typeof interp === 'string' ? interp.trim() : (pick(interp) || textOf(interp));
    return { title, text };
}

async function processNumerology() {
    if (!GEMINI_KEY) { console.log('Gemini anahtarı yok, numeroloji atlandı.'); return; }
    const month = monthLocal();
    const [pend, old] = await Promise.all([
        db.collection('users').where('numerologyPending', '==', true).get(),
        db.collection('users').where('numerology.month', '<', month).get()
    ]);
    const docs = new Map();
    [...pend.docs, ...old.docs].forEach(d => docs.set(d.id, d));
    if (!docs.size) { console.log('Numeroloji bekleyen kullanıcı yok.'); return; }
    let done = 0, logged = false;
    for (const doc of docs.values()) {
        if (done >= MAX_NUMEROLOGY_PER_RUN) break;
        const u = doc.data();
        const n = u.numerologyName, b = u.birthInfo;
        if (!n || !n.birth || !b || !b.year || !b.month || !b.day) continue;
        const r = u.numerology || {};
        if (r.rev === n.rev && r.month === month) { if (u.numerologyPending) await doc.ref.update({ numerologyPending: false }); continue; }
        const tries = u.numerologyAttempts || {};
        const attempt = (tries.rev === n.rev && tries.month === month ? tries.count : 0) + 1;
        await new Promise(res => setTimeout(res, 1100)); // ücretsiz plan: saniyede 1 istek
        try {
            const data = await callApi('/api/v1/numerology/profile', {
                method: { system: 'pythagorean' },
                subject: {
                    birth_date: `${b.year}-${String(b.month).padStart(2, '0')}-${String(b.day).padStart(2, '0')}`,
                    name: { birth: translitTr(n.birth), script: 'Latn' },
                    tz_str: b.timezone || 'AUTO',
                    locale: 'en'
                },
                date_context: { reference_date: todayLocal() },
                include_interpretations: true
            });
            if (!logged) { console.log('Numeroloji yanıt örneği:', JSON.stringify(data).slice(0, 1500)); logged = true; }
            const d = (data && data.data) || data || {};
            const interps = d.interpretations || data.interpretations || {};
            const items = [];
            NUM_KEYS.forEach(([key, label]) => {
                const node = findNode(d.core, key) ?? findNode(d.name_analysis, key) ?? findNode(d.cycles, key) ?? findNode(d, key);
                const value = numValue(node);
                if (!value) return;
                const ip = Array.isArray(interps) ? interps.find(x => x && (x.key === key || x.id === key || x.type === key)) : findNode(interps, key);
                const { title, text } = numText(node, ip);
                items.push({ key, label, value, title, text });
            });
            if (!items.length) throw new Error('Numeroloji yanıtı boş: ' + JSON.stringify(data).slice(0, 300));
            const toTr = items.map((x, i) => ({ x, i })).filter(({ x }) => x.text);
            if (toTr.length) {
                const tr = await translateWithGemini(toTr.map(({ x }) => ({ title: x.title || x.label, body: x.text })),
                    'bir kişinin numeroloji (Pisagor sistemi) sayılarının yorumudur; "sen" diye hitap et');
                tr.forEach(t => { const it = toTr[t.i] && items[toTr[t.i].i]; if (it) { it.title = it.title ? t.title : ''; it.text = t.body; } });
            }
            await doc.ref.update({
                numerology: { rev: n.rev, month, items, updatedAt: FieldValue.serverTimestamp() },
                numerologyPending: false, numerologyAttempts: FieldValue.delete()
            });
            done++;
        } catch (err) {
            console.error(doc.id, err.message);
            const upd = { numerologyAttempts: { rev: n.rev, month, count: attempt } };
            if (attempt >= MAX_ATTEMPTS) { upd.numerology = { rev: n.rev, month, error: true }; upd.numerologyPending = false; }
            await doc.ref.update(upd);
            if (err.status === 429) { console.error('FreeAstroAPI limiti doldu, durduruluyor.'); break; }
        }
    }
    console.log(`Numeroloji yazıldı: ${done}`);
}

const MAX_SVG_PER_RUN = 10;
const MAX_SVG_BYTES = 700 * 1024; // Firestore belge sınırı 1 MiB

async function fetchChartSvg(b) {
    const res = await fetch(API_BASE + '/api/v1/natal/chart/', {
        method: 'POST',
        headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            year: b.year, month: b.month, day: b.day, hour: b.hour, minute: b.minute, time_known: true,
            city: b.place || b.city, lat: b.latitude, lng: b.longitude, tz_str: b.timezone || 'AUTO',
            house_system: 'placidus', zodiac_type: 'tropical',
            format: 'svg', theme_type: 'light'
        })
    });
    const text = await res.text();
    if (!res.ok) {
        const err = new Error(`FreeAstroAPI ${res.status}: ${text.slice(0, 300)}`);
        err.status = res.status;
        throw err;
    }
    // Yanıt doğrudan SVG ya da { svg: "..." } olabilir
    let svg = text.trim();
    if (svg.startsWith('{')) { const j = JSON.parse(svg); svg = j.svg || (j.data && j.data.svg) || ''; }
    if (!svg.includes('<svg')) throw new Error('SVG gelmedi: ' + text.slice(0, 120));
    return svg;
}

async function processChartSvgs() {
    const ready = await db.collection('users').where('natalStatus', '==', 'ready').get();
    const due = ready.docs.filter(d => {
        const u = d.data();
        if (!isComplete(u.birthInfo)) return false;
        if ((u.natalChartSvgAttempts || 0) >= MAX_ATTEMPTS) return false;
        return !u.natalChartSvg || u.natalChartSvgKey !== inputKey(u.birthInfo);
    }).slice(0, MAX_SVG_PER_RUN);
    if (!due.length) { console.log('Görseli bekleyen harita yok.'); return; }

    let done = 0;
    for (const doc of due) {
        const u = doc.data();
        await new Promise(r => setTimeout(r, 1100)); // ücretsiz plan: saniyede 1 istek
        try {
            const svg = await fetchChartSvg(u.birthInfo);
            if (Buffer.byteLength(svg) > MAX_SVG_BYTES) throw new Error('SVG çok büyük: ' + Buffer.byteLength(svg));
            await doc.ref.update({ natalChartSvg: svg, natalChartSvgKey: inputKey(u.birthInfo), natalChartSvgAttempts: 0 });
            done++;
        } catch (err) {
            console.error(doc.id, err.message);
            await doc.ref.update({ natalChartSvgAttempts: (u.natalChartSvgAttempts || 0) + 1 });
            if (err.status === 429) { console.error('FreeAstroAPI limiti doldu, durduruluyor.'); break; }
        }
    }
    console.log(`Harita görseli yazıldı: ${done}`);
}

(async () => {
    let failed = false;
    try { await processPendingNatal(); } catch (e) { failed = true; console.error(e); }
    try { await processDailySky(); } catch (e) { failed = true; console.error(e); }
    try { await processChartSvgs(); } catch (e) { failed = true; console.error(e); }
    try { await processDailyReadings(); } catch (e) { failed = true; console.error(e); }
    try { await processNatalReadings(); } catch (e) { failed = true; console.error(e); }
    try { await processDailyHoroscopes(); } catch (e) { failed = true; console.error(e); }
    try { await processProfections(); } catch (e) { failed = true; console.error(e); }
    try { await processWeeklyReadings(); } catch (e) { failed = true; console.error(e); }
    try { await processSynastry(); } catch (e) { failed = true; console.error(e); }
    try { await processNumerology(); } catch (e) { failed = true; console.error(e); }
    process.exit(failed ? 1 : 0);
})();
