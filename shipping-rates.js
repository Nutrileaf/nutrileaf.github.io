import { COMMERCE_CONFIG, commerceApiBase, isSupportedCheckoutCart, selectionEnabled } from "./commerce-config.js";

export const FREE_SHIPPING_THRESHOLD_CENTS = 5000;
export const STANDARD_SHIPPING_CENTS = 699;

export function subtotalShippingEnabled(config = COMMERCE_CONFIG) {
  return selectionEnabled(config) && config.shippingPricing === "subtotal-v1";
}

export function standardShipping(subtotal) {
  if (!Number.isSafeInteger(subtotal) || subtotal <= 0) return null;
  return subtotal >= FREE_SHIPPING_THRESHOLD_CENTS ? 0 : STANDARD_SHIPPING_CENTS;
}

// Display only. The API reads its own prices and validates the selected offer.
export function cartShipping(items, products) {
  let subtotal = 0;
  for (const item of items) {
    const price = products.find(p => p.id === item.product_id)?.priceCents;
    if (!Number.isSafeInteger(price) || price <= 0 ||
        !Number.isSafeInteger(item.quantity) || item.quantity <= 0) return null;
    subtotal += price * item.quantity;
  }
  const amount = standardShipping(subtotal);
  return amount === null ? null : { subtotal, amount, remaining: Math.max(0, FREE_SHIPPING_THRESHOLD_CENTS - subtotal) };
}

function safeRate(rate, now) {
  if (typeof rate?.rate_id !== "string" || !rate.rate_id || typeof rate.carrier !== "string" || !rate.carrier ||
      typeof rate.service !== "string" || !rate.service || !Number.isSafeInteger(rate.amount) || rate.amount < 0 ||
      rate.currency !== "USD" || !Number.isSafeInteger(rate.expires_at) || rate.expires_at <= now) return null;
  return Object.fromEntries(["rate_id", "carrier", "service", "amount", "currency", "expires_at"].map(key => [key, rate[key]]));
}

export async function getShippingRates({ config = COMMERCE_CONFIG, body, now = Date.now(), fetchImpl = fetch }) {
  const apiBase = commerceApiBase(config);
  if (!apiBase) return { action: "disabled", status: 0, payload: null };
  if (!isSupportedCheckoutCart(body?.items, config)) return { action: "unsupported-cart", status: 0, payload: null };
  try {
    const response = await fetchImpl(`${apiBase}/checkout/shipping/rates`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "omit", redirect: "error", cache: "no-store", body: JSON.stringify(body)
    });
    let payload = null;
    try { payload = await response.json(); } catch {}
    if (response.status === 200 && Array.isArray(payload?.rates) && payload.rates.length) {
      const rates = payload.rates.map(rate => safeRate(rate, now));
      if (subtotalShippingEnabled(config)) {
        const rate = rates[0], subtotal = payload.rates[0]?.subtotal;
        if (rates.length !== 1 || !rate?.rate_id.startsWith("nl-flat-v1-") ||
            rate.carrier !== "NutriLeaf" || rate.service !== "Standard shipping" ||
            rate.amount !== standardShipping(subtotal)) return { action: "retry", status: 200, payload: null };
        rate.subtotal = subtotal;
      } else if (rates.some(r => r?.rate_id.startsWith("nl-flat-v1-"))) {
        return { action: "retry", status: 200, payload: null };
      }
      if (rates.every(Boolean) && new Set(rates.map(rate => rate.rate_id)).size === rates.length) return { action: "rates", status: 200, payload: { rates } };
    }
    if (response.status === 409 && payload?.error?.code === "PACKING_POLICY_REQUIRED") {
      return { action: "packing-required", status: 409, payload: null };
    }
    if (response.status === 409 && ["SHIPPING_REVIEW_REQUIRED", "SHIPPING_ADDRESS_REVIEW_REQUIRED"].includes(payload?.error?.code)) return { action: "review-required", status: 409, payload: null };
    return { action: response.status === 400 ? "invalid" : "retry", status: response.status, payload: null };
  } catch { return { action: "retry", status: 0, payload: null }; }
}
