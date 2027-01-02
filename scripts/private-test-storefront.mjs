// Offline template only. No public entry point imports this module.
// node scripts/private-test-storefront.mjs > /outside/checkout/assets.json
// The private consumer verifies the exact bytes before inserting its product IDs.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const files = [
  'analytics.js', 'checkout-state.js', 'checkout-submit.js', 'commerce-config.js',
  'confirmation.html', 'confirmation.js', 'index.html', 'order-status.js',
  'p23-storefront-compat.js', 'p27-catalog-launch.js', 'payment-initiation.js',
  'post-publication-polish.css', 'script.js', 'shipping-rates.js', 'styles.css'
];
const types = {html:'html', js:'javascript', css:'css'};

function once(text, marker, replacement) {
  if (text.split(marker).length !== 2) throw Error('Unexpected storefront input at ' + marker);
  return text.replace(marker, () => replacement);
}

function between(text, first, next, replacement) {
  const start = text.indexOf(first);
  const end = text.indexOf(next);
  if (start < 0 || end <= start || start !== text.lastIndexOf(first) || end !== text.lastIndexOf(next)) {
    throw Error('Unexpected storefront section at ' + first);
  }
  return text.slice(0, start) + replacement + text.slice(end);
}

const configuration = [
  'const TEST_ORIGIN = "https://nutrileaf-checkout.test";',
  'if (globalThis.location?.origin !== TEST_ORIGIN) throw Error("Wrong private TEST origin");',
  'const ids = ["__TEST_ID_1__", "__TEST_ID_2__"];',
  'if (new Set(ids).size !== 2 || !ids.every(id => ORDER_ID_PATTERN.test(id))) throw Error("Missing TEST product scope");',
  'export const COMMERCE_CONFIG = Object.freeze({',
  '  enabled: true, environment: "test", apiBase: TEST_ORIGIN, shippingPricing: "subtotal-v1",',
  '  scope: Object.freeze({products: Object.freeze(ids.map(productId => Object.freeze({productId, maxQuantity: 8})))})',
  '});',
  ''
].join('\n');

export function buildPrivateStorefront() {
  const result = {};
  for (const name of files) {
    const ext = name.split('.').at(-1);
    let body = readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    if (name === 'commerce-config.js') {
      body = between(body, 'export const COMMERCE_CONFIG', 'export const ORDER_ID_PATTERN', '');
      body = once(body, 'export function selectionEnabled', configuration + 'export function selectionEnabled');
      body = between(body, 'export function commerceApiBase', 'export function isSupportedCheckoutCart', [
        'export function commerceApiBase(config = COMMERCE_CONFIG) {',
        '  return config === COMMERCE_CONFIG && selectionEnabled(config) ? TEST_ORIGIN : null;',
        '}', '', ''
      ].join('\n'));
    }
    if (name === 'p27-catalog-launch.js') body = 'export const CATALOG_API_BASE = null;\n';
    if (['script.js','shipping-rates.js','checkout-submit.js','payment-initiation.js','order-status.js'].includes(name)) {
      body = once(body, name === 'script.js' ? 'credentials:"omit"' : 'credentials: "omit"', 'credentials: "same-origin"');
    }
    if (ext === 'html') body = once(body, '<script type="module" src="ga4-bootstrap.js"></script>', '');
    if (name === 'index.html') {
      body = between(body, '<section class="newsletter"', '<section class="contact"', [
        '<section class="contact" id="test-privacy">',
        '  <h2>TEST privacy notice</h2>',
        '  <p>Use only the sample contact, address and payment details supplied for this test. ',
        '  This browser saves cart and checkout progress. The test store and its service providers ',
        '  may receive the details you submit.</p>',
        '</section>', ''
      ].join('\n'));
      body = once(body, 'href="privacy.html"', 'href="#test-privacy"');
      body = once(body, '<script type="module" src="post-publication-polish.js"></script>', '');
      body = once(body, '<link rel="canonical" href="https://nutrileaf.github.io/">', '<meta name="robots" content="noindex,nofollow">');
      body = once(body, '<img src="Nutrileaf Logo.png" alt="Nutrileaf Botanical Self-Care" class="brand-logo">', '<strong>NutriLeaf · TEST</strong>');
      body = once(body, '<form id="checkoutForm" novalidate>',
        '<form id="checkoutForm" method="post" autocomplete="off" novalidate>\n      <strong>Use sample details only.</strong>');
    }
    if (name === 'confirmation.html') {
      body = once(body, "Order status is available only after the store's checkout service is ready.",
        'TEST order · Use the sample email you entered at checkout.');
    }
    if (ext === 'html') body = body.replace(/(<input\b[^>]*\sautocomplete=)"[^"]*"/g, '$1"off"');
    if (name === 'styles.css') {
      body = body.replace(/url\("nutrileaf-(?:story-herbal|herbal-hero)\.png"\)/g, 'none');
      // Full-screen fallback for engines without the inset shorthand.
      body += '\n.cart-drawer,.checkout-dialog{top:0;right:0;bottom:0;left:0}\n';
    }
    result['/' + name] = {type:'text/' + types[ext] + '; charset=utf-8', body};
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(buildPrivateStorefront()));
}
