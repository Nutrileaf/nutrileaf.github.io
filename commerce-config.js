// Source-owned release inputs. Public commerce remains unavailable until a
// separately reviewed ingress and a specific product scope are accepted.
export const COMMERCE_CONFIG = Object.freeze({
  enabled: false,
  environment: "production",
  apiBase: null,
  scope: Object.freeze({ productId: null, quantity: 1 })
});

const TEST_ORIGIN = "https://nutrileaf-api.adam-d-may-20.workers.dev";
const CATALOG_ORIGIN = "https://nutrileaf-catalog-prod.adam-d-may-20.workers.dev";
export const ORDER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Customer-selected carts are confined to a source-configured TEST build.
// No catalog entry or browser input can grant eligibility or set a quantity cap.
export function selectionEnabled(config = COMMERCE_CONFIG) {
  if (config?.enabled !== true || config.environment !== "test" || config.apiBase !== TEST_ORIGIN) return false;
  const products = config.scope?.products;
  if (!Array.isArray(products) || !products.length || products.length > 50 ||
      "productId" in config.scope || "quantity" in config.scope) return false;
  const ids = new Set();
  for (const item of products) {
    const id = item?.productId;
    if (typeof id !== "string" || !id || id.trim() !== id || ids.has(id) ||
        !Number.isInteger(item.maxQuantity) || item.maxQuantity < 1 || item.maxQuantity > 99) return false;
    ids.add(id);
  }
  return true;
}

export function selectionLimit(productId, config = COMMERCE_CONFIG) {
  if (!selectionEnabled(config)) return 0;
  return config.scope.products.find(item => item.productId === productId)?.maxQuantity ?? 0;
}

export function commerceApiBase(config = COMMERCE_CONFIG) {
  if (config?.enabled !== true || !["test", "production"].includes(config.environment)) return null;
  if (config.scope && Object.hasOwn(config.scope, "products")) return selectionEnabled(config) ? TEST_ORIGIN : null;
  if (typeof config.scope?.productId !== "string" || !config.scope.productId.trim() || config.scope.quantity !== 1) return null;
  try {
    const url = new URL(config.apiBase);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        url.pathname !== "/" || url.search || url.hash || url.origin === CATALOG_ORIGIN ||
        (config.environment === "production" && url.origin === TEST_ORIGIN)) return null;
    return url.origin;
  } catch { return null; }
}

export function isSupportedCheckoutCart(items, config = COMMERCE_CONFIG) {
  if (!commerceApiBase(config) || !Array.isArray(items) || !items.length) return false;
  if (!selectionEnabled(config)) {
    return items.length === 1 && items[0]?.product_id === config.scope.productId && items[0]?.quantity === 1;
  }
  if (items.length > config.scope.products.length) return false;
  const seen = new Set();
  for (const item of items) {
    if (!Number.isInteger(item?.quantity) || item.quantity < 1 || seen.has(item.product_id) ||
        item.quantity > selectionLimit(item.product_id, config)) return false;
    seen.add(item.product_id);
  }
  return true;
}

export function selectionCartKey(config = COMMERCE_CONFIG) {
  return selectionEnabled(config) ? checkoutStorageKey("cart", config) : "nutrileaf-cart-v2";
}

export function checkoutStorageKey(name, config = COMMERCE_CONFIG) {
  const apiBase = commerceApiBase(config);
  // A change of cart, allowed list or quantity must not orphan a saved payment.
  if (selectionEnabled(config)) return `nutrileaf:test:selection:${encodeURIComponent(apiBase)}:${name}`;
  return apiBase ? `nutrileaf:${config.environment}:${encodeURIComponent(apiBase)}:${encodeURIComponent(config.scope.productId)}:${name}` : null;
}
