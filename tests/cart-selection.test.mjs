import assert from 'node:assert/strict';
import test from 'node:test';
import { commerceApiBase, isSupportedCheckoutCart, checkoutStorageKey } from '../commerce-config.js';
import { createShippingRateRequest, createCheckoutRequest, prepareCheckoutAttempt, saveCheckoutAttempt, readCheckoutAttempt } from '../checkout-state.js';
import { getShippingRates, submitCheckout } from '../checkout-submit.js';
import { LEGACY_TEST_API_BASE } from '../p27-catalog-launch.js';

const scope = { products: [{ productId: 'soap', maxQuantity: 3 }, { productId: 'balm', maxQuantity: 2 }] };
const config = { enabled: true, environment: 'test', apiBase: LEGACY_TEST_API_BASE, scope };
const cart = [{ product_id: 'soap', quantity: 2 }, { product_id: 'balm', quantity: 1 }];
const customer = {email: 'test@example.invalid'};
const body = createShippingRateRequest({cart, customer});

test('customers can choose any listed TEST item and combine quantities within limits', () => {
  for (const items of [cart, [...cart].reverse(), [cart[0]], [cart[1]]]) assert.equal(isSupportedCheckoutCart(items, config), true);
  for (const items of [[], [cart[0], cart[0]], [{product_id: 'other', quantity: 1}], ...[0, -1, '1', 1.5, 4, NaN].map(quantity => [{product_id:'soap',quantity}])]) {
    assert.equal(isSupportedCheckoutCart(items, config), false);
  }
});

test('the selection list never opens production and has no dynamic origin or single-item fallback', () => {
  assert.equal(commerceApiBase(), null);
  for (const changes of [{enabled:false}, {environment:'production',apiBase:'https://store.example.invalid'}, {apiBase:'https://other.example.invalid'},
    {scope:{...scope,productId:'soap',quantity:1}}, {scope:{products:[]}}, {scope:{products:[null]}},
    {scope:{products:[scope.products[0],scope.products[0]]}}, {scope:{products:[{productId:'soap',maxQuantity:100}]}}]) {
    assert.equal(commerceApiBase({...config,...changes}), null);
  }
});

test('mixed items survive quote, checkout and saved retry without adding browser prices', async () => {
  const calls = [];
  const fetchImpl = async (path, options) => {
    calls.push({path, headers:options.headers, body:JSON.parse(options.body)});
    return new Response('{}',{status:503});
  };
  const request = createCheckoutRequest({cart,customer,shippingRateId:'chosen'});
  const attempt = prepareCheckoutAttempt({request,cartRevision:'rev'});
  const data = new Map();
  const storage = {get length(){return data.size},key:i=>[...data.keys()][i]??null, getItem:k=>data.get(k)??null, setItem:(k,v)=>data.set(k,v)};
  assert.ok(saveCheckoutAttempt({storage,attempt,config}));
  const restored = readCheckoutAttempt({storage,config});
  assert.deepEqual(restored,attempt);
  assert.equal(checkoutStorageKey('checkout-hold',config), checkoutStorageKey('checkout-hold',{...config,scope:{products:[...scope.products].reverse()}}));
  await getShippingRates({config,body,fetchImpl});
  await submitCheckout({config,body:restored.request,idempotencyKey:restored.key,fetchImpl});
  assert.deepEqual(calls.map(c=>c.body.items),[cart,cart]);
  assert.equal(calls[1].body.shipping_rate_id,'chosen');
  assert.equal(calls[1].headers['Idempotency-Key'],attempt.key);
  for (const items of [[...cart,{product_id:'unlisted',quantity:1}],[{product_id:'soap',quantity:4}]]) {
    await getShippingRates({config,body:{...body,items},fetchImpl});
    await submitCheckout({config,body:{...request,items},idempotencyKey:attempt.key,fetchImpl});
  }
  assert.equal(calls.length,2);
});

test('a packing refusal is a cart correction, with no rate or invented postage', async () => {
  const fetchImpl = async () => Response.json({error:{code:'PACKING_POLICY_REQUIRED'},review:{resume_secret:'do not display'}},{status:409});
  const result = await getShippingRates({config,body,fetchImpl});
  assert.deepEqual(result,{action:'packing-required',status:409,payload:null});
});

