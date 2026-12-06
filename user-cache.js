// ─── Kullanıcı belgesi önbelleği ─────────────────────────────────────────────
// users/{uid} belgesi her sayfada birkaç kez (sayfa, doğum bilgisi kontrolü,
// ana sayfa ikonu) Firestore'dan okunuyordu. Artık telefonda (localStorage)
// saklanır ve aynı sayfadaki tüm istekler tek okumayı paylaşır.
//
// Önbellek ne zaman kullanılır?
//  - Bugünün yorumları (günlük burç, günlük harita, haftalık) gelmişse: 24 saat
//    boyunca, gün/hafta değişene kadar Firestore'a gidilmez.
//  - Bir yorum henüz gelmemişse ("hazırlanıyor"): en fazla 10 dakikada bir okunur.
//  - Doğum bilgisi eksikse önbellek kullanılmaz.
// Doğum bilgisi kaydedilince önbellek silinir.
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    const KEY = 'mistix_user_cache';
    const DAY = 24 * 60 * 60 * 1000;
    const PENDING = 10 * 60 * 1000;
    const TZ = 'Europe/Istanbul';
    let inflight = null;

    function today() {
        const parts = {};
        new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
            .formatToParts(new Date()).forEach(p => { parts[p.type] = p.value; });
        return parts.year + '-' + parts.month + '-' + parts.day;
    }
    function weekStart() {
        const d = new Date(today() + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
        return d.toISOString().slice(0, 10);
    }
    function isComplete(b) {
        return !!(b && b.day && b.month && b.year && (b.place || b.city) &&
            typeof b.latitude === 'number' && typeof b.longitude === 'number' &&
            Number.isInteger(b.hour) && Number.isInteger(b.minute));
    }
    // Bugün görünmesi gereken her şey hazır mı?
    function upToDate(d) {
        const t = today();
        return !!(d.natalChart && d.natalChartSvg &&
            d.dailyHoroscope && d.dailyHoroscope.date === t &&
            d.dailyReading && d.dailyReading.date === t &&
            d.weeklyReading && d.weeklyReading.week === weekStart() &&
            Object.entries(d.partners || {}).every(([id, p]) => d.synastry && d.synastry[id] && d.synastry[id].rev === p.rev));
    }

    // Firestore Timestamp'leri JSON'a sığmaz: milisaniye olarak saklanıp geri kurulur
    function replacer(k, v) {
        return v && typeof v === 'object' && typeof v.toMillis === 'function' ? { __ts: v.toMillis() } : v;
    }
    function reviver(k, v) {
        if (v && typeof v === 'object' && typeof v.__ts === 'number') {
            const ms = v.__ts;
            return { toMillis: () => ms, toDate: () => new Date(ms) };
        }
        return v;
    }

    function read(uid) {
        try {
            const c = JSON.parse(localStorage.getItem(KEY) || 'null', reviver);
            if (!c || c.uid !== uid || !c.data || !isComplete(c.data.birthInfo)) return null;
            const age = Date.now() - c.savedAt;
            if (age < 0 || age > DAY) return null;
            if (!upToDate(c.data) && age > PENDING) return null;
            if (c.day !== today()) return null; // gün döndüyse yeni yorumlar için oku
            return c.data;
        } catch (e) { return null; }
    }
    function write(uid, data) {
        try {
            if (!isComplete(data.birthInfo)) { localStorage.removeItem(KEY); return; }
            localStorage.setItem(KEY, JSON.stringify({ uid, savedAt: Date.now(), day: today(), data }, replacer));
        } catch (e) { try { localStorage.removeItem(KEY); } catch (x) { /* yok say */ } }
    }

    // Kullanıcı belgesinin verisini döndürür ({} = belge yok).
    window.mistixUserData = function (uid, opts) {
        if (!(opts && opts.fresh)) {
            const cached = read(uid);
            if (cached) return Promise.resolve(cached);
            if (inflight && inflight.uid === uid) return inflight.p;
        }
        const p = firebase.firestore().collection('users').doc(uid).get().then(doc => {
            const data = doc.exists ? doc.data() : {};
            write(uid, data);
            return data;
        });
        inflight = { uid, p };
        p.catch(() => {}).then(() => { if (inflight && inflight.p === p) inflight = null; });
        return p;
    };
    // Sayfa kendi yazdığı değişikliği önbelleğe de işler (tekrar okumaya gerek kalmaz)
    window.mistixUserCacheUpdate = function (uid, data) { write(uid, data); };
    window.mistixUserCacheClear = function () {
        try { localStorage.removeItem(KEY); } catch (e) { /* yok say */ }
    };
    document.addEventListener('birthinfo-saved', window.mistixUserCacheClear);
})();
