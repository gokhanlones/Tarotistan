'use strict';

// ─── Yerel doğum haritası hesabı (tropikal, Placidus) ─────────────────────────
// FreeAstroAPI kullanılamadığında (anahtar/kota) aynı şekilde veri üretir.
// Gezegen konumları astronomy-engine ile (VSOP87 tabanlı, ~1 yay dakikası).
// Chiron hesaplanmaz; Ay düğümü ve Lilith ortalama (mean) değerlerdir.
// ─────────────────────────────────────────────────────────────────────────────

const A = require('astronomy-engine');

const SIGNS = ['Ari', 'Tau', 'Gem', 'Can', 'Leo', 'Vir', 'Lib', 'Sco', 'Sag', 'Cap', 'Aqu', 'Pis'];
const BODIES = [
    ['sun', 'Sun'], ['moon', 'Moon'], ['mercury', 'Mercury'], ['venus', 'Venus'], ['mars', 'Mars'],
    ['jupiter', 'Jupiter'], ['saturn', 'Saturn'], ['uranus', 'Uranus'], ['neptune', 'Neptune'], ['pluto', 'Pluto']
];
const ASPECTS = [
    ['conjunction', 0, 8], ['sextile', 60, 6], ['square', 90, 7], ['trine', 120, 8], ['opposition', 180, 8]
];

const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const norm = x => ((x % 360) + 360) % 360;
const round = (x, n = 4) => Math.round(x * 10 ** n) / 10 ** n;

// Yerel saat (IANA saat dilimi) → UTC Date
function zonedToUtc(y, mo, d, h, mi, tz) {
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    if (!tz) return new Date(guess);
    const offsetAt = t => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
            timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit'
        }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
        return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
    };
    let t = guess - offsetAt(guess);
    t = guess - offsetAt(t); // DST geçişleri için ikinci tur
    return new Date(t);
}

function bodyLon(id, time) {
    if (id === 'sun') return A.SunPosition(time).elon;
    if (id === 'moon') return A.EclipticGeoMoon(time).lon;
    const name = id[0].toUpperCase() + id.slice(1);
    return A.Ecliptic(A.GeoVector(A.Body[name], time, true)).elon;
}

function sign(lon) {
    const i = Math.floor(norm(lon) / 30);
    return { sign: SIGNS[i], sign_id: i + 1, pos: round(norm(lon) - i * 30) };
}

// Ekliptik boylam (β=0) → sağ açıklık ve dek (derece)
function eclToEq(lon, eps) {
    const l = lon * D2R, e = eps * D2R;
    return {
        ra: norm(Math.atan2(Math.sin(l) * Math.cos(e), Math.cos(l)) * R2D),
        dec: Math.asin(Math.sin(e) * Math.sin(l)) * R2D
    };
}

function houses(ramc, eps, lat) {
    const e = eps * D2R, r = ramc * D2R, f = lat * D2R;
    const mc = norm(Math.atan2(Math.sin(r), Math.cos(r) * Math.cos(e)) * R2D);
    const asc = norm(Math.atan2(Math.cos(r), -(Math.sin(r) * Math.cos(e) + Math.tan(f) * Math.sin(e))) * R2D);

    // Placidus: ara ev başlangıçları, yay bölümüne göre ikiye bölme ile bulunur.
    // Saat açısı H = RAMC − RA (doğuda negatif). Hedef: H = −k·DSA/3 veya −(DSA + k·NSA/3).
    const hourAngle = lon => {
        const { ra, dec } = eclToEq(lon, eps);
        let h = norm(ramc - ra); if (h > 180) h -= 360;
        const x = -Math.tan(f) * Math.tan(dec * D2R);
        if (Math.abs(x) > 1) return null; // kutup bölgesi
        return { h, dsa: Math.acos(x) * R2D };
    };
    const solve = (from, to, target) => {
        const span = norm(to - from);
        let lo = 0, hi = span;
        for (let i = 0; i < 60; i++) {
            const mid = (lo + hi) / 2;
            const ha = hourAngle(from + mid);
            if (!ha) return null;
            if (target(ha) > 0) hi = mid; else lo = mid;
        }
        return norm(from + (lo + hi) / 2);
    };
    // MC'den ASC'ye giderken H 0'dan −DSA'ya iner; ASC'den IC'ye −DSA'dan −180'e.
    const c11 = solve(mc, asc, ({ h, dsa }) => -h - dsa / 3);
    const c12 = solve(mc, asc, ({ h, dsa }) => -h - 2 * dsa / 3);
    const neg = h => (h > 0 ? h - 360 : h);
    const c2 = solve(asc, mc + 180, ({ h, dsa }) => -neg(h) - (dsa + (180 - dsa) / 3));
    const c3 = solve(asc, mc + 180, ({ h, dsa }) => -neg(h) - (dsa + 2 * (180 - dsa) / 3));

    let cusps;
    if ([c11, c12, c2, c3].some(c => c === null)) {
        // Kutup bölgesinde Placidus tanımsız: Porphyry'e düş.
        const q1 = norm(asc - mc) / 3, q2 = norm(mc + 180 - asc) / 3;
        cusps = [asc, asc + q2, asc + 2 * q2, mc + 180, mc + 180 + q1, mc + 180 + 2 * q1,
            asc + 180, asc + 180 + q2, asc + 180 + 2 * q2, mc, mc + q1, mc + 2 * q1].map(norm);
    } else {
        cusps = [asc, c2, c3, mc + 180, c11 + 180, c12 + 180, asc + 180, c2 + 180, c3 + 180, mc, c11, c12].map(norm);
    }
    return { asc, mc, cusps };
}

