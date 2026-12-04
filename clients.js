// Astrologlar: sidebar'daki "Astrologlar" bağlantısı alttan yükselen bir sayfa açar.
// Yüksekliği içeriğe göre; bir astroloğa tıklayınca astrolog.html?id=... (randevu sayfası) açılır.
window.ASTROLOGERS = [
    { id: '1', name: 'Tuğba Şenol', photo: 'danisan1.jpg' }
];
window.astrologerInitials = function (name) {
    return name.split(/\s+/).map(w => w.charAt(0)).join('').slice(0, 2).toLocaleUpperCase('tr-TR');
};
(function () {
    const CLIENTS = window.ASTROLOGERS;

    const css = `
        .clients-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.45); z-index: 300;
            opacity: 0; visibility: hidden; transition: opacity 0.3s ease, visibility 0s linear 0.3s; }
        .clients-overlay.active { opacity: 1; visibility: visible; transition: opacity 0.3s ease; }
        .clients-sheet { position: fixed; left: 0; right: 0; bottom: 0; margin: 0 auto; max-width: 480px;
            background: #fff; border-radius: 18px 18px 0 0; z-index: 301;
            padding: 18px 20px calc(24px + env(safe-area-inset-bottom));
            box-shadow: 0 -6px 24px rgba(0,0,0,0.12);
            transform: translateY(calc(100% + 30px)); transition: transform 0.35s ease;
            font-family: 'Times New Roman', Times, serif; }
        .clients-sheet.active { transform: translateY(0); }
        .clients-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
        .clients-title { font-size: 1.15rem; font-weight: 700; letter-spacing: 1px; color: #000; }
        .clients-close { width: 36px; height: 36px; margin-right: -8px; background: none; border: none; cursor: pointer;
            display: flex; align-items: center; justify-content: center; }
        .clients-close svg { width: 22px; height: 22px; stroke: #000; stroke-width: 2.2; stroke-linecap: round; }
        .clients-list { display: flex; flex-direction: column; }
        .client-row { display: flex; align-items: center; gap: 14px; padding: 8px 0; cursor: pointer; text-decoration: none; -webkit-tap-highlight-color: transparent; }
        .client-row:active { opacity: 0.6; }
        .client-photo { width: 52px; height: 52px; border-radius: 50%; object-fit: cover; flex-shrink: 0;
            background: #ececf0; display: flex; align-items: center; justify-content: center;
            font-size: 1.05rem; font-weight: 700; color: #555; }
        .client-name { font-size: 1.05rem; color: #000; }
    `;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    function build() {
        const overlay = document.createElement('div');
        overlay.className = 'clients-overlay';
        const sheet = document.createElement('div');
        sheet.className = 'clients-sheet';
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-label', 'Astrologlar');
        sheet.innerHTML = `
            <div class="clients-head">
                <div class="clients-title">Astrologlar</div>
                <button class="clients-close" aria-label="Kapat">
                    <svg viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
            </div>
            <div class="clients-list"></div>`;
        const list = sheet.querySelector('.clients-list');
        CLIENTS.forEach(c => {
            const row = document.createElement('a');
            row.className = 'client-row';
            row.href = 'astrolog.html?id=' + encodeURIComponent(c.id);
            const img = document.createElement('img');
            img.className = 'client-photo';
            img.alt = '';
            img.src = c.photo;
            // Fotoğraf yoksa baş harfler gösterilir
            img.onerror = () => {
                const ph = document.createElement('div');
                ph.className = 'client-photo';
                ph.textContent = window.astrologerInitials(c.name);
                img.replaceWith(ph);
            };
            const name = document.createElement('div');
            name.className = 'client-name';
            name.textContent = c.name;
            row.append(img, name);
            list.appendChild(row);
        });
        document.body.append(overlay, sheet);
        overlay.addEventListener('click', closeClients);
        sheet.querySelector('.clients-close').addEventListener('click', closeClients);
        return { overlay, sheet };
    }

    let els = null;
    function openClients() {
        if (!els) els = build();
        // Sidebar açıksa kapat
        document.getElementById('sidebar')?.classList.remove('active');
        document.getElementById('sidebarOverlay')?.classList.remove('active');
        void els.sheet.offsetWidth;
        els.overlay.classList.add('active');
        els.sheet.classList.add('active');
    }
    function closeClients() {
        if (!els) return;
        els.overlay.classList.remove('active');
        els.sheet.classList.remove('active');
    }
    window.openClients = openClients;
    window.closeClients = closeClients;
})();