test('the catalog guard stays installed unless the compiled selection scope is valid for TEST', async () => {
  const {installCatalogLaunch} = await import('../p27-catalog-launch.js');
  for (const [release, blocked] of [[undefined,true],[config,false],[{...config,environment:'production'},true]]) {
    const native = async () => {throw Error('unexpected network')};
    const win = {fetch:native};
    const events = [];
    installCatalogLaunch(win,{addEventListener:name=>events.push(name),querySelectorAll:()=>[]},release);
    assert.equal(events.includes('click'),blocked);
    assert.equal(win.fetch === native,!blocked);
  }
});

test('selection requires the saved checkout identity before requesting or retrying payment', async () => {
  const {createPaymentController,submitPaymentInitiation} = await import('../payment-initiation.js');
  const orderId=crypto.randomUUID(), operationId=crypto.randomUUID(), checkoutKey='checkout-'+crypto.randomUUID();
  let calls=0;
  const fetchImpl=async()=>{calls++;return Response.json({})};
  const data=new Map();
  const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:key=>data.get(key)??null,setItem:(k,v)=>data.set(k,v)};
  const controller=createPaymentController({config,orderId,storage,fetchImpl});
  assert.equal((await submitPaymentInitiation({config,orderId,operationId,provider:'STRIPE',fetchImpl})).action,'ownership-required');
  for(const hold of [null, {key:'short',orderId}, {key:checkoutKey,orderId:crypto.randomUUID()}]) {
    if (hold) storage.setItem(checkoutStorageKey('checkout-hold',config),JSON.stringify(hold));
    assert.equal((await controller.initiate('STRIPE')).action,'ownership-required');
  }
  assert.equal(calls,0);
  assert.equal(storage.getItem(checkoutStorageKey('payment-operation:'+orderId,config)),null);
});

test('a previous single-item TEST hold blocks the new cart without adoption', async () => {
  const {readCheckoutHold} = await import('../checkout-state.js');
  const previous={...config,scope:{productId:'soap',quantity:1}};
  const oldKey=checkoutStorageKey('checkout-hold',previous);
  const storage={length:1,key:()=>oldKey,getItem:k=>k===oldKey?'{}':null};
  assert.throws(()=>readCheckoutHold({storage,config}),/reconciliation/);
});

test('a changed cap allows matching paid cleanup but cannot replace a known order or permit a fresh transport', async () => {
  const {clearCompletedCheckout,readCheckoutHold} = await import('../checkout-state.js');
  const {selectionCartKey}=await import('../commerce-config.js');
  const data=new Map();
  const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const strict={...config,scope:{products:[{productId:'soap',maxQuantity:1}]}};
  const order={id:crypto.randomUUID(),order_number:'EXAMPLE',currency:'USD',subtotal:2100,shipping:535,tax:100,total:2735,status:'PENDING'};
  const request=createCheckoutRequest({cart,customer,shippingRateId:'ground'});
  const attempt={...prepareCheckoutAttempt({request,cartRevision:'original'}),order};
  saveCheckoutAttempt({storage,attempt,config});
  assert.throws(()=>saveCheckoutAttempt({storage,config,attempt:{...attempt,order:{...order,id:crypto.randomUUID()}}}));
  assert.equal(readCheckoutHold({storage,config}).orderId,order.id);
  storage.setItem(selectionCartKey(config),JSON.stringify(cart));
  storage.setItem('nutrileaf-cart-v2','production-untouched');
  storage.setItem(checkoutStorageKey('cart-revision',config),'original');
  assert.throws(()=>readCheckoutAttempt({storage,config:strict}));
  const statusResult={action:'status',status:200,payload:{order:{number:order.order_number,status:'PAID'}}};
  assert.equal(clearCompletedCheckout({storage,config:strict,orderId:order.id,statusResult}),true);
  assert.equal(storage.getItem(selectionCartKey(config)),'[]');
  assert.equal(storage.getItem('nutrileaf-cart-v2'),'production-untouched');
  assert.equal(readCheckoutHold({storage,config:strict}),null);
});
