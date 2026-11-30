import assert from 'node:assert/strict';
import http from 'node:http';
import {runCli,readKeychain,storeKeychain,customerCheckoutLink} from './3dlocalprint-cli.mjs';
const token='3dlp_'+ 'a'.repeat(32)+'_'+ 'b'.repeat(43);
const id='custom_'+ 'c'.repeat(32);const key='cli_order_request_20261021';
const draft={customerName:'',customerEmail:'',amountShipping:0,cartItems:['Julia','Susana','Patricia','Kristen'].map(badgeName=>({productId:'badge',badgeName,quantity:1}))};
const outputs=[];let requests=[];
const result=(mode)=>({orderId:id,stripeMode:mode,livemode:mode==='live',amountTotal:2000,currency:'usd',status:'checkout_created',paymentStatus:'unpaid',adminOrderUrl:`https://3dlocalprint.com/admin/orders/index.html?orderId=${id}&orderMode=${mode==='live'?'live':'test'}`,checkoutUrl:'https://checkout.stripe.com/c/pay/synthetic-only'});
const io={readStdin:()=>token,readFile:()=>JSON.stringify(draft),output:x=>outputs.push(x),fetch:async(url,init)=>{requests.push({url:new URL(url),init});return {ok:true,json:async()=>init.method==='POST'?result(JSON.parse(init.body).stripeMode):{products:[]}};}};
const create=['order','create','--file','order.json','--mode','sandbox','--max-total','2000','--idempotency-key',key,'--token-stdin'];
await runCli(create,io);assert.equal(outputs.at(-1).livemode,false);assert.equal(requests[0].init.headers.Authorization,'Bearer '+token);assert.equal(requests[0].init.headers['X-Idempotency-Key'],key);assert.equal(requests[0].init.redirect,'error');assert.deepEqual(JSON.parse(requests[0].init.body),{...draft,stripeMode:'sandbox',expectedAmountTotal:2000});assert.ok(!JSON.stringify(outputs).includes(token));
await runCli(create.map(x=>x==='sandbox'?'live':x),io);assert.equal(outputs.at(-1).livemode,true);await runCli(['order','get',id,'--token-stdin'],io);assert.equal(requests.at(-1).url.searchParams.get('orderId'),id);
await runCli(['catalog','--token-stdin'],io);assert.equal(requests.at(-1).url.searchParams.get('resource'),'catalog');
for(const bad of [create.filter(x=>x!=='--mode'&&x!=='sandbox'),['refund',id],['order','delete',id],['order','create','--token',token],create.concat(['--endpoint','https://attacker.invalid/api'])])await assert.rejects(()=>runCli(bad,io));
await assert.rejects(()=>runCli(create,{...io,readFile:()=>JSON.stringify({...draft,status:'paid'})}),/Unexpected order fields/);
await assert.rejects(()=>runCli(create,{...io,readFile:()=>token}),/valid JSON/);
await assert.rejects(()=>runCli(create,{...io,fetch:async()=>{throw Error('network failed');}}),/SAME idempotency key/);
await assert.rejects(()=>runCli(create,{...io,fetch:async()=>({ok:true,json:async()=>({...result('sandbox'),amountTotal:2100})})}),/did not match/);
await assert.rejects(()=>runCli(create,{...io,fetch:async()=>({ok:false,status:401,json:async()=>({error:token})})}),error=>!error.message.includes(token)&&error.message.includes('request_failed'));
let stored=0;await assert.rejects(()=>runCli(['login','--token-stdin'],{...io,storeKeychain:()=>stored++}),/separate access approval/);assert.equal(stored,0);
await runCli(['login','--approve-keychain-storage','--token-stdin'],{...io,storeKeychain:(_service,value)=>{assert.equal(value,token);stored++;}});assert.equal(stored,1);assert.ok(!JSON.stringify(outputs).includes(token));
let command;
storeKeychain('3dlocalprint.orders.default',token,(bin,args,opts)=>{command={bin,args,opts};return {status:0};});assert.ok(!command.args.includes(token));assert.ok(command.opts.input.includes(token));assert.equal(command.bin,'/usr/bin/security');
assert.equal(readKeychain('3dlocalprint.orders.default',()=>({status:0,stdout:token})),token);assert.throws(()=>readKeychain('3dlocalprint.orders.default',()=>({status:1,stderr:token})),error=>!error.message.includes(token));
// Wire test uses only a synthetic token and an isolated localhost server, not the user's browser.
process.env.LOCALPRINT_CLI_TEST='1';let wire;
const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;wire={headers:req.headers,body:JSON.parse(body)};res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result('sandbox')));});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));try{const port=server.address().port;await runCli(create.concat(['--endpoint',`http://127.0.0.1:${port}/`]),{...io,fetch:globalThis.fetch});assert.equal(wire.headers.authorization,'Bearer '+token);assert.equal(wire.headers['x-idempotency-key'],key);assert.deepEqual(wire.body.cartItems.map(x=>x.badgeName),['Julia','Susana','Patricia','Kristen']);}finally{await new Promise(resolve=>server.close(resolve));delete process.env.LOCALPRINT_CLI_TEST;}
console.log('PASS: CLI wire request, explicit modes, exact quote, stable idempotency, URLs, forbidden commands, endpoint/redirect restrictions, uncertain outcomes, credential redaction, and mocked Keychain/ephemeral input. No real credentials accessed or stored.');

