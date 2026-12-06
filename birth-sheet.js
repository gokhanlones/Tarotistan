// Doğum Bilgileri: sidebar'daki "Doğum Tarihi" bağlantısı alttan yükselen, içeriği kadar
// yüksek bir sayfa açar. Doğum tarihi, doğum yeri ve doğum saati alt alta.
// Kaydedince users/{uid}.birthInfo'ya (merge) yazar ve 'birthinfo-saved' olayı yayar.
// natalStatus 'pending' olur; scripts/fetch-natal.js haritayı FreeAstroAPI'den çekip natalChart'a yazar.
// Üç bilgi de zorunlu. Doğum yeri, yazarken çıkan listeden seçilir (Open-Meteo Geocoding,
// anahtarsız ve ücretsiz); seçilen yerin enlem, boylam ve saat dilimi de kaydedilir. Bilgileri eksik kullanıcıda:
//  - alt bardaki astroloji butonu pasif olur (html.birth-incomplete),
//  - <script src="birth-sheet.js" data-auto-open> olan sayfada (ana sayfa) bu sayfa otomatik açılır,
//  - <script ... data-require-complete> olan sayfadan (astroloji) ana sayfaya yönlendirilir.
(function () {
    const script = document.currentScript;
    const AUTO_OPEN = script && script.hasAttribute('data-auto-open');
    const REQUIRE = script && script.hasAttribute('data-require-complete');
    const CACHE_KEY = 'mistix_birthComplete';

    function isComplete(b) {
        return !!(b && b.day && b.month && b.year && (b.place || b.city) &&
            typeof b.latitude === 'number' && typeof b.longitude === 'number' &&
            Number.isInteger(b.hour) && Number.isInteger(b.minute));
    }
    function setStatus(complete) {
        document.documentElement.classList.toggle('birth-incomplete', !complete);
        try { localStorage.setItem(CACHE_KEY, complete ? '1' : '0'); } catch (e) {}
        const nav = document.getElementById('navAstrology');
        if (nav) {
            if (complete) { nav.removeAttribute('aria-disabled'); nav.removeAttribute('tabindex'); }
            else { nav.setAttribute('aria-disabled', 'true'); nav.setAttribute('tabindex', '-1'); }
        }
    }
    // Önbellekteki son durumu hemen uygula (sayfa açılırken buton yanıp sönmesin)
    try {
        if (localStorage.getItem(CACHE_KEY) === '0') document.documentElement.classList.add('birth-incomplete');
        if (REQUIRE && localStorage.getItem(CACHE_KEY) === '0') location.replace('dashboard.html');
    } catch (e) {}

    const css = `
        html.birth-incomplete #navAstrology { opacity: 0.3; pointer-events: none; filter: grayscale(1); }
        .birth-sheet-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.45); z-index: 300;
            opacity: 0; visibility: hidden; transition: opacity 0.3s ease, visibility 0s linear 0.3s; }
        .birth-sheet-overlay.active { opacity: 1; visibility: visible; transition: opacity 0.3s ease; }
        .birth-sheet { position: fixed; left: 0; right: 0; bottom: 0; margin: 0 auto; max-width: 480px;
            background: #fff; border-radius: 18px 18px 0 0; z-index: 301;
            padding: 18px 20px calc(24px + env(safe-area-inset-bottom));
            box-shadow: 0 -6px 24px rgba(0,0,0,0.12);
            transform: translateY(calc(100% + 30px)); transition: transform 0.35s ease;
            font-family: 'Times New Roman', Times, serif; }
        .birth-sheet.active { transform: translateY(0); }
        /* Alttan açılan sayfalar parmakla aşağı çekilerek kapanır; X yerine tutamaç çizgisi */
        .birth-sheet::before { content: ''; display: block; width: 40px; height: 5px; border-radius: 3px;
            background: #d5d5da; margin: -8px auto 14px; }
        .birth-sheet-close, .reading-sheet-close { display: none !important; }
        .reading-sheet-icons { padding-left: 0 !important; }
        .birth-sheet-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
        .birth-sheet-title { font-size: 1.15rem; font-weight: 700; letter-spacing: 1px; color: #000; }
        .birth-sheet-close { width: 36px; height: 36px; margin-right: -8px; background: none; border: none; cursor: pointer;
            display: flex; align-items: center; justify-content: center; }
        .birth-sheet-close svg { width: 22px; height: 22px; stroke: #000; stroke-width: 2.2; stroke-linecap: round; }
        .birth-sheet-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
        .birth-sheet-label { font-size: 0.85rem; font-weight: 700; color: #000; }
        .birth-sheet-row { display: flex; gap: 8px; }
        .birth-sheet-input { width: 100%; min-width: 0; padding: 12px; border: 2px solid #e8e8ed; border-radius: 10px;
            font-family: 'Times New Roman', Times, serif; font-size: 1rem; color: #000; background: #fff;
            outline: none; -webkit-appearance: none; appearance: none; }
        .birth-sheet-input:focus { border-color: #000; }
        .birth-sheet-input::placeholder { color: #aaa; }
        .birth-place-wrap { position: relative; }
        .birth-place-list { list-style: none; margin: 6px 0 0; padding: 0; border: 1px solid #e8e8ed; border-radius: 10px;
            overflow: hidden; background: #fff; }
        .birth-place-list:empty { display: none; }
        .birth-place-list li { padding: 10px 12px; font-size: 0.95rem; color: #000; cursor: pointer; border-bottom: 1px solid #f0f0f0; }
        .birth-place-list li:last-child { border-bottom: none; }
        .birth-place-list li:active, .birth-place-list li:hover { background: #f5f5f7; }
        .birth-place-list li small { color: #888; font-size: 0.8rem; }
        .birth-place-list li.info { color: #888; cursor: default; background: none; }
        .birth-sheet-save { width: 100%; margin-top: 4px; padding: 14px; background: #000; color: #fff; border: none;
            border-radius: 10px; font-family: 'Times New Roman', Times, serif; font-size: 1rem; font-weight: 700; cursor: pointer; }
        .birth-sheet-save:disabled { background: #ccc; }
        .birth-sheet-msg { font-size: 0.85rem; text-align: center; min-height: 20px; margin-top: 8px; }
        .birth-sheet-msg.success { color: #28a745; }
        .birth-sheet-msg.error { color: #e74c3c; }
    `;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const tr = (k, fb) => (typeof t === 'function' && t(k) && t(k) !== k) ? t(k) : fb;
    const pad = n => String(n).padStart(2, '0');

    let els = null;
    function build() {
        const overlay = document.createElement('div');
        overlay.className = 'birth-sheet-overlay';
        const sheet = document.createElement('div');
        sheet.className = 'birth-sheet';
        sheet.setAttribute('role', 'dialog');
        sheet.innerHTML = `
            <div class="birth-sheet-head">
                <div class="birth-sheet-title"></div>
                <button class="birth-sheet-close" aria-label="Kapat">
                    <svg viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label" data-l="name"></div>
                <input class="birth-sheet-input" id="bsName" type="text" autocomplete="name" autocapitalize="words" maxlength="80">
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label" data-l="date"></div>
                <div class="birth-sheet-row">
                    <input class="birth-sheet-input" id="bsDay"   type="number" inputmode="numeric" min="1" max="31">
                    <input class="birth-sheet-input" id="bsMonth" type="number" inputmode="numeric" min="1" max="12">
                    <input class="birth-sheet-input" id="bsYear"  type="number" inputmode="numeric" min="1900" max="2100">
                </div>
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label" data-l="place"></div>
                <div class="birth-place-wrap">
                    <input class="birth-sheet-input" id="bsPlace" type="text" autocomplete="off" autocapitalize="words" spellcheck="false">
                    <ul class="birth-place-list" id="bsPlaceList"></ul>
                </div>
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label" data-l="time"></div>
                <input class="birth-sheet-input" id="bsTime" type="time">
            </div>
            <button class="birth-sheet-save" id="bsSave"></button>
            <div class="birth-sheet-msg" id="bsMsg"></div>`;
        const en = typeof getLang === 'function' && getLang() === 'en';
        sheet.querySelector('.birth-sheet-title').textContent = tr('birthInfoTitle', 'Doğum Bilgileri');
        sheet.querySelector('[data-l="name"]').textContent  = en ? 'Full name at birth' : 'Doğumda verilen ad soyad';
        sheet.querySelector('#bsName').placeholder = en ? 'First Middle Last' : 'Ad İkinci Ad Soyad';
        sheet.querySelector('[data-l="date"]').textContent  = en ? 'Date of Birth' : 'Doğum Tarihi';
        sheet.querySelector('[data-l="place"]').textContent = en ? 'Place of Birth' : 'Doğum Yeri';
        sheet.querySelector('[data-l="time"]').textContent  = en ? 'Time of Birth' : 'Doğum Saati';
        sheet.querySelector('#bsDay').placeholder   = tr('birthDay', 'Gün');
        sheet.querySelector('#bsMonth').placeholder = tr('birthMonth', 'Ay');
        sheet.querySelector('#bsYear').placeholder  = tr('birthYear', 'Yıl');
        sheet.querySelector('#bsPlace').placeholder = en ? 'Type a city or district' : 'İl veya ilçe yazın';
        sheet.querySelector('#bsSave').textContent  = tr('birthSaveBtn', 'Kaydet');
        document.body.append(overlay, sheet);
        overlay.addEventListener('click', closeBirthSheet);
        sheet.querySelector('.birth-sheet-close').addEventListener('click', closeBirthSheet);
        window.mistixSwipeClose(sheet, closeBirthSheet);
        sheet.querySelector('#bsSave').addEventListener('click', save);
        const placeInput = sheet.querySelector('#bsPlace');
        placeInput.addEventListener('input', () => { selectedPlace = null; schedulePlaceSearch(placeInput.value); });
        return { overlay, sheet };
    }

    function $(id) { return els.sheet.querySelector('#' + id); }
    function setMsg(text, kind) { const m = $('bsMsg'); m.textContent = text; m.className = 'birth-sheet-msg' + (kind ? ' ' + kind : ''); }

    // ---- Doğum yeri arama (Open-Meteo Geocoding API) ----
    let selectedPlace = null, searchTimer = null, searchSeq = 0;
    function placeLabel(r) {
        const parts = [r.name];
        if (r.admin2 && r.admin2 !== r.name) parts.push(r.admin2);
        if (r.admin1 && r.admin1 !== r.name && r.admin1 !== r.admin2) parts.push(r.admin1);
        if (r.country) parts.push(r.country);
        return parts.join(', ');
    }
    function renderPlaces(items, info) {
        const list = $('bsPlaceList');
        list.innerHTML = '';
        if (info) { const li = document.createElement('li'); li.className = 'info'; li.textContent = info; list.appendChild(li); return; }
        items.forEach(r => {
            const li = document.createElement('li');
            const label = placeLabel(r);
            const i = label.indexOf(', ');
            li.textContent = i > 0 ? label.slice(0, i) : label;
            if (i > 0) { const sm = document.createElement('small'); sm.textContent = ' ' + label.slice(i + 2); li.appendChild(sm); }
            li.addEventListener('click', () => {
                selectedPlace = { place: label, latitude: r.latitude, longitude: r.longitude, timezone: r.timezone || null,
                    country: r.country || null, countryCode: r.country_code || null, admin1: r.admin1 || null, admin2: r.admin2 || null };
                $('bsPlace').value = label;
                list.innerHTML = '';
            });
            list.appendChild(li);
        });
    }
    function schedulePlaceSearch(q) {
        clearTimeout(searchTimer);
        q = q.trim();
        if (q.length < 2) { renderPlaces([]); return; }
        searchTimer = setTimeout(() => searchPlaces(q), 300);
    }
    // Önce Open-Meteo, sonuç gelmezse / hata olursa OpenStreetMap Nominatim (ikisi de anahtarsız)
    async function geoOpenMeteo(q, en) {
        const url = 'https://geocoding-api.open-meteo.com/v1/search?count=10&format=json&language=' + (en ? 'en' : 'tr') +
            '&name=' + encodeURIComponent(q);
        const res = await fetch(url);
        if (!res.ok) throw new Error('open-meteo ' + res.status);
        const data = await res.json();
        return (data.results || []).filter(r => typeof r.latitude === 'number');
    }
    async function geoNominatim(q, en) {
        const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&accept-language=' +
            (en ? 'en' : 'tr') + '&q=' + encodeURIComponent(q);
        const res = await fetch(url);
        if (!res.ok) throw new Error('nominatim ' + res.status);
        const data = await res.json();
        return data.filter(r => ['city', 'town', 'village', 'administrative', 'suburb', 'municipality', 'county', 'province', 'state', 'district']
                .includes(r.addresstype || r.type))
            .map(r => {
                const a = r.address || {};
                const cc = (a.country_code || '').toUpperCase();
                return {
                    name: r.name || (r.display_name || '').split(',')[0],
                    latitude: parseFloat(r.lat), longitude: parseFloat(r.lon),
                    country: a.country, country_code: cc,
                    admin1: a.province || a.state, admin2: a.town || a.county || a.city_district || a.city,
                    timezone: cc === 'TR' ? 'Europe/Istanbul' : null
                };
            }).filter(r => !isNaN(r.latitude) && !isNaN(r.longitude));
    }
    async function searchPlaces(q) {
        const seq = ++searchSeq;
        const en = typeof getLang === 'function' && getLang() === 'en';
        renderPlaces([], en ? 'Searching…' : 'Aranıyor…');
        let results = [];
        try { results = await geoOpenMeteo(q, en); } catch (e) { console.log('Yer arama (Open-Meteo):', e); }
        if (!results.length) {
            try { results = await geoNominatim(q, en); } catch (e) { console.log('Yer arama (Nominatim):', e); }
        }
        if (seq !== searchSeq) return;
        // Türkiye'deki yerler önce
        results.sort((a, b) => (b.country_code === 'TR') - (a.country_code === 'TR'));
        renderPlaces(results.slice(0, 6), results.length ? null : (en ? 'No place found' : 'Yer bulunamadı'));
    }

    async function load() {
        const user = firebase.auth().currentUser;
        if (!user) return;
        try {
            const doc = await firebase.firestore().collection('users').doc(user.uid).get();
            const d = doc.exists ? doc.data() : {};
            const b = d.birthInfo;
            loadedNum = d.numerologyName || null;
            loadedBirth = b || null;
            const nm = (b && b.name) || (loadedNum && loadedNum.birth) || '';
            if (nm) $('bsName').value = nm;
            if (!b) return;
            if (b.day) $('bsDay').value = b.day;
            if (b.month) $('bsMonth').value = b.month;
            if (b.year) $('bsYear').value = b.year;
            const place = b.place || [b.city, b.country].filter(Boolean).join(', ');
            if (place) $('bsPlace').value = place;
            if (place && typeof b.latitude === 'number' && typeof b.longitude === 'number') {
                selectedPlace = { place, latitude: b.latitude, longitude: b.longitude, timezone: b.timezone || null,
                    country: b.country || null, countryCode: b.countryCode || null, admin1: b.admin1 || null, admin2: b.admin2 || null };
            }
            if (Number.isInteger(b.hour) && Number.isInteger(b.minute)) $('bsTime').value = pad(b.hour) + ':' + pad(b.minute);
        } catch (e) { console.log('Doğum bilgisi yükleme hatası:', e); }
    }

    let loadedNum = null, loadedBirth = null;
    async function save() {
        const user = firebase.auth().currentUser;
        if (!user) return;
        const name = $('bsName').value.trim().replace(/\s+/g, ' ');
        if (name.split(' ').length < 2) {
            setMsg(typeof getLang === 'function' && getLang() === 'en' ? 'Please enter your first and last name.' : 'Lütfen adını ve soyadını birlikte yaz.', 'error');
            return;
        }
        const day = parseInt($('bsDay').value), month = parseInt($('bsMonth').value), year = parseInt($('bsYear').value);
        if (!(day >= 1 && day <= 31) || !(month >= 1 && month <= 12) || !(year >= 1900 && year <= 2100)) {
            setMsg(typeof getLang === 'function' && getLang() === 'en' ? 'Please enter a valid date of birth.' : 'Lütfen geçerli bir doğum tarihi girin.', 'error');
            return;
        }
        const en = typeof getLang === 'function' && getLang() === 'en';
        if (!selectedPlace) {
            setMsg($('bsPlace').value.trim()
                ? (en ? 'Please pick your place of birth from the list.' : 'Lütfen doğum yerinizi listeden seçin.')
                : (en ? 'Please enter your place of birth.' : 'Lütfen doğum yerinizi girin.'), 'error');
            return;
        }
        const time = $('bsTime').value;
        if (!/^\d{2}:\d{2}/.test(time)) { setMsg(en ? 'Please enter your time of birth.' : 'Lütfen doğum saatinizi girin.', 'error'); return; }
        const birthInfo = {
            name, day, month, year,
            ...selectedPlace,
            hour: parseInt(time.slice(0, 2)), minute: parseInt(time.slice(3, 5)),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        const btn = $('bsSave');
        btn.disabled = true;
        try {
            // Numeroloji ad ve doğum tarihinden hesaplanır: ikisinden biri değiştiyse yeniden hesaplansın
            const upd = { birthInfo, natalStatus: 'pending' };
            const lb = loadedBirth || {};
            let numRev = loadedNum && loadedNum.rev;
            if (!loadedNum || loadedNum.birth !== name || lb.day !== day || lb.month !== month || lb.year !== year) {
                numRev = Date.now();
                upd.numerologyName = { birth: name, rev: numRev };
                upd.numerologyPending = true;
            }
            await firebase.firestore().collection('users').doc(user.uid).set(upd, { merge: true });
            loadedNum = { birth: name, rev: numRev };
            loadedBirth = birthInfo;
            setStatus(true);
            // Harita hemen alınsın (astro-client.js yüklü sayfalarda)
            if (window.astroEnsureNatal) window.astroEnsureNatal(user.uid, { birthInfo });
            setMsg(tr('birthSaved', 'Doğum bilgileriniz kaydedildi.'), 'success');
            const detail = { name, numRev, day, month, year, place: birthInfo.place, hour: birthInfo.hour, minute: birthInfo.minute };
            setTimeout(() => { closeBirthSheet(); document.dispatchEvent(new CustomEvent('birthinfo-saved', { detail })); }, 700);
        } catch (err) {
            setMsg('Hata: ' + err.message, 'error');
        } finally {
            btn.disabled = false;
        }
    }

    function openBirthSheet() {
        if (!els) els = build();
        setMsg('');
        selectedPlace = null;
        $('bsPlaceList').innerHTML = '';
        document.getElementById('sidebar')?.classList.remove('active');
        document.getElementById('sidebarOverlay')?.classList.remove('active');
        load();
        void els.sheet.offsetWidth;
        els.overlay.classList.add('active');
        els.sheet.classList.add('active');
    }
    function closeBirthSheet() {
        if (!els) return;
        els.overlay.classList.remove('active');
        els.sheet.classList.remove('active');
    }
    // Giriş yapan kullanıcının doğum bilgileri tamam mı? Değilse butonu pasifleştir / sayfayı aç
    document.addEventListener('DOMContentLoaded', function () {
        if (typeof firebase === 'undefined' || !firebase.auth) return;
        firebase.auth().onAuthStateChanged(async function (user) {
            if (!user) return;
            try {
                const data = window.mistixUserData ? await window.mistixUserData(user.uid)
                    : await firebase.firestore().collection('users').doc(user.uid).get().then(d => d.exists ? d.data() : {});
                const complete = isComplete(data.birthInfo);
                setStatus(complete);
                if (!complete && REQUIRE) { location.replace('dashboard.html'); return; }
                if (!complete && AUTO_OPEN) setTimeout(openBirthSheet, 400);
                // Bilgisi önceden kayıtlı ama haritası hiç istenmemiş kullanıcılar için
                if (complete && !data.natalStatus) {
                    firebase.firestore().collection('users').doc(user.uid).set({ natalStatus: 'pending' }, { merge: true }).catch(() => {});
                }
            } catch (e) { console.log('Doğum bilgisi kontrol hatası:', e); }
        });
    });

    // Alttan açılan sayfayı parmakla aşağı çekip kapatma (tüm sayfalarda ortak).
    // İçerik aşağı kaydırılmışsa önce içerik kayar; en üstteyken çekince sayfa iner.
    window.mistixSwipeClose = function (sheet, close) {
        let y0 = null, dy = 0, dragging = false;
        sheet.addEventListener('touchstart', e => {
            y0 = null;
            if (e.touches.length !== 1) return;
            for (let el = e.target; el && el !== document.body; el = el.parentElement) {
                if (el.scrollTop > 0) return;
                if (el === sheet) break;
            }
            y0 = e.touches[0].clientY; dy = 0; dragging = false;
        }, { passive: true });
        sheet.addEventListener('touchmove', e => {
            if (y0 == null) return;
            dy = e.touches[0].clientY - y0;
            if (!dragging) {
                if (dy < -4) { y0 = null; return; }
                if (dy < 10) return;
                dragging = true;
                sheet.style.transition = 'none';
                if (document.activeElement && sheet.contains(document.activeElement)) document.activeElement.blur();
            }
            if (e.cancelable) e.preventDefault();
            sheet.style.transform = 'translateY(' + Math.max(0, dy) + 'px)';
        }, { passive: false });
        const end = () => {
            if (y0 == null) return;
            y0 = null;
            if (!dragging) return;
            dragging = false;
            sheet.style.transition = '';
            sheet.style.transform = '';
            if (dy > Math.min(110, sheet.offsetHeight * 0.25)) close();
        };
        sheet.addEventListener('touchend', end);
        sheet.addEventListener('touchcancel', end);
    };
    // Sayfalardaki yorum sayfası (#readingSheet) da aynı şekilde kapanır
    document.addEventListener('DOMContentLoaded', function () {
        const rs = document.getElementById('readingSheet'), rc = document.getElementById('readingSheetClose');
        if (rs && rc) window.mistixSwipeClose(rs, () => rc.click());
    });

    // Uyum sayfası (partner-sheet.js) aynı yer aramasını kullanır
    window.mistixGeoSearch = async function (q, en) {
        let results = [];
        try { results = await geoOpenMeteo(q, en); } catch (e) { console.log('Yer arama (Open-Meteo):', e); }
        if (!results.length) {
            try { results = await geoNominatim(q, en); } catch (e) { console.log('Yer arama (Nominatim):', e); }
        }
        return results.sort((a, b) => (b.country_code === 'TR') - (a.country_code === 'TR'));
    };
    window.mistixPlaceLabel = placeLabel;
    window.isBirthInfoComplete = isComplete;
    window.openBirthSheet = openBirthSheet;
    window.closeBirthSheet = closeBirthSheet;
})();
