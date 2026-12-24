import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { getStore } from '@netlify/blobs';
import { BlobsServer } from '@netlify/blobs/server';
process.env.SAATLIK_SINIR = '3'; process.env.GUNLUK_SINIR = '5';
const g = await import('../lib/guvenlik.js');
const sunucu = new BlobsServer({ directory: mkdtempSync(tmpdir() + '/blob-'), token: 't' });
const { port } = await sunucu.start();
const adres = `http://localhost:${port}`;
const depo = (name) => getStore({ name, siteID: 's', token: 't', edgeURL: adres, uncachedEdgeURL: adres, consistency: 'strong' });
test.after(() => sunucu.stop());
const SIR = 'test-sirri';
const imzala = (o, sir = SIR) => {
  const p = new URLSearchParams(o);
  const m = [...p].map(([k, v]) => `${k}=${v}`).sort().join('');
  p.set('signature', crypto.createHmac('sha256', sir).update(m).digest('hex'));
  return p.toString();
};
const simdi = () => String(Math.floor(Date.now() / 1000));
const taban = () => ({ shop: 'm.myshopify.com', path_prefix: '/apps/asistan', timestamp: simdi(), logged_in_customer_id: '' });

test('Shopify belgesindeki örnek imza', () => {
  const q = 'extra=1&extra=2&shop=shop-name.myshopify.com&logged_in_customer_id=1&path_prefix=%2Fapps%2Fawesome_reviews&timestamp=1317327555&signature=4c68c8624d737112c91818c11017d24d334b524cb5c2b8ba08daa056f7395ddb';
  assert.equal(g.shopifyImzasiGecerliMi(q, 'hush', 1317327555), true);
});
test('geçerli imza kabul, bozuk/eski/yanlış sır ret', () => {
  assert.equal(g.shopifyImzasiGecerliMi(imzala(taban()), SIR), true);
  assert.equal(g.shopifyImzasiGecerliMi(imzala(taban()) + '&x=1', SIR), false);
  assert.equal(g.shopifyImzasiGecerliMi(imzala(taban(), 'baska'), SIR), false);
  assert.equal(g.shopifyImzasiGecerliMi(imzala({ ...taban(), timestamp: '1000' }), SIR), false);
  assert.equal(g.shopifyImzasiGecerliMi('', SIR), false);
  assert.equal(g.shopifyImzasiGecerliMi(imzala(taban(), ''), ''), false);
});
test('yetki: başka mağaza ret, eski anahtar artık geçersiz', () => {
  const ev = { rawQuery: imzala(taban()), headers: {} };
  assert.equal(g.yetkiliMi(ev, { SHOPIFY_APP_SECRET: SIR, SHOPIFY_SHOP: 'm.myshopify.com' }), true);
  assert.equal(g.yetkiliMi(ev, { SHOPIFY_APP_SECRET: SIR, SHOPIFY_SHOP: 'n.myshopify.com' }), false);
  const eski = { rawQuery: '', headers: { 'x-api-secret': 'eski' } };
  assert.equal(g.yetkiliMi(eski, { API_SECRET: 'eski', SHOPIFY_APP_SECRET: SIR }), false);
  assert.equal(g.yetkiliMi(eski, {}), false);
  assert.equal(g.yetkiliMi({ rawQuery: '', headers: {} }, {}), false);
});
const e = (ip) => ({ headers: { 'x-forwarded-for': ip } });
test('saatlik ve günlük sınır (gerçek depolama kütüphanesi)', async () => {
  const d = depo('a');
  for (let i = 0; i < 3; i++) assert.equal(await g.sinirKontrol(e('1.1.1.1'), d), null);
  assert.equal(await g.sinirKontrol(e('1.1.1.1'), d), 'saat');
  assert.equal(await g.sinirKontrol(e('2.2.2.2'), d), null);
  assert.equal(await g.sinirKontrol(e('2.2.2.2'), d), null);
  assert.equal(await g.sinirKontrol(e('3.3.3.3'), d), 'gun');
});
test('aynı anda gelen istekler sınırı aşamaz', async () => {
  // Yerel deneme sunucusu koşullu yazmayı atomik yapmıyor; canlıdaki gibi atomik depo.
  const m = new Map(); let sira = 0;
  const bekle = () => new Promise((r) => setTimeout(r, Math.random() * 10));
  const d = {
    getWithMetadata: async (k) => { await bekle(); const v = m.get(k); return v ? { ...v } : null; },
    set: async (k, data, o) => {
      await bekle();
      if ((m.get(k)?.etag) !== o.onlyIfMatch) return { modified: false };
      m.set(k, { data, etag: String(++sira) });
      return { modified: true };
    },
  };
  const r = await Promise.all(Array.from({ length: 12 }, () => g.sinirKontrol(e('4.4.4.4'), d)));
  assert.equal(r.filter((x) => x === null).length, 3);
});
test('sayaç bozulursa asistan durmaz ama yedek sınır çalışır', async () => {
  const d = { getWithMetadata: async () => { throw new Error('x'); } };
  for (let i = 0; i < 3; i++) assert.equal(await g.sinirKontrol(e('9.9.9.9'), d), null);
  assert.equal(await g.sinirKontrol(e('9.9.9.9'), d), 'saat');
});
test('uçtan uca: yetkisiz 401, uzun mesaj 400, imzalı istek 200', async () => {
  process.env.SHOPIFY_APP_SECRET = SIR; process.env.ANTHROPIC_API_KEY = 'x'; delete process.env.API_SECRET;
  const { default: fn } = await import('../netlify/functions/parfum-asistan.js');
  const ist = (q, mesaj) => fn(new Request('https://x.test/f/?' + q, { method: 'POST', headers: { 'x-forwarded-for': '7.7.7.7' }, body: JSON.stringify({ mesaj }) }));
  assert.equal((await ist('', 'merhaba')).status, 401);
  assert.equal((await ist(imzala(taban()), 'a'.repeat(501))).status, 400);
  const asil = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'Merhaba' }] }) });
  const r = await ist(imzala(taban()), 'KHAMSİN');
  global.fetch = asil;
  assert.equal(r.status, 200); assert.equal((await r.json()).yanit, 'Merhaba');
});