const session='cs_test_'+ 'd'.repeat(32),website=`https://3dlocalprint.com/cart.html?orderId=${id}#checkout=${session}`;
assert.equal(customerCheckoutLink({...result('sandbox'),checkoutUrl:'https://checkout.stripe.com/c/pay/'+session}),website);assert.equal(customerCheckoutLink({...result('sandbox'),checkoutUrl:'',customerCheckoutUrl:website}),website);
for(const bad of ['https://evil.invalid/cart.html?orderId='+id+'#checkout='+session,website.replace(id,'custom_'+'e'.repeat(32)),website.replace('cs_test_','cs_live_'),website+'&email=private'])assert.equal(customerCheckoutLink({...result('sandbox'),customerCheckoutUrl:bad}),null);
const retried=await runCli(create,{...io,fetch:async()=>({ok:true,json:async()=>({...result('sandbox'),status:'paid',paymentStatus:'paid',checkoutUrl:'',customerCheckoutUrl:website})})});assert.equal(retried.paymentStatus,'paid');assert.equal(retried.customerCheckoutUrl,website);assert.equal(retried.customerCheckoutVerified,false,'URL validation is not a live payment-page verification');
const cat={products:[{id:'badge',slug:'custom-name-badges',unitAmount:500,currency:'usd',requiresBadgeName:true,variations:[]}],limits:{allowedModes:['sandbox'],currency:'usd',maxOrderAmount:2000,maxQuantity:4}};
const preArgs=['preflight','--file','draft.json','--mode','sandbox','--max-total','2000','--token-stdin'];let preRequests=[];
const preIo={...io,runtimeConfig:()=>({firebase:{functions:{source:'functions'}},functions:{engines:{node:'20'}}}),fetch:async(url,init)=>{preRequests.push({url:new URL(url),method:init.method});assert.equal(init.method,'GET');return {ok:true,json:async()=>structuredClone(cat)};}};
let pre=await runCli(preArgs,preIo);assert.equal(pre.command,'preflight');assert.equal(pre.readOnly,true);assert.equal(pre.orderCreated,false);assert.equal(pre.runtime.deploymentConfig,'decommissioned_runtime');assert.equal(pre.runtime.deployedRuntimeVerified,false);assert.equal(pre.quote.verified,true);assert.equal(pre.quote.amountTotal,2000);assert.equal(pre.quote.quantity,4);assert.equal(pre.duplicateReconciliation,'not_performed');assert.equal(preRequests.length,1);
pre=await runCli(preArgs,{...preIo,runtimeConfig:()=>({firebase:{functions:{runtime:'nodejs22'}},functions:{engines:{node:'20'}}})});assert.equal(pre.runtime.configuredRuntime,'nodejs22');assert.equal(pre.runtime.deploymentConfig,'supported_runtime');
pre=await runCli(preArgs,{...preIo,readFile:()=>token});assert.equal(pre.quote.verified,false);assert.equal(pre.quote.error,'Order file must be readable valid JSON.');assert.ok(!JSON.stringify(pre).includes(token));
pre=await runCli(preArgs,{...preIo,readFile:()=>JSON.stringify({...draft,cartItems:[{productId:'badge',badgeName:'',quantity:4}]})});assert.equal(pre.quote.verified,false);assert.match(pre.quote.error,/Badge names/);
pre=await runCli(preArgs,{...preIo,fetch:async()=>({ok:true,json:async()=>({...cat,products:[{...cat.products[0],unitAmount:600}]})})});assert.equal(pre.quote.verified,false);assert.match(pre.quote.error,/differs/);
preRequests=[];pre=await runCli(['preflight'],{...preIo,readKeychain:()=>{throw Error('No approved Keychain credential.');}});assert.equal(pre.catalog.verified,false);assert.equal(preRequests.length,0);assert.match(pre.nextStep,/Owner sign-in/);assert.equal(pre.orderCreated,false);
pre=await runCli(preArgs,{...preIo,fetch:async()=>({ok:false,status:401,json:async()=>({error:'integration_token_invalid'})})});assert.equal(pre.catalog.verified,false);assert.match(pre.nextStep,/expired or revoked/);
assert.ok(!JSON.stringify(outputs).includes(token));console.log('PASS read-only preflight: existing catalog auth only, no POST, missing/expired access, exact quote/blank names/changed price, runtime override/local-vs-deployed distinction, sanitized draft errors, no duplicate absence claim; first-party URL mode/origin/order/capability checks and paid/embedded idempotent response handling. Synthetic data only.');

