import assert from 'node:assert/strict';
import test from 'node:test';
globalThis.window = { location: { href: 'http://127.0.0.1:8910/local.html' } };
const { HttpGateway } = await import('../dist/src/http-gateway.js');
const { GatewayError } = await import('../dist/src/gateway.js');
const gateway = () => new HttpGateway({baseURL:'http://127.0.0.1:8732/'});

test('SSE recovery preserves flat error code, HTTP status, and runtime diagnostics', async () => {
  const body = {code:'event_cursor_reset_required',message:'Replay from the start.',details:{operation:'event_history',recoverable:true,recovery_action:'replay_events',diagnostics:{cursor_epoch:'fresh',restart_cursor:null}}};
  globalThis.fetch = async () => new Response(JSON.stringify(body),{status:409});
  await assert.rejects(gateway().openEventStream('daemon:old:99',new AbortController().signal), error => {
    assert.ok(error instanceof GatewayError); assert.equal(error.status,409);
    assert.equal(error.code,body.code); assert.equal(error.message,body.message);
    assert.deepEqual(error.details,body); return true;
  });
});

test('cancelling a support read aborts the actual fetch without claiming the gateway is unreachable', async () => {
  let seen, entered;
  const started=new Promise(resolve=>{entered=resolve;});
  globalThis.fetch=(_url,init)=>new Promise((_resolve,reject)=>{
    seen=init.signal; entered();
    if(seen.aborted) reject(seen.reason);
    else seen.addEventListener('abort',()=>reject(seen.reason),{once:true});
  });
  const controller=new AbortController();
  const pending=gateway().supportAt(1,2,controller.signal);
  await started; controller.abort();
  await assert.rejects(pending,error=>{
    assert.equal(error.code,'request_cancelled'); assert.match(error.message,/cancelled/);
    assert.doesNotMatch(error.message,/could not be reached/); return true;
  });
  assert.equal(seen.aborted,true);
});

test('support grid cancellation and timeout also cover a response body that stalls', async () => {
  let controller, seen;
  globalThis.fetch=async(_url,init)=>{
    seen=init.signal;
    return {ok:true,status:200,text:()=>new Promise((_resolve,reject)=>{
      seen.addEventListener('abort',()=>reject(seen.reason),{once:true});
      controller.abort();
    })};
  };
  controller=new AbortController();
  await assert.rejects(gateway().supportOver({west:0,south:0,east:1,north:1,width:2,height:2},controller.signal),error=>error.code==='request_cancelled');
  assert.equal(seen.aborted,true);
  globalThis.fetch=async()=>({ok:true,status:200,text:async()=>{throw new DOMException('slow body','TimeoutError');}});
  await assert.rejects(gateway().request('v1/support'),error=>error.code==='timeout');
});

test('a completed read removes its cancellation listener and retains normal JSON errors', async () => {
  const controller=new AbortController(); let added=0,removed=0;
  const add=controller.signal.addEventListener.bind(controller.signal), remove=controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener=(...args)=>{added++;return add(...args);};
  controller.signal.removeEventListener=(...args)=>{removed++;return remove(...args);};
  globalThis.fetch=async()=>new Response('{"field":null}',{status:200});
  assert.deepEqual(await gateway().supportAt(1,2,controller.signal),{field:null});
  assert.equal(added,1);assert.equal(removed,1);
  globalThis.fetch=async()=>new Response('broken JSON',{status:200});
  await assert.rejects(gateway().request('v1/support'),error=>error.code==='invalid_gateway_json');
});
