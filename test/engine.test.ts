import test from 'node:test';
import assert from 'node:assert/strict';
import { Call } from '../src/call.ts';
import { classifier, parseFixture } from '../src/intent.ts';
import type { Classifier, Intent } from '../src/intent.ts';
import { DemoStore } from '../src/store.ts';
import type { Fault } from '../src/store.ts';

function harness(fault:Fault='none', detect:Classifier=classifier(undefined,undefined)) {
  const store=new DemoStore(), output:string[]=[];
  const call=new Call({sid:'sample-01',channel:'rehearsal',store,classify:detect,out:m=>output.push(m.token),fault});
  const send=(text:string,last=true)=>call.event({type:'prompt',last,voicePrompt:text});
  const changes=()=>store.order(call.sid).filter(x=>x.status==='cancelled').map(x=>x.id);
  const events=()=>store.view(call.publicId)!.events.map(e=>e.name);
  return {store,output,call,send,changes,events};
}
test('interruption plus ambiguous green shirt narrows and commits only the medium', async()=>{
  const h=harness();
  await h.send('Cancel the whole order');
  h.call.interrupt();
  await h.send('Wait, just the green shirt');
  assert.match(h.output.at(-1)!,/two green shirts/); assert.deepEqual(h.changes(),[]);
  await h.send('medium');
  assert.match(h.output.at(-1)!,/confirm green medium/);
  await h.send('Confirm green medium');
  assert.deepEqual(h.changes(),['green-m']);
  assert.match(h.output.at(-1)!,/I checked the order/);
  assert.ok(h.events().includes('Interrupted'));
  h.store.close();
});
test('interrupted read-back requires a new confirmation; yes alone never commits',async()=>{
  const h=harness();
  await h.send('green medium');h.call.interrupt();await h.send('confirm green medium');
  assert.deepEqual(h.changes(),[]);assert.ok(h.events().includes('Confirmation ignored'));
  await h.send('yes');
  assert.deepEqual(h.changes(),[]);
  await h.send('confirm green medium');assert.deepEqual(h.changes(),['green-m']);
  h.store.close();
});
test('partial confirmation or confirmation with correction cannot write',async()=>{
  const h=harness();
  await h.send('green medium');await h.send('confirm green medium',false);
  await h.send('confirm green medium, but keep medium');
  await h.send('confirm green medium');
  assert.deepEqual(h.changes(),[]);
  await h.send('red medium');await h.send('confirm green medium');assert.deepEqual(h.changes(),[]);
  await h.send('confirm red medium');assert.deepEqual(h.changes(),['red-m']);
  h.store.close();
});
test('after-commit timeout is verified by receipt, never by retry',async()=>{
  const h=harness('after');await h.send('green small');await h.send('confirm green small');await h.send('confirm green small');
  assert.deepEqual(h.changes(),['green-s']);assert.ok(h.events().includes('Verified'));
  assert.equal(h.events().filter(e=>e==='Confirmed').length,1);
  assert.equal(h.store.db.prepare('SELECT COUNT(*) AS n FROM receipts').get()?.n,1);
  h.store.close();
});
for(const fault of ['before','unverifiable'] as const) {
  test(fault+' failure cannot claim success or continue writing',async()=>{
    const h=harness(fault);await h.send('green small');await h.send('confirm green small');
    assert.match(h.output.at(-1)!,/can’t verify/);assert.ok(!h.events().includes('Verified'));
    await h.send('red medium');await h.send('confirm red medium');
    assert.deepEqual(h.changes(),fault==='before'?[]:['green-s']);
    h.store.close();
  });
}
test('stale intent from an interrupted generation does not propose a change',async()=>{
  let finish: (i:Intent)=>void = ()=>{};
  const h=harness('none',async text=>text==='old request'?new Promise<Intent>(r=>{finish=r;}):parseFixture(text));
  const old=h.send('old request');h.call.interrupt();
  await h.send('red medium');
  finish({kind:'item',color:'green',size:'medium'});await old;
  assert.match(h.output.at(-1)!,/confirm red medium/);
  h.call.close();await h.send('confirm red medium');
  assert.deepEqual(h.changes(),[]);
  h.store.close();
});
test('same operation is idempotent and independent sessions are isolated',()=>{
  const s=new DemoStore();s.create('one','rehearsal');s.create('two','rehearsal');
  s.apply('one','green-s','op','none');s.apply('one','green-s','op','none');
  assert.throws(()=>s.apply('two','green-s','op','none'));
  assert.equal(s.order('two').filter(x=>x.status==='cancelled').length,0);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM receipts').get()?.n,1);
  s.close();
});
test('same-turn correction wins over initial whole-order request',()=>{
  assert.deepEqual(parseFixture('Cancel my whole order! Wait, just the green shirt.'),{kind:'item',color:'green',size:null});
});
test('AI classifier requests a strict schema; structured result is validated',async t=>{
  t.mock.method(globalThis,'fetch',async (_url:unknown, options?:RequestInit)=>{
    const body=JSON.parse(String(options?.body));
    assert.equal(body.store,false);
    assert.equal(body.text.format.strict,true);
    return new Response(JSON.stringify({output:[{content:[{type:'output_text',text:JSON.stringify({kind:'item',color:'green',size:'medium'})}]}]}));
  });
  assert.deepEqual(await classifier('mock-key','mock-model')('The moss-colored M please',new AbortController().signal),{kind:'item',color:'green',size:'medium'});
});
