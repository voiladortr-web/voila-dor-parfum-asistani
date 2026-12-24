// Asistana gelen isteğin gerçekten mağazadan geldiğini doğrular ve
// kötüye kullanıma karşı istek sayısını sınırlar.
const crypto = require('crypto');

const IMZA_OMRU_SN = 300;
const SAATLIK_SINIR = Number(process.env.SAATLIK_SINIR) || 60;
const GUNLUK_SINIR = Number(process.env.GUNLUK_SINIR) || 1500;

function esit(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Shopify App Proxy imzası: signature dışındaki parametreler "ad=değer"
// yapılır, tekrar eden değerler virgülle birleşir, sıralanıp bitişik yazılır.
function shopifyImzasiGecerliMi(rawQuery, secret, simdiSn = Date.now() / 1000) {
  if (!secret || !rawQuery) return false;
  const p = new URLSearchParams(rawQuery);
  const imza = p.get('signature');
  const zaman = Number(p.get('timestamp'));
  if (!imza || !zaman || Math.abs(simdiSn - zaman) > IMZA_OMRU_SN) return false;
  const metin = [...new Set(p.keys())]
    .filter((k) => k !== 'signature')
    .map((k) => `${k}=${p.getAll(k).join(',')}`)
    .sort()
    .join('');
  return esit(crypto.createHmac('sha256', secret).update(metin).digest('hex'), imza);
}

function yetkiliMi(event, env = process.env) {
  if (shopifyImzasiGecerliMi(event.rawQuery, env.SHOPIFY_APP_SECRET)) {
    return !env.SHOPIFY_SHOP || new URLSearchParams(event.rawQuery).get('shop') === env.SHOPIFY_SHOP;
  }
  // Geçiş süresi: API_SECRET ortam değişkeni silinince eski yol kapanır.
  return Boolean(env.API_SECRET) && esit(event.headers['x-api-secret'], env.API_SECRET);
}

// IP adresi açık hâliyle saklanmaz, yalnızca özeti tutulur.
function ziyaretci(event) {
  const ip = (event.headers['x-forwarded-for'] || 'bilinmiyor').split(',')[0].trim();
  return crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
}

const bellek = new Map();
const bellekDepo = {
  get: async (k) => bellek.get(k),
  set: async (k, v) => { bellek.set(k, v); },
};

function depoAc(event) {
  try {
    const { connectLambda, getStore } = require('@netlify/blobs');
    connectLambda(event);
    return getStore({ name: 'asistan-sinir', consistency: 'strong' });
  } catch (e) {
    console.error('Kalıcı sayaç açılamadı, bellek kullanılıyor:', e.message);
    return bellekDepo;
  }
}

async function sinirKontrol(event, depo = depoAc(event), simdi = new Date()) {
  const gun = simdi.toISOString().slice(0, 10);
  const saat = simdi.toISOString().slice(11, 13);
  const kGun = `gun/${gun}`;
  const kSaat = `saat/${gun}-${saat}/${ziyaretci(event)}`;
  let d = depo;
  let sayilar;
  try {
    sayilar = await Promise.all([d.get(kGun), d.get(kSaat)]);
  } catch (e) {
    console.error('Sayaç okunamadı, bellek kullanılıyor:', e.message);
    d = bellekDepo;
    sayilar = await Promise.all([d.get(kGun), d.get(kSaat)]);
  }
  const [g, s] = sayilar.map((x) => Number(x) || 0);
  if (s >= SAATLIK_SINIR) return 'saat';
  if (g >= GUNLUK_SINIR) return 'gun';
  try {
    await Promise.all([d.set(kGun, String(g + 1)), d.set(kSaat, String(s + 1))]);
  } catch (e) {
    console.error('Sayaç yazılamadı:', e.message);
  }
  return null;
}

module.exports = { shopifyImzasiGecerliMi, yetkiliMi, sinirKontrol, SAATLIK_SINIR, GUNLUK_SINIR };
