const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
process.env.SAATLIK_SINIR = '3'; process.env.GUNLUK_SINIR = '5';
const g = require('../lib/guvenlik');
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
test('yetki: başka mağaza ret, eski anahtar yalnız geçişte', () => {
  const ev = { rawQuery: imzala(taban()), headers: {} };
  assert.equal(g.yetkiliMi(ev, { SHOPIFY_APP_SECRET: SIR, SHOPIFY_SHOP: 'm.myshopify.com' }), true);
  assert.equal(g.yetkiliMi(ev, { SHOPIFY_APP_SECRET: SIR, SHOPIFY_SHOP: 'n.myshopify.com' }), false);
  const eski = { rawQuery: '', headers: { 'x-api-secret': 'eski' } };
  assert.equal(g.yetkiliMi(eski, { API_SECRET: 'eski' }), true);
  assert.equal(g.yetkiliMi(eski, {}), false);
  assert.equal(g.yetkiliMi({ rawQuery: '', headers: {} }, {}), false);
});
test('saatlik ve günlük sınır', async () => {
  const m = new Map(); const d = { get: async (k) => m.get(k), set: async (k, v) => m.set(k, v) };
  const e = (ip) => ({ headers: { 'x-forwarded-for': ip } });
  for (let i = 0; i < 3; i++) assert.equal(await g.sinirKontrol(e('1.1.1.1'), d), null);
  assert.equal(await g.sinirKontrol(e('1.1.1.1'), d), 'saat');
  assert.equal(await g.sinirKontrol(e('2.2.2.2'), d), null);
  assert.equal(await g.sinirKontrol(e('2.2.2.2'), d), null);
  assert.equal(await g.sinirKontrol(e('3.3.3.3'), d), 'gun');
});
test('sayaç bozulursa asistan durmaz', async () => {
  const d = { get: async () => { throw new Error('x'); }, set: async () => {} };
  assert.equal(await g.sinirKontrol({ headers: { 'x-forwarded-for': '9.9.9.9' } }, d), null);
});
test('uçtan uca: yetkisiz 401, uzun mesaj 400, imzalı istek 200', async () => {
  process.env.SHOPIFY_APP_SECRET = SIR; process.env.ANTHROPIC_API_KEY = 'x'; delete process.env.API_SECRET;
  const { handler } = require('../netlify/functions/parfum-asistan');
  const ist = (q, mesaj) => handler({ httpMethod: 'POST', rawQuery: q, headers: { 'x-forwarded-for': '7.7.7.7' }, body: JSON.stringify({ mesaj }) });
  assert.equal((await ist('', 'merhaba')).statusCode, 401);
  assert.equal((await ist(imzala(taban()), 'a'.repeat(501))).statusCode, 400);
  global.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'Merhaba' }] }) });
  const r = await ist(imzala(taban()), 'KHAMSİN');
  assert.equal(r.statusCode, 200); assert.equal(JSON.parse(r.body).yanit, 'Merhaba');
});
