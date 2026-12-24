// Asistana gelen isteğin gerçekten mağazadan geldiğini doğrular ve
// kötüye kullanıma karşı istek sayısını sınırlar.
import crypto from 'node:crypto';
import { getStore } from '@netlify/blobs';

const IMZA_OMRU_SN = 300;
export const SAATLIK_SINIR = Number(process.env.SAATLIK_SINIR) || 60;
export const GUNLUK_SINIR = Number(process.env.GUNLUK_SINIR) || 1500;

function esit(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Shopify App Proxy imzası: signature dışındaki parametreler "ad=değer"
// yapılır, tekrar eden değerler virgülle birleşir, sıralanıp bitişik yazılır.
export function shopifyImzasiGecerliMi(rawQuery, secret, simdiSn = Date.now() / 1000) {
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

export function yetkiliMi(event, env = process.env) {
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

// Depolama erişilemezse asistan durmasın diye kullanılan yedek sayaç.
const bellek = new Map();
function bellektenArtir(anahtar, sinir) {
  const n = bellek.get(anahtar) || 0;
  if (n >= sinir) return false;
  bellek.set(anahtar, n + 1);
  return true;
}

// Sayacı yalnızca okuduğumuz değer hâlâ geçerliyse yazar; aynı anda gelen
// istekler birbirinin artışını silemez. Sınır dolduysa false döner.
async function artir(depo, anahtar, sinir) {
  for (let deneme = 0; deneme < 8; deneme++) {
    const kayit = await depo.getWithMetadata(anahtar);
    const n = Number(kayit?.data) || 0;
    if (n >= sinir) return false;
    const kosul = kayit ? { onlyIfMatch: kayit.etag } : { onlyIfNew: true };
    const { modified } = await depo.set(anahtar, String(n + 1), kosul);
    if (modified) return true;
    await new Promise((r) => setTimeout(r, 20 + Math.random() * 80));
  }
  return false;
}

// Sınır dolduysa 'saat' ya da 'gun', değilse null döner.
export async function sinirKontrol(event, depo, simdi = new Date()) {
  const gun = simdi.toISOString().slice(0, 10);
  const saat = simdi.toISOString().slice(11, 13);
  const kGun = `gun/${gun}`;
  const kSaat = `saat/${gun}-${saat}/${ziyaretci(event)}`;
  try {
    const d = depo || getStore({ name: 'asistan-sinir', consistency: 'strong' });
    if (!(await artir(d, kSaat, SAATLIK_SINIR))) return 'saat';
    if (!(await artir(d, kGun, GUNLUK_SINIR))) return 'gun';
  } catch (e) {
    console.error('Kalıcı sayaç kullanılamadı, bellek kullanılıyor:', e.message);
    if (!bellektenArtir(kSaat, SAATLIK_SINIR)) return 'saat';
    if (!bellektenArtir(kGun, GUNLUK_SINIR)) return 'gun';
  }
  return null;
}
