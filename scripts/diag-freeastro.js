'use strict';
// GEÇİCİ tanı betiği: aynı isteği farklı başlıklarla dener.
const KEY = (process.env.FREEASTRO_API_KEY || '').trim();
console.log(`Anahtar: ${KEY.length} karakter, ${KEY.slice(0, 4)}…${KEY.slice(-2)}`);
const body = JSON.stringify({ year: 1879, month: 3, day: 14, hour: 11, minute: 30, city: 'Ulm, Germany', lat: 48.4011, lng: 9.9876, tz_str: 'AUTO', house_system: 'placidus' });
const variants = {
    'node varsayılan': {},
    'tarayıcı UA + Origin': {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Origin': 'https://www.freeastroapi.com',
        'Referer': 'https://www.freeastroapi.com/'
    }
};
(async () => {
    for (const [name, extra] of Object.entries(variants)) {
        const res = await fetch('https://api.freeastroapi.com/api/v1/natal/calculate', {
            method: 'POST', headers: { 'x-api-key': KEY, 'Content-Type': 'application/json', ...extra }, body
        });
        const text = await res.text();
        console.log(`[${name}] HTTP ${res.status} server=${res.headers.get('server')} cf-ray=${res.headers.get('cf-ray') ? 'var' : 'yok'} → ${text.slice(0, 120)}`);
        await new Promise(r => setTimeout(r, 1500));
    }
    const ip = await (await fetch('https://api.ipify.org')).text().catch(() => '?');
    console.log('GitHub sunucusunun IP adresi:', ip);
})();
