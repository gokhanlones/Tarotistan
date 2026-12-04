'use strict';

// ─── Doğum Haritası ve Günlük Gökyüzü ─────────────────────────────────────────
// GitHub Actions'ta 15 dakikada bir çalışır (.github/workflows/send-reminders.yml).
//
// 1) Doğum haritası: birth-sheet.js kaydederken users/{uid}.natalStatus =
//    'pending' yazar. Bu betik bekleyenleri alır, haritayı hesaplar ve
//    users/{uid}.natalChart'a yazar (natalStatus = 'ready' | 'error').
//    Doğum bilgisi değişmediyse yeniden hesaplanmaz (natalChart.inputKey).
//    FREEASTRO_API_KEY tanımlı ve geçerliyse FreeAstroAPI kullanılır (çalıştırma
//    başına en fazla MAX_API_PER_RUN istek); anahtar yoksa, reddedilirse ya da
//    kota dolarsa harita yerel olarak hesaplanır (natal-calc.js).
// 2) Günlük gökyüzü: günde bir kez gezegen konumları yerel olarak hesaplanıp
//    astroDaily/{YYYY-MM-DD} belgesine yazılır (kota harcamaz).
// ─────────────────────────────────────────────────────────────────────────────

const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { computeNatal, computeSky } = require('./natal-calc');

const API_BASE = 'https://api.freeastroapi.com';
const MAX_PENDING_PER_RUN = 50;
const MAX_API_PER_RUN = 10;
const MAX_ATTEMPTS = 3;

// Secret'a yapıştırırken baştaki/sondaki boşluk, satır sonu veya tırnak
// gelebiliyor; bunları temizleriz.
const API_KEY = (process.env.FREEASTRO_API_KEY || '').trim().replace(/^["']|["']$/g, '');
let apiCalls = 0;
let apiDisabled = !API_KEY;

if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
    console.error('FIREBASE_SERVICE_ACCOUNT tanımlı değil.');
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

// Haritayı etkileyen alanlar; değişmediyse yeniden hesaplamaya gerek yok.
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

async function fetchNatalApi(b) {
    apiCalls++;
    return pickChart(await callApi('/api/v1/natal/calculate', {
        year: b.year, month: b.month, day: b.day,
        hour: b.hour, minute: b.minute, time_known: true,
        city: b.place || b.city,
        lat: b.latitude, lng: b.longitude,
        tz_str: b.timezone || 'AUTO',
        house_system: 'placidus',
        zodiac_type: 'tropical',
        include_features: ['chiron', 'lilith', 'true_node']
    }));
}

// Önce API (kullanılabiliyorsa), olmazsa yerel hesap.
async function getNatal(b) {
    if (!apiDisabled && apiCalls < MAX_API_PER_RUN) {
        try {
            return { chart: await fetchNatalApi(b), source: 'freeastroapi' };
        } catch (err) {
            console.error(err.message);
            if ([401, 403, 429].includes(err.status)) {
                apiDisabled = true;
                console.log('FreeAstroAPI kullanılamıyor, yerel hesaplamaya geçildi.');
            }
        }
    }
    return { chart: computeNatal(b), source: 'local' };
}

async function processPendingNatal() {
    const pending = await db.collection('users')
        .where('natalStatus', '==', 'pending')
        .limit(MAX_PENDING_PER_RUN)
        .get();
    if (pending.empty) { console.log('Bekleyen doğum haritası yok.'); return; }

    const done = { freeastroapi: 0, local: 0 };
    for (const doc of pending.docs) {
        const user = doc.data();
        const b = user.birthInfo;
        if (!isComplete(b)) {
            await doc.ref.update({ natalStatus: 'incomplete' });
            continue;
        }
        const key = inputKey(b);
        if (user.natalChart && user.natalChart.inputKey === key) {
            await doc.ref.update({ natalStatus: 'ready' }); // değişiklik yok
            continue;
        }
        try {
            const { chart, source } = await getNatal(b);
            await doc.ref.update({
                natalChart: { ...chart, inputKey: key, source, houseSystem: 'placidus', fetchedAt: FieldValue.serverTimestamp() },
                natalStatus: 'ready',
                natalAttempts: 0,
                natalError: FieldValue.delete()
            });
            done[source]++;
        } catch (err) {
            console.error(doc.id, err.message);
            const attempts = (user.natalAttempts || 0) + 1;
            await doc.ref.update({
                natalAttempts: attempts,
                natalStatus: attempts >= MAX_ATTEMPTS ? 'error' : 'pending',
                natalError: String(err.message).slice(0, 300)
            });
        }
    }
    console.log(`Doğum haritası: FreeAstroAPI ${done.freeastroapi}, yerel ${done.local}`);
}

// Günün gezegen konumları (12:00 UTC), herkes için ortak.
async function processDailySky() {
    const now = new Date();
    const id = now.toISOString().slice(0, 10);
    const ref = db.collection('astroDaily').doc(id);
    if ((await ref.get()).exists) return;

    const sky = computeSky(new Date(id + 'T12:00:00Z'));
    await ref.set({
        date: id,
        planets: sky.planets,
        aspects: sky.aspects,
        source: 'local',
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