function houseOf(lon, cusps) {
    for (let i = 0; i < 12; i++) {
        const a = cusps[i], b = cusps[(i + 1) % 12];
        if (norm(lon - a) < norm(b - a)) return i + 1;
    }
    return 1;
}

function computeChart(time, lat, lng, withHouses) {
    const T = (time.tt) / 36525;
    const eps = 23.439291 - 0.0130042 * T;
    const ramc = norm(A.SiderealTime(time) * 15 + lng);
    const hs = withHouses ? houses(ramc, eps, lat) : null;

    const later = time.AddDays(1 / 24);
    const planets = BODIES.map(([id, name]) => {
        const lon = norm(bodyLon(id, time));
        const speed = ((norm(bodyLon(id, later) - lon + 180) - 180)) * 24; // derece/gün
        return { id, name, ...sign(lon), abs_pos: round(lon), speed: round(speed), retrograde: speed < 0 };
    });
    // Ortalama Ay düğümü ve ortalama Lilith (Ay apojesi)
    const node = norm(125.0445479 - 1934.1362891 * T + 0.0020754 * T * T);
    const lilith = norm(83.3532465 + 4069.0137287 * T - 0.01032 * T * T + 180);
    planets.push({ id: 'north_node', name: 'North Node', ...sign(node), abs_pos: round(node), retrograde: true, variant: 'mean' });
    planets.push({ id: 'lilith', name: 'Lilith', ...sign(lilith), abs_pos: round(lilith), retrograde: false, variant: 'mean' });

    if (hs) planets.forEach(p => { p.house = houseOf(p.abs_pos, hs.cusps); });

    const aspects = [];
    const main = planets.filter(p => BODIES.some(([id]) => id === p.id) || p.id === 'north_node');
    for (let i = 0; i < main.length; i++) {
        for (let j = i + 1; j < main.length; j++) {
            const d = Math.abs(norm(main[i].abs_pos - main[j].abs_pos + 180) - 180);
            for (const [type, deg, orb] of ASPECTS) {
                if (Math.abs(d - deg) <= orb) {
                    aspects.push({ p1: main[i].name, p2: main[j].name, type, deg, orb: round(Math.abs(d - deg), 2), is_major: true });
                    break;
                }
            }
        }
    }

    const result = { planets, aspects, houses: [], angles: null };
    if (hs) {
        result.houses = hs.cusps.map((c, i) => ({ house: i + 1, ...sign(c), abs_pos: round(c) }));
        const ang = l => ({ ...sign(l), abs_pos: round(l) });
        result.angles = { asc: ang(hs.asc), mc: ang(hs.mc), dc: ang(hs.asc + 180), ic: ang(hs.mc + 180) };
    }
    return result;
}

// b: users/{uid}.birthInfo
function computeNatal(b) {
    const utc = zonedToUtc(b.year, b.month, b.day, b.hour, b.minute, b.timezone);
    return computeChart(A.MakeTime(utc), b.latitude, b.longitude, true);
}

// Günün gezegenleri (ev yok)
function computeSky(date) {
    return computeChart(A.MakeTime(date), 0, 0, false);
}

module.exports = { computeNatal, computeSky, zonedToUtc };