const editArgs=['order','edit',id,'--file','items.json','--mode','sandbox','--max-total','2000','--idempotency-key',key,'--token-stdin'];
const shortCheckoutUrl='https://3dlocalprint.com/pay/#'+'d'.repeat(22);
const editResult={...result('sandbox'),ok:true,editUsed:true,shortCheckoutUrl};
const editIo={...io,readFile:()=>JSON.stringify({cartItems:draft.cartItems}),fetch:async(url,init)=>{
  assert.equal(new URL(url).searchParams.get('resource'),'order-edit');
  assert.equal(init.method,'POST');
  assert.equal(init.headers['X-Idempotency-Key'],key);
  assert.deepEqual(JSON.parse(init.body),{orderId:id,cartItems:draft.cartItems,expectedAmountTotal:2000,expectedMode:'sandbox'});
  return {ok:true,json:async()=>editResult};
}};
assert.equal((await runCli(editArgs,editIo)).shortCheckoutUrl,shortCheckoutUrl);
await assert.rejects(()=>runCli(editArgs,{...editIo,readFile:()=>JSON.stringify(draft)}),/only the replacement/);
await assert.rejects(()=>runCli(editArgs,{...editIo,fetch:async()=>({ok:true,json:async()=>({...editResult,orderId:'custom_'+'e'.repeat(32)})})}),/does not match/);
await assert.rejects(()=>runCli(editArgs,{...editIo,fetch:async()=>({ok:true,json:async()=>({...editResult,shortCheckoutUrl:'https://example.test/pay/#'+'d'.repeat(22)})})}),/does not match/);
await runCli(['order','inspect-edit',id,'--token-stdin'],{...io,fetch:async(url,init)=>{
  assert.equal(new URL(url).searchParams.get('resource'),'order-edit');
  assert.equal(new URL(url).searchParams.get('orderId'),id);
  assert.equal(init.method,'GET');
  return {ok:true,json:async()=>({orderId:id,canEdit:true})};
}});
console.log('PASS scoped edit CLI: exact target, mode, total, stable key, immutable-field rejection, verified branded short links and read-only inspection.');
