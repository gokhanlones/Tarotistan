// ─── Alt bardaki ana sayfa ikonu ─────────────────────────────────────────────
// Kullanıcının güneş burcunun ikonunu gösterir (horoscope/nav/<burç>.png).
// Burç önce users/{uid}.natalChart'taki Güneş'ten, o yoksa doğum tarihinden
// bulunur. Firestore yanıtı gelene kadar son bilinen burç localStorage'dan okunur.
// Burç bilinmiyorsa varsayılan ev ikonu (home.svg) kalır.
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    const KEY = 'mistix_sun_sign';
    const ABBR = { Ari: 'aries', Tau: 'taurus', Gem: 'gemini', Can: 'cancer', Leo: 'leo', Vir: 'virgo',
        Lib: 'libra', Sco: 'scorpio', Sag: 'sagittarius', Cap: 'capricorn', Aqu: 'aquarius', Pis: 'pisces' };
    const NAMES = Object.values(ABBR);

    function cached() {
        try { const s = localStorage.getItem(KEY); return NAMES.includes(s) ? s : null; } catch (e) { return null; }
    }
    function apply(sign) {
        const img = document.querySelector('#navHome img');
        if (!img || !sign) return;
        const src = 'horoscope/nav/' + sign + '.png';
        if (img.getAttribute('src') !== src) img.setAttribute('src', src);
    }

    // Tropikal burç sınırları (yaklaşık; harita yoksa yedek olarak)
    function signFromDate(day, month) {
        const edges = [20, 19, 21, 20, 21, 21, 23, 23, 23, 23, 22, 22]; // ayın bu gününden itibaren yeni burç
        const order = ['capricorn', 'aquarius', 'pisces', 'aries', 'taurus', 'gemini',
            'cancer', 'leo', 'virgo', 'libra', 'scorpio', 'sagittarius'];
        const m = parseInt(month, 10), d = parseInt(day, 10);
        if (!m || !d) return null;
        return d >= edges[m - 1] ? order[m % 12] : order[m - 1];
    }

    function signOf(data) {
        if (!data) return null;
        const sun = ((data.natalChart && data.natalChart.planets) || []).find(p => p.id === 'sun');
        if (sun && ABBR[sun.sign]) return ABBR[sun.sign];
        const b = data.birthInfo;
        return b ? signFromDate(b.day, b.month) : null;
    }

    function save(sign) {
        if (!sign) return;
        try { localStorage.setItem(KEY, sign); } catch (e) { /* yok say */ }
        apply(sign);
    }

    function refresh() {
        if (!window.firebase || !firebase.auth) return;
        firebase.auth().onAuthStateChanged(async function (user) {
            if (!user) return;
            try {
                const data = window.mistixUserData ? await window.mistixUserData(user.uid)
                    : await firebase.firestore().collection('users').doc(user.uid).get().then(d => d.exists ? d.data() : null);
                save(signOf(data));
            } catch (e) { console.log('Güneş burcu okunamadı:', e); }
        });
    }

    // Doğum bilgisi ya da harita güncellenince ikon da güncellenir
    document.addEventListener('astro-updated', e => save(signOf(e.detail)));
    document.addEventListener('birthinfo-saved', e => {
        const d = e.detail || {};
        save(signFromDate(d.day, d.month));
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { apply(cached()); refresh(); });
    } else { apply(cached()); refresh(); }
})();
