import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {buildPrivateStorefront} from '../scripts/private-test-storefront.mjs';
import {COMMERCE_CONFIG, commerceApiBase} from '../commerce-config.js';

const origin = 'https://nutrileaf-checkout.test';
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const assets = buildPrivateStorefront();

test('the optional TEST bundle is deterministic and leaves catalog checkout disabled', () => {
  assert.deepEqual(assets, buildPrivateStorefront());
  assert.equal(COMMERCE_CONFIG.enabled, false);
  assert.equal(COMMERCE_CONFIG.apiBase, null);
  assert.equal(commerceApiBase(), null);
  assert.equal(Object.keys(assets).length, 15);
  assert.match(source('index.html'), /newsletterEmbed/);
  assert.doesNotMatch(source('index.html'), /private-test-storefront|nutrileaf-checkout\.test/);
  for (const [path, asset] of Object.entries(assets)) {
    assert.match(path, /^\/[a-z0-9-]+\.(?:js|css|html)$/);
    assert.doesNotMatch(asset.body, /workers\.dev|github\.io|kit\.com|ga4-bootstrap|googletagmanager|\/admin\//);
    assert.match(asset.type, /^text\/(?:javascript|css|html); charset=utf-8$/);
  }
  assert.match(assets['/index.html'].body, /name="robots" content="noindex,nofollow"/);
  assert.match(assets['/styles.css'].body, /\.cart-drawer,\.checkout-dialog\{top:0;right:0;bottom:0;left:0\}/);
});

test('only the isolated build sends same-origin sessions on its five customer transports', () => {
  for (const file of ['script', 'shipping-rates', 'checkout-submit', 'payment-initiation', 'order-status']) {
    const body = assets['/' + file + '.js'].body;
    assert.match(body, /credentials: "same-origin"/);
    assert.match(body, /redirect:\s*"error"/);
    assert.doesNotMatch(body, /credentials:\s*"include"/);
    assert.match(source(file + '.js'), /credentials:\s*"omit"/);
  }
});

test('private config rejects other origins and requires both server-selected product IDs', async t => {
  const original = assets['/commerce-config.js'].body;
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const config = original.replace('__TEST_ID_1__', ids[0]).replace('__TEST_ID_2__', ids[1]);
  const load = (code, key) => import('data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + key);
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'location');
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'location', prior);
    else delete globalThis.location;
  });
  for (const bad of ['https://nutrileaf.github.io', origin + '.example', 'http://nutrileaf-checkout.test', 'null']) {
    globalThis.location = {origin: bad};
    await assert.rejects(load(config, encodeURIComponent(bad)), /Wrong private TEST origin/);
  }
  globalThis.location = {origin};
  await assert.rejects(load(original, 'unresolved'), /Missing TEST product scope/);
  const mod = await load(config, 'pinned');
  assert.equal(mod.commerceApiBase(), origin);
  assert.equal(mod.COMMERCE_CONFIG.shippingPricing, 'subtotal-v1');
  assert.equal(mod.COMMERCE_CONFIG.environment, 'test');
  assert.ok(mod.isSupportedCheckoutCart(ids.map(product_id => ({product_id, quantity: 8}))));
  for (const [product_id, quantity] of [[ids[0], 9], [crypto.randomUUID(), 1]]) {
    assert.equal(mod.isSupportedCheckoutCart([{product_id, quantity}]), false);
  }
  assert.equal(mod.commerceApiBase({...mod.COMMERCE_CONFIG, environment: 'production'}), null);
  assert.equal(mod.commerceApiBase({...mod.COMMERCE_CONFIG, apiBase: 'https://example.test'}), null);
  assert.throws(() => { mod.COMMERCE_CONFIG.scope.products[0].maxQuantity = 9; }, TypeError);
});

test('the TEST privacy notice is available offline and the delivery form asks for sample details',()=>{
  const home=assets['/index.html'].body;
  assert.equal(home.includes('href="privacy.html"'),false);
  assert.ok(home.includes('id="test-privacy"'));
  assert.ok(home.includes('href="#test-privacy"'));
  assert.match(home,/id="checkoutForm"[^>]*>[\s\S]*?Use sample details only\.[\s\S]*?<input/);
  for (const page of [home,assets['/confirmation.html'].body]) {
    assert.doesNotMatch(page,/<input\b[^>]*\sautocomplete="(?!off")/);
  }
  assert.ok(source('index.html').includes('href="privacy.html"'));
});
