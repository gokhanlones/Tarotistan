// ─── Alt bardaki tarot ikonu ─────────────────────────────────────────────────
// Son tarot okuması 24 saat içindeyse (yeni çekim hakkı gelene kadar) kart
// ikonu sonuç sayfasına (result.html), değilse tarot sayfasına gider.
// Firestore yanıtı gelene kadar son bilinen durum localStorage'dan okunur.
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    const KEY = 'mistix_tarot_until';
    const DAY = 24 * 60 * 60 * 1000;
    const CHECKED = 'mistix_tarot_checked';

    function until() {
        try { return parseInt(localStorage.getItem(KEY), 10) || 0; } catch (e) { return 0; }
    }
    function apply() {
        const a = document.getElementById('navTarot');
        if (a) a.href = Date.now() < until() ? 'result.html' : 'tarot.html';
    }
    function refresh() {
        if (!window.firebase || !firebase.auth) return;
        firebase.auth().onAuthStateChanged(async function (user) {
            if (!user) return;
            // Son okumanın 24 saati dolmadıysa ya da son 24 saatte kontrol edildiyse
            // tekrar okumaya gerek yok (yeni okuma kaydedilince ad.html süreyi yazar)
            if (Date.now() < until()) return;
            try {
                const c = JSON.parse(localStorage.getItem(CHECKED) || 'null');
                if (c && c.uid === user.uid && Date.now() - c.at < DAY) return;
            } catch (e) { /* yok say */ }
            try {
                const q = await firebase.firestore().collection('users').doc(user.uid)
                    .collection('readings').orderBy('createdAt', 'desc').limit(1).get();
                const c = q.empty ? null : q.docs[0].data().createdAt;
                const t = c && c.toDate ? c.toDate().getTime() : 0;
                try {
                    localStorage.setItem(KEY, String(t ? t + DAY : 0));
                    localStorage.setItem(CHECKED, JSON.stringify({ uid: user.uid, at: Date.now() }));
                } catch (e) { /* yok say */ }
                apply();
            } catch (e) { console.log('Tarot durumu okunamadı:', e); }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { apply(); refresh(); });
    } else { apply(); refresh(); }
    setInterval(apply, 60 * 1000); // süre dolunca ikon tekrar tarot sayfasına döner
})();
