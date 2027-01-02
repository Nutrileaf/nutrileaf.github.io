import test from 'node:test';
import assert from 'node:assert/strict';
import { getShippingRates, submitCheckout } from '../checkout-submit.js';
import { cartShipping, subtotalShippingEnabled } from '../shipping-rates.js';
import { COMMERCE_CONFIG } from '../commerce-config.js';
import { LEGACY_TEST_API_BASE } from '../p27-catalog-launch.js';

const config = { enabled:true, environment:'test', apiBase:LEGACY_TEST_API_BASE, shippingPricing:'subtotal-v1',
  scope:{ products:[{productId:'a',maxQuantity:3},{productId:'b',maxQuantity:3}] } };
const items = [{ product_id:'a',quantity:2 },{ product_id:'b',quantity:1 }];
const rate = { rate_id:'nl-flat-v1-'+crypto.randomUUID(), service:'Standard shipping', carrier:'NutriLeaf',
  subtotal:3500, amount:1299, currency:'USD', expires_at:2000 };
const request = (rates, changes={}) => getShippingRates({config,body:{items},now:1000,
  fetchImpl: async () => Response.json({rates}), ...changes});

test('the shipping preview uses integer unit prices and counts each unit toward the thresholds', () => {
  for (const [subtotal,amount,remaining] of [[3499,699,4001],[3500,1299,4000],[7499,1299,1],[7500,0,0],[7501,0,0]]) {
    const products=[{id:'a',priceCents:500},{id:'b',priceCents:subtotal-1000}];
    assert.deepEqual(cartShipping(items, products), { subtotal, amount, remaining });
    const response = cartShipping([{product_id:'a',quantity:1}],products);
    assert.equal(response.amount,699);
  }
  assert.equal(cartShipping([],[]),null);
  assert.equal(cartShipping(items,[{id:'a',priceCents:500}]),null);
  assert.equal(cartShipping(items,[{id:'a',priceCents:500},{id:'b',priceCents:0.5}]),null);
  assert.equal(subtotalShippingEnabled(COMMERCE_CONFIG),false);
  assert.equal(subtotalShippingEnabled({...config,environment:'production'}),false);
  assert.equal(subtotalShippingEnabled(config),true);
});

test('accept exactly one current server offer that agrees with the published shipping prices',async()=>{
  for(const [subtotal,amount] of [[3499,699],[3500,1299],[7499,1299],[7500,0]]){
    const response=await request([{...rate,amount,subtotal,hidden:'PRIVATE'}]);
    assert.equal(response.action,'rates');
    assert.equal(response.payload.rates[0].amount,amount);
    assert.equal(response.payload.rates[0].subtotal,subtotal);
    assert.doesNotMatch(JSON.stringify(response),/PRIVATE/);
  }
  for (const rates of [[rate,{...rate,rate_id:'second'}],[{...rate,amount:0}],[{...rate,subtotal:0}],
    [{...rate,expires_at:999}],[{...rate,carrier:'USPS'}],[{...rate,rate_id:'old'}],[{...rate,subtotal:undefined}]]) {
    assert.notEqual((await request(rates)).action,'rates');
  }
  assert.notEqual((await request([rate],{config:{...config,shippingPricing:undefined}})).action,'rates');
});

test('a pending order with an inconsistent shipping charge cannot lead to payment',async()=>{
  const order={id:crypto.randomUUID(),order_number:'N',currency:'USD',status:'PENDING',subtotal:7500,tax:50,shipping:1299,total:8849};
  const result=await submitCheckout({config,body:{items,shipping_rate_id:rate.rate_id},idempotencyKey:'key',
    fetchImpl:async()=>Response.json({order},{status:201})});
  assert.notEqual(result.action,'confirm');
});

test('reload preserves confirmed cents separately from the request and rejects a different valid tier',async()=>{
  const {prepareCheckoutAttempt,saveCheckoutAttempt,readCheckoutAttempt}=await import('../checkout-state.js');
  const storage=()=>{const data=new Map();return {get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}};
  const session=storage(), hold=storage();
  const request={customer:{email:'buyer@example.invalid'},items,shipping_rate_id:rate.rate_id};
  const attempt=prepareCheckoutAttempt({request,shippingRate:rate,cartRevision:'cart-v1'});
  saveCheckoutAttempt({storage:session,holdStorage:hold,config,attempt});
  const saved=readCheckoutAttempt({storage:session,config});
  assert.deepEqual(saved.shippingConfirmation,{subtotal:3500,amount:1299});
  const order={id:crypto.randomUUID(),order_number:'N',currency:'USD',status:'PENDING',tax:50};
  const send=async(subtotal,shipping)=>submitCheckout({config,body:saved.request,idempotencyKey:saved.key,
    shippingConfirmation:saved.shippingConfirmation,fetchImpl:async(url,init)=>{
      assert.deepEqual(JSON.parse(init.body),request);
      return Response.json({order:{...order,subtotal,shipping,total:subtotal+shipping+50}},{status:201});
    }});
  assert.equal((await send(3500,1299)).action,'confirm');
  for(const [subtotal,shipping] of [[3499,699],[3501,1299],[7500,0]])assert.notEqual((await send(subtotal,shipping)).action,'confirm');
});
