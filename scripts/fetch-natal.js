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
// ─────────────────────────────────────────────────────────────────────────────

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const API_BASE = 'https://api.freeastroapi.com';
const MAX_NATAL_PER_RUN = 10;
const MAX_ATTEMPTS = 3;

// Secret'a yapıştırırken baştaki/sondaki boşluk, satır sonu veya tırnak
// gelebiliyor; bunları temizleriz.
const API_KEY = (process.env.FREEASTRO_API_KEY || '').trim().replace(/^["']|["']$/g, '');
// Tanı için: anahtarın tamamını değil, sadece uzunluğunu ve ilk 4 karakterini yaz.
console.log(`FreeAstroAPI anahtarı: ${API_KEY.length} karakter, ${API_KEY.slice(0, 4)}…`);
if (!process.env.FIREBASE_SERVICE_ACCOUNT || !API_KEY) {
    console.error('FIREBASE_SERVICE_ACCOUNT veya FREEASTRO_API_KEY tanımlı değil.');
    process.exit(1);
}
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = getFirestore();

async function callApi(path, body) {
    const res = await fetch(API_BASE + path, {
        method: 'POST',
        headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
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

async function fetchNatal(b) {
    return callApi('/api/v1/natal/calculate', {
        year: b.year, month: b.month, day: b.day,
        hour: b.hour, minute: b.minute, time_known: true,
        city: b.place || b.city,
        lat: b.latitude, lng: b.longitude,
        tz_str: b.timezone || 'AUTO',
        house_system: 'placidus',
        zodiac_type: 'tropical',
        include_features: ['chiron', 'lilith', 'true_node']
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

(async () => {
    let failed = false;
    try { await processPendingNatal(); } catch (e) { failed = true; console.error(e); }
    try { await processDailySky(); } catch (e) { failed = true; console.error(e); }
    process.exit(failed ? 1 : 0);
})();
