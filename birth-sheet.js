// Doğum Bilgileri: sidebar'daki "Doğum Tarihi" bağlantısı alttan yükselen, içeriği kadar
// yüksek bir sayfa açar. Doğum tarihi, doğum yeri ve doğum saati alt alta.
// Kaydedince users/{uid}.birthInfo'ya (merge) yazar ve 'birthinfo-saved' olayı yayar.
// Üç bilgi de zorunlu. Bilgileri eksik kullanıcıda:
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
                <div class="birth-sheet-label" data-l="date"></div>
                <div class="birth-sheet-row">
                    <input class="birth-sheet-input" id="bsDay"   type="number" inputmode="numeric" min="1" max="31">
                    <input class="birth-sheet-input" id="bsMonth" type="number" inputmode="numeric" min="1" max="12">
                    <input class="birth-sheet-input" id="bsYear"  type="number" inputmode="numeric" min="1900" max="2100">
                </div>
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label" data-l="place"></div>
                <input class="birth-sheet-input" id="bsPlace" type="text" autocomplete="off">
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label" data-l="time"></div>
                <input class="birth-sheet-input" id="bsTime" type="time">
            </div>
            <button class="birth-sheet-save" id="bsSave"></button>
            <div class="birth-sheet-msg" id="bsMsg"></div>`;
        const en = typeof getLang === 'function' && getLang() === 'en';
        sheet.querySelector('.birth-sheet-title').textContent = tr('birthInfoTitle', 'Doğum Bilgileri');
        sheet.querySelector('[data-l="date"]').textContent  = en ? 'Date of Birth' : 'Doğum Tarihi';
        sheet.querySelector('[data-l="place"]').textContent = en ? 'Place of Birth' : 'Doğum Yeri';
        sheet.querySelector('[data-l="time"]').textContent  = en ? 'Time of Birth' : 'Doğum Saati';
        sheet.querySelector('#bsDay').placeholder   = tr('birthDay', 'Gün');
        sheet.querySelector('#bsMonth').placeholder = tr('birthMonth', 'Ay');
        sheet.querySelector('#bsYear').placeholder  = tr('birthYear', 'Yıl');
        sheet.querySelector('#bsPlace').placeholder = en ? 'City, country' : 'Şehir, ülke';
        sheet.querySelector('#bsSave').textContent  = tr('birthSaveBtn', 'Kaydet');
        document.body.append(overlay, sheet);
        overlay.addEventListener('click', closeBirthSheet);
        sheet.querySelector('.birth-sheet-close').addEventListener('click', closeBirthSheet);
        sheet.querySelector('#bsSave').addEventListener('click', save);
        return { overlay, sheet };
    }

    function $(id) { return els.sheet.querySelector('#' + id); }
    function setMsg(text, kind) { const m = $('bsMsg'); m.textContent = text; m.className = 'birth-sheet-msg' + (kind ? ' ' + kind : ''); }

    async function load() {
        const user = firebase.auth().currentUser;
        if (!user) return;
        try {
            const doc = await firebase.firestore().collection('users').doc(user.uid).get();
            const b = doc.exists ? doc.data().birthInfo : null;
            if (!b) return;
            if (b.day) $('bsDay').value = b.day;
            if (b.month) $('bsMonth').value = b.month;
            if (b.year) $('bsYear').value = b.year;
            const place = b.place || [b.city, b.country].filter(Boolean).join(', ');
            if (place) $('bsPlace').value = place;
            if (Number.isInteger(b.hour) && Number.isInteger(b.minute)) $('bsTime').value = pad(b.hour) + ':' + pad(b.minute);
        } catch (e) { console.log('Doğum bilgisi yükleme hatası:', e); }
    }

    async function save() {
        const user = firebase.auth().currentUser;
        if (!user) return;
        const day = parseInt($('bsDay').value), month = parseInt($('bsMonth').value), year = parseInt($('bsYear').value);
        if (!(day >= 1 && day <= 31) || !(month >= 1 && month <= 12) || !(year >= 1900 && year <= 2100)) {
            setMsg(typeof getLang === 'function' && getLang() === 'en' ? 'Please enter a valid date of birth.' : 'Lütfen geçerli bir doğum tarihi girin.', 'error');
            return;
        }
        const en = typeof getLang === 'function' && getLang() === 'en';
        const place = $('bsPlace').value.trim();
        if (!place) { setMsg(en ? 'Please enter your place of birth.' : 'Lütfen doğum yerinizi girin.', 'error'); return; }
        const time = $('bsTime').value;
        if (!/^\d{2}:\d{2}/.test(time)) { setMsg(en ? 'Please enter your time of birth.' : 'Lütfen doğum saatinizi girin.', 'error'); return; }
        const birthInfo = {
            day, month, year, place,
            hour: parseInt(time.slice(0, 2)), minute: parseInt(time.slice(3, 5)),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        const btn = $('bsSave');
        btn.disabled = true;
        try {
            await firebase.firestore().collection('users').doc(user.uid).set({ birthInfo }, { merge: true });
            setStatus(true);
            setMsg(tr('birthSaved', 'Doğum bilgileriniz kaydedildi.'), 'success');
            const detail = { day, month, year, place: birthInfo.place, hour: birthInfo.hour, minute: birthInfo.minute };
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
                const doc = await firebase.firestore().collection('users').doc(user.uid).get();
                const complete = isComplete(doc.exists ? doc.data().birthInfo : null);
                setStatus(complete);
                if (!complete && REQUIRE) { location.replace('dashboard.html'); return; }
                if (!complete && AUTO_OPEN) setTimeout(openBirthSheet, 400);
            } catch (e) { console.log('Doğum bilgisi kontrol hatası:', e); }
        });
    });

    window.isBirthInfoComplete = isComplete;
    window.openBirthSheet = openBirthSheet;
    window.closeBirthSheet = closeBirthSheet;
})();
