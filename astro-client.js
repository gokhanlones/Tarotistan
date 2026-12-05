// ─── Astroloji verisi (Cloudflare Worker üzerinden FreeAstroAPI) ─────────────
// Doğum haritası, harita görseli ve günlük transit yorumu eksikse Worker'dan
// (cloudflare/worker.js) anında alınır ve users/{uid} belgesine yazılır.
// Worker adresi boşsa hiçbir şey yapılmaz; GitHub Actions işi
// (scripts/fetch-natal.js) aynı verileri aralıklarla doldurmaya devam eder.
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    const WORKER_URL = ''; // Cloudflare'da yayınlanınca: https://<ad>.<hesap>.workers.dev
    const READING_TZ = 'Europe/Istanbul';
    const inflight = {};

    function isComplete(b) {
        return !!(b && b.day && b.month && b.year && (b.place || b.city) &&
            typeof b.latitude === 'number' && typeof b.longitude === 'number' &&
            Number.isInteger(b.hour) && Number.isInteger(b.minute));
    }
    // scripts/fetch-natal.js ile aynı anahtar: aynı veri iki kez çekilmez
    function inputKey(b) {
        return [b.year, b.month, b.day, b.hour, b.minute,
            b.latitude.toFixed(4), b.longitude.toFixed(4), b.timezone || 'AUTO'].join('|');
    }
    function today() {
        return new Intl.DateTimeFormat('en-CA', { timeZone: READING_TZ }).format(new Date());
    }
    // Hata olursa aynı gün en fazla 2 deneme (kota için)
    function canTry(name) {
        try {
            const v = JSON.parse(localStorage.getItem('mistix_astro_' + name) || 'null');
            return !(v && v.date === today() && v.count >= 2);
        } catch (e) { return true; }
    }
    function noteFail(name) {
        try {
            const k = 'mistix_astro_' + name;
            const v = JSON.parse(localStorage.getItem(k) || 'null');
            const count = (v && v.date === today() ? v.count : 0) + 1;
            localStorage.setItem(k, JSON.stringify({ date: today(), count }));
        } catch (e) { /* yok say */ }
    }

    async function callWorker(path, birthInfo) {
        const user = firebase.auth().currentUser;
        if (!user) throw new Error('Giriş yok');
        const token = await user.getIdToken();
        const res = await fetch(WORKER_URL.replace(/\/$/, '') + path, {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ birthInfo })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('Worker ' + res.status));
        return data;
    }

    function parseAspectKey(key) {
        const m = /^aspect\.([a-z_]+)\.([a-z_]+)\.([a-z_]+)$/.exec(key || '');
        return m ? { a: m[1], type: m[2], b: m[3] } : null;
    }

    async function translate(sections) {
        const rc = firebase.remoteConfig();
        await rc.fetchAndActivate();
        const key = rc.getString('gemini_api_key');
        if (!key) throw new Error('Gemini anahtarı yok');
        const prompt = 'Aşağıdaki JSON, bir kişinin bugünkü transit astroloji yorumudur (İngilizce). ' +
            'Her öğenin "title" ve "body" alanlarını doğal, akıcı ve samimi bir Türkçeye çevir. ' +
            'Anlamı koru, ekleme veya çıkarma yapma. Gezegen ve açı adlarını Türkçe astroloji terimleriyle yaz ' +
            '(ör. Sun=Güneş, Moon=Ay, Trine=Üçgen, Square=Kare, Opposition=Karşıt, Conjunction=Kavuşum, Sextile=Altmışlık). ' +
            'Aynı sırayla, aynı yapıda bir JSON dizisi döndür: [{"title": "...", "body": "..."}].\n\n' +
            JSON.stringify(sections.map(({ title, body }) => ({ title, body })));
        const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
            method: 'POST',
            headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0.3, responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } }
            })
        });
        const data = await res.json();
        if (data.error) throw new Error('Gemini: ' + JSON.stringify(data.error));
        const tr = JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text || '[]');
        if (!Array.isArray(tr) || !tr.length) throw new Error('Gemini boş yanıt');
        return tr.map((t, i) => {
            const out = { title: String(t.title || ''), body: String(t.body || '') };
            const asp = tr.length === sections.length ? parseAspectKey(sections[i].key) : null;
            if (asp) out.aspect = asp;
            return out;
        });
    }

    // Harita ve görsel eksikse ya da doğum bilgisi değiştiyse çeker. Güncel veriyi döndürür.
    async function ensureNatal(uid, data) {
        data = data || {};
        const b = data.birthInfo;
        if (!WORKER_URL || !isComplete(b)) return data;
        const key = inputKey(b);
        const fresh = data.natalChart && data.natalChart.inputKey === key && data.natalChartSvg && data.natalChartSvgKey === key;
        if (fresh || !canTry('natal')) return data;
        if (!inflight.natal) {
            inflight.natal = (async () => {
                try {
                    const r = await callWorker('/natal', b);
                    const update = {
                        natalChart: { ...r.chart, inputKey: key, source: 'freeastroapi', fetchedAt: firebase.firestore.FieldValue.serverTimestamp() },
                        natalStatus: 'ready'
                    };
                    if (r.svg) { update.natalChartSvg = r.svg; update.natalChartSvgKey = key; }
                    await firebase.firestore().collection('users').doc(uid).set(update, { merge: true });
                    const merged = { ...data, ...update, natalChart: { ...update.natalChart } };
                    document.dispatchEvent(new CustomEvent('astro-updated', { detail: merged }));
                    return merged;
                } catch (e) {
                    console.error('Harita alınamadı:', e);
                    noteFail('natal');
                    return data;
                } finally { inflight.natal = null; }
            })();
        }
        return inflight.natal;
    }

    // Bugünün transit yorumu yoksa çeker, Türkçeye çevirir, üzerine yazar.
    async function ensureDailyReading(uid, data) {
        data = data || {};
        const b = data.birthInfo;
        if (!WORKER_URL || !isComplete(b)) return data;
        if (data.dailyReading && data.dailyReading.date === today()) return data;
        if (!canTry('reading')) return data;
        if (!inflight.reading) {
            inflight.reading = (async () => {
                try {
                    const r = await callWorker('/transit', b);
                    if (!r.sections || !r.sections.length) throw new Error('Yorum yok');
                    const sections = await translate(r.sections);
                    const dailyReading = { date: today(), sections, source: 'freeastroapi+gemini', updatedAt: firebase.firestore.FieldValue.serverTimestamp() };
                    await firebase.firestore().collection('users').doc(uid).set({ dailyReading }, { merge: true });
                    return { ...data, dailyReading };
                } catch (e) {
                    console.error('Günlük yorum alınamadı:', e);
                    noteFail('reading');
                    return data;
                } finally { inflight.reading = null; }
            })();
        }
        return inflight.reading;
    }

    window.astroEnsureNatal = ensureNatal;
    window.astroEnsureDailyReading = ensureDailyReading;
})();
