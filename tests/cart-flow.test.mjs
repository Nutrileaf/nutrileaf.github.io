import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';

// Run from the patched store root. No live HTTP, credentials, commerce or provider access.
const testOrigin='https://nutrileaf-api.adam-d-may-20.workers.dev';
const config={enabled:true,environment:'test',apiBase:testOrigin,scope:{products:[
  {productId:'soap',maxQuantity:3},{productId:'balm',maxQuantity:2},{productId:'gone',maxQuantity:1}
]}};
const address={email:'sample@example.invalid',first_name:'Example',last_name:'Buyer',name:'Example Buyer',
  address_line1:'1 Fixture Street',city:'Test',state:'CA',postal_code:'90001',country:'US'};
const expected=[{product_id:'soap',quantity:2},{product_id:'balm',quantity:1}];
const orderId='11111111-1111-4111-8111-111111111111';
const hosted='https://checkout.stripe.com/c/pay/cs_test_DUMMY';
const catalog=[['soap',600],['balm',900],['other',400],['gone',400]].map(([id,price])=>({
  id,sku:id,price,active:true,availability:id==='gone'?'SOLD_OUT':'IN_STOCK',name:id,category:'Soap',image:'https://other.invalid/image.png'
}));
const elem=()=>({elements:[],dataset:{},hidden:false,disabled:false,textContent:'',innerHTML:'',style:{},
  classList:{toggle(){},add(){},remove(){}},events:{},addEventListener(type,fn){this.events[type]=fn},
  focus(){},setAttribute(){},removeAttribute(){},remove(){},querySelector(){return null},querySelectorAll(){return []}});
