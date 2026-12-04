// Kartlar: sidebar'daki "Kartlar" bağlantısı kart anlamlarını (cardsinfo.html) ayrı sayfaya
// gitmek yerine, alt bar üst sınırından üst bar alt sınırına kadar alttan yükselen bir sayfada açar.
(function () {
    const css = `
        .cards-sheet-overlay { position: fixed; top: 60px; bottom: 68px; left: 0; right: 0;
            overflow: hidden; z-index: 9; visibility: hidden; pointer-events: none;
            transition: visibility 0s linear 0.4s; }
        .cards-sheet-overlay.active { visibility: visible; pointer-events: auto; transition-delay: 0s; }
        .cards-sheet-box { position: relative; width: 100%; height: 100%; background: #fff;
            border-radius: 16px 16px 0 0; box-shadow: 0 -4px 20px rgba(0,0,0,0.12);
            display: flex; flex-direction: column;
            transform: translateY(100%); transition: transform 0.4s cubic-bezier(0.22, 1, 0.36, 1); }
        .cards-sheet-overlay.active .cards-sheet-box { transform: translateY(0); }
        .cards-sheet-head { flex-shrink: 0; height: 52px; display: flex; align-items: center; justify-content: center;
            position: relative; font-family: 'Times New Roman', Times, serif;
            font-size: 1.15rem; font-weight: 700; letter-spacing: 1px; color: #000; }
        .cards-sheet-close { position: absolute; top: 8px; right: 16px; width: 36px; height: 36px;
            background: none; border: none; font-size: 1.8rem; line-height: 1; color: #888; cursor: pointer; }
        .cards-sheet-frame { flex: 1; width: 100%; border: 0; display: block; }
    `;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    let els = null;
    function build() {
        const overlay = document.createElement('div');
        overlay.className = 'cards-sheet-overlay';
        overlay.innerHTML = `
            <div class="cards-sheet-box" role="dialog">
                <div class="cards-sheet-head">
                    <span class="cards-sheet-title"></span>
                    <button class="cards-sheet-close" aria-label="Kapat">&times;</button>
                </div>
                <iframe class="cards-sheet-frame" title="Kartlar"></iframe>
            </div>`;
        const title = (typeof t === 'function' && t('sidebarCards')) || 'Kartlar';
        overlay.querySelector('.cards-sheet-title').textContent = title;
        overlay.querySelector('.cards-sheet-close').addEventListener('click', closeCardsSheet);
        document.body.appendChild(overlay);
        return { overlay, frame: overlay.querySelector('.cards-sheet-frame') };
    }

    function openCardsSheet() {
        if (!els) els = build();
        if (!els.frame.getAttribute('src')) els.frame.src = 'cardsinfo.html?embed=1';
        document.getElementById('sidebar')?.classList.remove('active');
        document.getElementById('sidebarOverlay')?.classList.remove('active');
        void els.overlay.offsetWidth;
        els.overlay.classList.add('active');
    }
    function closeCardsSheet() {
        if (els) els.overlay.classList.remove('active');
    }
    window.openCardsSheet = openCardsSheet;
    window.closeCardsSheet = closeCardsSheet;
})();
