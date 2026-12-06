// ─── Uyum: 2. kişi ekleme / düzenleme sayfası, Düzenle-Sil sayfası, ödüllü reklam ─
// Doğum Bilgileri sayfasıyla (birth-sheet.js) aynı ölçüde, alttan yükselen sayfa.
// Görünüm için birth-sheet.js'in eklediği .birth-sheet stilleri kullanılır;
// yer araması da oradan gelir (window.mistixGeoSearch).
//   openPartnerSheet(partner|null, onSave)  → onSave({ name, relation, day, month, year, hour, minute, place, latitude, longitude, timezone })
//   openPartnerActions(partner, { onEdit, onDelete })
//   showRewardedAd() → Promise (reklam bitince çözülür)
// ─────────────────────────────────────────────────────────────────────────────
(function () {
    const css = `
        .partner-rel { display: flex; gap: 8px; }
        .partner-rel button { flex: 1; padding: 11px; border: 2px solid #e8e8ed; border-radius: 10px; background: #fff;
            font-family: 'Times New Roman', Times, serif; font-size: 1rem; color: #000; cursor: pointer; }
        .partner-rel button.on { border-color: #000; background: #000; color: #fff; }
        .partner-actions button { width: 100%; padding: 14px; margin-top: 8px; border-radius: 10px; cursor: pointer;
            font-family: 'Times New Roman', Times, serif; font-size: 1rem; font-weight: 700; }
        .partner-actions .pa-edit { background: #000; color: #fff; border: none; }
        .partner-actions .pa-delete { background: #fff; color: #e74c3c; border: 2px solid #e8e8ed; }
        .reward-ad { position: fixed; inset: 0; z-index: 400; background: #fff; display: none;
            flex-direction: column; align-items: center; justify-content: center; padding: 24px;
            font-family: 'Times New Roman', Times, serif; text-align: center; }
        .reward-ad.active { display: flex; }
        .reward-ad .ra-badge { position: fixed; top: 8px; right: 8px; background: #ff3b30; color: #fff; font-size: 0.7rem;
            font-weight: 700; padding: 4px 10px; border-radius: 4px; letter-spacing: 1px; }
        .reward-ad .ra-title { font-size: 1.2rem; font-weight: 700; margin-bottom: 12px; }
        .reward-ad .ra-status { font-size: 0.95rem; color: #555; }
    `;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const pad = n => String(n).padStart(2, '0');
    function sheetShell(title) {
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
            <div class="sheet-content"></div>`;
        sheet.querySelector('.birth-sheet-title').textContent = title;
        document.body.append(overlay, sheet);
        const close = () => { overlay.classList.remove('active'); sheet.classList.remove('active'); };
        overlay.addEventListener('click', close);
        sheet.querySelector('.birth-sheet-close').addEventListener('click', close);
        return { overlay, sheet, content: sheet.querySelector('.sheet-content'), close,
            open() { void sheet.offsetWidth; overlay.classList.add('active'); sheet.classList.add('active'); } };
    }

    // ---- Kişi ekle / düzenle ----
    let form = null, onSaveCb = null, selectedPlace = null, relation = 'romantic', searchTimer = null, searchSeq = 0;
    function buildForm() {
        const s = sheetShell('Kişi Ekle');
        s.content.innerHTML = `
            <div class="birth-sheet-field">
                <div class="birth-sheet-label">Ad Soyad</div>
                <input class="birth-sheet-input" id="psName" type="text" autocomplete="off" autocapitalize="words" maxlength="40" placeholder="Ad Soyad">
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label">İlişki</div>
                <div class="partner-rel">
                    <button type="button" data-rel="romantic">Sevgili</button>
                    <button type="button" data-rel="friendship">Arkadaş</button>
                </div>
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label">Doğum Tarihi</div>
                <div class="birth-sheet-row">
                    <input class="birth-sheet-input" id="psDay"   type="number" inputmode="numeric" min="1" max="31" placeholder="Gün">
                    <input class="birth-sheet-input" id="psMonth" type="number" inputmode="numeric" min="1" max="12" placeholder="Ay">
                    <input class="birth-sheet-input" id="psYear"  type="number" inputmode="numeric" min="1900" max="2100" placeholder="Yıl">
                </div>
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label">Doğum Yeri</div>
                <div class="birth-place-wrap">
                    <input class="birth-sheet-input" id="psPlace" type="text" autocomplete="off" autocapitalize="words" spellcheck="false" placeholder="İl veya ilçe yazın">
                    <ul class="birth-place-list" id="psPlaceList"></ul>
                </div>
            </div>
            <div class="birth-sheet-field">
                <div class="birth-sheet-label">Doğum Saati</div>
                <input class="birth-sheet-input" id="psTime" type="time">
            </div>
            <button class="birth-sheet-save" id="psSave">Kaydet</button>
            <div class="birth-sheet-msg" id="psMsg"></div>`;
        s.content.querySelectorAll('[data-rel]').forEach(b => b.addEventListener('click', () => setRelation(b.dataset.rel)));
        const place = s.content.querySelector('#psPlace');
        place.addEventListener('input', () => { selectedPlace = null; schedulePlaceSearch(place.value); });
        s.content.querySelector('#psSave').addEventListener('click', save);
        return s;
    }
    const $ = id => form.content.querySelector('#' + id);
    function setMsg(text, kind) { const m = $('psMsg'); m.textContent = text; m.className = 'birth-sheet-msg' + (kind ? ' ' + kind : ''); }
    function setRelation(r) {
        relation = r === 'friendship' ? 'friendship' : 'romantic';
        form.content.querySelectorAll('[data-rel]').forEach(b => b.classList.toggle('on', b.dataset.rel === relation));
    }
    function renderPlaces(items, info) {
        const list = $('psPlaceList');
        list.innerHTML = '';
        if (info) { const li = document.createElement('li'); li.className = 'info'; li.textContent = info; list.appendChild(li); return; }
        items.forEach(r => {
            const label = window.mistixPlaceLabel ? window.mistixPlaceLabel(r) : r.name;
            const li = document.createElement('li');
            const i = label.indexOf(', ');
            li.textContent = i > 0 ? label.slice(0, i) : label;
            if (i > 0) { const sm = document.createElement('small'); sm.textContent = ' ' + label.slice(i + 2); li.appendChild(sm); }
            li.addEventListener('click', () => {
                selectedPlace = { place: label, latitude: r.latitude, longitude: r.longitude, timezone: r.timezone || null };
                $('psPlace').value = label;
                list.innerHTML = '';
            });
            list.appendChild(li);
        });
    }
    function schedulePlaceSearch(q) {
        clearTimeout(searchTimer);
        q = q.trim();
        if (q.length < 2) { renderPlaces([]); return; }
        searchTimer = setTimeout(async () => {
            const seq = ++searchSeq;
            renderPlaces([], 'Aranıyor…');
            const results = window.mistixGeoSearch ? await window.mistixGeoSearch(q, false) : [];
            if (seq !== searchSeq) return;
            renderPlaces(results.slice(0, 6), results.length ? null : 'Yer bulunamadı');
        }, 300);
    }
    function save() {
        const name = $('psName').value.trim().replace(/\s+/g, ' ');
        const day = parseInt($('psDay').value, 10), month = parseInt($('psMonth').value, 10), year = parseInt($('psYear').value, 10);
        const time = $('psTime').value;
        if (!name) { setMsg('Lütfen adını yazın.', 'error'); return; }
        if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 1900 && year <= new Date().getFullYear())) {
            setMsg('Lütfen geçerli bir doğum tarihi girin.', 'error'); return;
        }
        if (!selectedPlace) { setMsg('Lütfen doğum yerini listeden seçin.', 'error'); return; }
        if (!/^\d{2}:\d{2}/.test(time)) { setMsg('Lütfen doğum saatini girin.', 'error'); return; }
        const p = { name, relation, day, month, year, hour: parseInt(time.slice(0, 2), 10), minute: parseInt(time.slice(3, 5), 10), ...selectedPlace };
        form.close();
        if (onSaveCb) onSaveCb(p);
    }
    window.openPartnerSheet = function (partner, onSave) {
        if (!form) form = buildForm();
        onSaveCb = onSave;
        form.sheet.querySelector('.birth-sheet-title').textContent = partner ? 'Kişiyi Düzenle' : 'Kişi Ekle';
        setMsg('');
        $('psPlaceList').innerHTML = '';
        $('psName').value = partner ? partner.name || '' : '';
        $('psDay').value = partner ? partner.day : '';
        $('psMonth').value = partner ? partner.month : '';
        $('psYear').value = partner ? partner.year : '';
        $('psTime').value = partner && Number.isInteger(partner.hour) ? pad(partner.hour) + ':' + pad(partner.minute || 0) : '';
        $('psPlace').value = partner ? partner.place || '' : '';
        selectedPlace = partner && partner.place && typeof partner.latitude === 'number'
            ? { place: partner.place, latitude: partner.latitude, longitude: partner.longitude, timezone: partner.timezone || null } : null;
        setRelation(partner ? partner.relation : 'romantic');
        form.open();
    };

    // ---- Uzun basınca: Düzenle / Sil ----
    let actions = null, actionCbs = {};
    window.openPartnerActions = function (partner, cbs) {
        if (!actions) {
            actions = sheetShell('');
            actions.content.innerHTML = '<div class="partner-actions"><button class="pa-edit">Düzenle</button><button class="pa-delete">Sil</button></div>';
            actions.content.querySelector('.pa-edit').addEventListener('click', () => { actions.close(); actionCbs.onEdit && actionCbs.onEdit(); });
            actions.content.querySelector('.pa-delete').addEventListener('click', () => { actions.close(); actionCbs.onDelete && actionCbs.onDelete(); });
        }
        actionCbs = cbs || {};
        actions.sheet.querySelector('.birth-sheet-title').textContent = partner.name || '';
        actions.open();
    };

    // ---- Ödüllü reklam (ad.html ile aynı deneme reklamı: 3 saniye) ----
    window.showRewardedAd = function () {
        return new Promise(resolve => {
            let el = document.querySelector('.reward-ad');
            if (!el) {
                el = document.createElement('div');
                el.className = 'reward-ad';
                el.innerHTML = '<div class="ra-badge">TEST REKLAM</div><div class="ra-title">Reklam</div><div class="ra-status"></div>';
                document.body.appendChild(el);
            }
            const status = el.querySelector('.ra-status');
            el.classList.add('active');
            let remaining = 3;
            status.textContent = 'Reklam: ' + remaining + ' saniye...';
            const timer = setInterval(() => {
                remaining--;
                if (remaining > 0) { status.textContent = 'Reklam: ' + remaining + ' saniye...'; return; }
                clearInterval(timer);
                el.classList.remove('active');
                resolve();
            }, 1000);
        });
    };
})();