function storage(){
  const map=new Map();
  return {get length(){return map.size},key:i=>[...map.keys()][i]??null,getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
}
const submit={preventDefault(){}};
for(const mode of ['combined','subtotal','subtotal-free','packing-refusal','address-review','lost-hold','save-failure','missing-item','invalid-scope','order-review']){
  test('offline storefront callbacks · '+mode,async t=>{
    const fixed=mode.startsWith('subtotal'), free=mode==='subtotal-free';
    const rateId=fixed?'nl-flat-v1-'+crypto.randomUUID():'ground';
    const subtotal=free?5000:2100, shipping=free?0:fixed?699:535;
    const release=fixed?{...config,shippingPricing:'subtotal-v1'}:mode==='invalid-scope'?{...config,scope:{products:[]}}:config;
    const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'cart-flow-'));
    const globals=['document','window','location','FormData','localStorage','sessionStorage','fetch'];
    const prior=globals.map(k=>[k,globalThis[k]]);
    t.after(async()=>{for(const [k,v] of prior)v===undefined?delete globalThis[k]:globalThis[k]=v;await fs.rm(tmp,{recursive:true,force:true})});
    await fs.writeFile(path.join(tmp,'package.json'),'{"type":"module"}');
    for(const file of (await fs.readdir('.')).filter(f=>f.endsWith('.js'))){
      let code=await fs.readFile(file,'utf-8');
      if(file==='commerce-config.js')code=code.replace(/export const COMMERCE_CONFIG = Object.freeze\(\{[\s\S]*?\n\}\);/,
        'export const COMMERCE_CONFIG = Object.freeze('+JSON.stringify(release)+');');
      await fs.writeFile(path.join(tmp,file),code);
    }
    const load=file=>import(pathToFileURL(path.join(tmp,file)).href);
    const {selectionCartKey,checkoutStorageKey}=await load('commerce-config.js');
    const cartKey=selectionCartKey(), holdKey=checkoutStorageKey('checkout-hold');
    const el=Object.fromEntries(('#products #cartCount #cartShipping #cartFee #cartBeforeTax #freeShippingNote #cartItems #cartTotal #cartButton #cartDrawer #closeCart #checkoutButton #checkoutForm #checkoutDialog #checkoutSubmit #closeCheckout #checkoutErrors #checkoutStatus #shippingRate #shippingStatus #shippingRatesButton #orderStatusForm #orderStatusResult .catalog-launch-note .checkout-notice').split(' ').map(k=>[k,elem()]));
    for(const k of ['.cart-panel .tiny','.cart-total span'])el[k]=elem();
    const label=elem();
    el['#shippingRate'].closest=()=>label;
    const stripe={...elem(),dataset:{paymentProvider:'STRIPE'}};
    el['#checkoutStatus'].querySelectorAll=selector=>selector==='[data-payment-provider]'?[stripe]:[];
    el['#orderStatusForm'].querySelector=()=>elem();
    const plus={...elem(),dataset:{increase:'soap'}},minus={...elem(),dataset:{decrease:'soap'}};
    el['#cartItems'].querySelectorAll=k=>({'[data-increase]':[plus],'[data-decrease]':[minus]})[k]??[];
    const viewCart=()=>JSON.parse(localStorage.getItem(cartKey));
    const requests=[],redirects=[];
    let paid=false;
    const mock=async(url,init)=>{
      if(mode==='invalid-scope'){requests.push('unexpected');return Response.json({})}
      assert.equal(new URL(url).origin,testOrigin);
      const route=new URL(url).pathname;
      if(route==='/products')return Response.json({products:free?catalog.map(p=>p.id==='soap'?{...p,price:2050}:p):catalog});
      const body=JSON.parse(init.body);
      requests.push([route,body,init.headers['Idempotency-Key']]);
      if(route==='/checkout/shipping/rates'){
        if(mode==='packing-refusal'||mode==='address-review')return Response.json({error:{code:mode==='packing-refusal'?'PACKING_POLICY_REQUIRED':'SHIPPING_REVIEW_REQUIRED'},review:{resume_secret:'HIDDEN'}},{status:409});
        if(fixed)return Response.json({rates:[{rate_id:rateId,amount:shipping,subtotal,
          carrier:'NutriLeaf',service:'Standard shipping',currency:'USD',expires_at:Date.now()+300000}]});
        return Response.json({rates:[{rate_id:rateId,amount:535,expires_at:Date.now()+300000,carrier:'USPS',service:'Ground',currency:'USD'}]});
      }
      if(route==='/checkout/orders'){
        if(mode==='order-review')return Response.json({error:{code:'PACKING_POLICY_REQUIRED'}},{status:409});
        if(mode==='save-failure'){
          const write=localStorage.setItem;
          localStorage.setItem=(k,v)=>{if(k===holdKey)throw Error('offline failure');write(k,v)};
        }
        return Response.json({order:{id:orderId,order_number:'MOCK',status:'PENDING',currency:'USD',subtotal,tax:100,shipping,total:subtotal+shipping+100}},{status:201});
      }
      if(route==='/checkout/orders/'+orderId+'/payments')return Response.json({...body,redirect_url:hosted});
      if(route==='/checkout/orders/'+orderId+'/status')return Response.json({order:{number:'MOCK',message:'Example',status:paid?'PAID':'PENDING',fulfillment_ready:false}});
      throw Error('Unexpected route');
    };
    Object.assign(globalThis,{document:{querySelector:s=>el[s]??null,querySelectorAll:()=>[],body:{children:[],appendChild(){}},createElement:elem,addEventListener(){}},
      location:{search:'',assign:url=>redirects.push(url)},window:{fetch:mock},fetch:mock,localStorage:storage(),sessionStorage:storage(),
      FormData:class extends URLSearchParams{constructor(){super(address)}}});
    localStorage.setItem('nutrileaf-cart-v2','[{"product_id":"production","quantity":1}]');
    if(mode==='missing-item')localStorage.setItem(cartKey,JSON.stringify([...expected,{product_id:'missing',quantity:1}]));
    await load('script.js');
    if(mode==='invalid-scope'){
      assert.equal(await window.nutrileafCatalogReady,false);
      assert.equal(requests.length,0);
      assert.match(localStorage.getItem('nutrileaf-cart-v2'),/production/);
      return;
    }
    assert.equal(await window.nutrileafCatalogReady,true);
    assert.ok(el['#products'].innerHTML.includes('Add to cart'));
    assert.ok(!el['#products'].innerHTML.includes('https://other.invalid'));
    if(mode==='missing-item'){
      assert.equal(viewCart().length,3);assert.equal(el['#checkoutButton'].disabled,true);
      assert.match(el['#cartItems'].innerHTML,/Remove this item/);assert.doesNotMatch(el['#cartItems'].innerHTML,/× [$]0[.]00/);assert.equal(requests.length,0);return;
    }
    for(const [id,n] of [['soap',-1],['soap',4],['other',1],['gone',1]])assert.equal(window.nutrileafAddToCart(id,n),false);
    assert.equal(window.nutrileafAddToCart('soap',2),true);
    assert.equal(window.nutrileafAddToCart('balm'),true);
    assert.deepEqual(viewCart(),expected);
    assert.equal(el['#cartTotal'].textContent,free?'$50.00':'$21.00');
    if(fixed){
      assert.equal(el['#cartShipping'].hidden,false);
      assert.equal(el['#cartFee'].textContent,free?'Free':'$6.99');
      assert.equal(el['#cartBeforeTax'].textContent,free?'$50.00':'$27.99');
      assert.match(el['#freeShippingNote'].textContent,free?/qualifies for free shipping/:/29[.]00/);
      assert.equal(el['.cart-panel .tiny'].textContent,'Standard shipping is free on orders of $50.00 or more and $6.99 on smaller orders. Tax is calculated at checkout.');
      if(free){
        minus.events.click();
        assert.equal(el['#cartFee'].textContent,'$6.99');
        assert.equal(el['#freeShippingNote'].textContent,'Add $20.50 more for free shipping.');
        plus.events.click();
        assert.equal(el['#cartFee'].textContent,'Free');
        assert.equal(el['#cartBeforeTax'].textContent,'$50.00');
      }
      assert.equal(label.hidden,true);
      assert.equal(el['#shippingRatesButton'].textContent,'Confirm shipping');
    }
    const delivery=el['#shippingRatesButton'].events.click;
    const submitOrder=el['#checkoutForm'].events.submit;
    const select=()=>{if(fixed)return;el['#shippingRate'].value='ground';el['#shippingRate'].events.change()};
    el['#cartButton'].onclick();el['#checkoutButton'].onclick();
    await delivery();
    if(mode==='packing-refusal'||mode==='address-review'){
      assert.match(el['#shippingStatus'].textContent,mode==='packing-refusal'?/together/:/review/);
      assert.doesNotMatch(el['#shippingStatus'].textContent,/HIDDEN/);assert.equal(el['#checkoutSubmit'].disabled,true);
      await submitOrder(submit);assert.equal(requests.length,1);assert.deepEqual(viewCart(),expected);return;
    }
    if(fixed)assert.match(el['#shippingStatus'].textContent,free?/Free/:/6[.]99/);
    select();assert.equal(el['#checkoutSubmit'].disabled,false);
    plus.events.click();assert.equal(el['#checkoutSubmit'].disabled,true);
    assert.equal(viewCart()[0].quantity,3);minus.events.click();assert.deepEqual(viewCart(),expected);
    await submitOrder(submit);assert.equal(requests.length,1);
    await delivery();select();await submitOrder(submit);
    assert.deepEqual(requests.map(x=>x[1].items),[expected,expected,expected]);
    assert.equal(requests[2][1].shipping_rate_id,rateId);
    if(mode==='order-review'){
      const {readCheckoutAttempt}=await load('checkout-state.js');
      const saved=readCheckoutAttempt({storage:sessionStorage});
      assert.equal(saved.packingReview,true);
      el['#closeCheckout'].onclick();el['#checkoutButton'].onclick();await submitOrder(submit);
      assert.match(el['#checkoutStatus'].textContent,/review/);assert.equal(requests.length,3);
      assert.deepEqual(viewCart(),expected);assert.ok(localStorage.getItem(holdKey));return;
    }
    if(mode==='save-failure'){
      assert.match(el['#checkoutStatus'].textContent,/safe payment/);
      assert.equal(stripe.events.click,undefined);assert.equal(redirects.length,0);return;
    }
    assert.equal(el['#checkoutForm'].hidden,true);assert.match(el['#checkoutStatus'].innerHTML,free?/51[.]00/:fixed?/28[.]99/:/27[.]35/);
    if(mode==='lost-hold')localStorage.removeItem(holdKey);
    el['#checkoutStatus'].insertAdjacentHTML=()=>{};
    await stripe.events.click();
    if(mode==='lost-hold'){assert.equal(requests.length,3);assert.deepEqual(redirects,[]);return}
    assert.deepEqual(redirects,[hosted]);assert.equal(requests[2][2],requests[3][2]);assert.ok(requests[2][2]);
    assert.deepEqual(Object.keys(requests[3][1]).sort(),['operation_id','provider']);
    location.search='?order_id='+orderId;
    await load('confirmation.js');
    await el['#orderStatusForm'].events.submit(submit);
    assert.deepEqual(viewCart(),expected);assert.ok(localStorage.getItem(holdKey));
    paid=true;await el['#orderStatusForm'].events.submit(submit);
    assert.deepEqual(viewCart(),[]);assert.equal(localStorage.getItem(holdKey),null);
    assert.equal(requests.length,6);assert.match(localStorage.getItem('nutrileaf-cart-v2'),/production/);
  });
}
