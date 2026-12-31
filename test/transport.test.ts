import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo } from 'node:net';
import { createApp } from '../src/server.ts';
import { DemoStore } from '../src/store.ts';
import WebSocket from 'ws';
import twilio from 'twilio';

const acct='AC'+'1'.repeat(32), sid='CA'+'c'.repeat(32), token='test-twilio-token', origin='https://voice.example';
const viewer='abcdefghijklmnopqrstuvwxyz-test';
async function start(t:TestContext, env: Record<string,string>={}) {
  const store=new DemoStore();
  const app=createApp(env,store);
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base='http://127.0.0.1:'+(app.server.address() as AddressInfo).port;
  t.after(async()=>{await app.close();store.close();});
  return {...app,base};
}
test('HTTP page and real WebSocket rehearsal expose a sanitized order and trace',async t=>{
  const {base}=await start(t);
  const root=await fetch(base);assert.equal(root.status,200);assert.match(await root.text(),/Rehearse in browser/);
  assert.equal((await fetch(base+'/api/sessions')).status,401);
  const ws=new WebSocket(base.replace(/^http/,'ws')+'/rehearsal',{origin:base});
  const stream=readMessages(ws);await once(ws,'open');
  ws.send(JSON.stringify({type:'setup',fault:'after'}));
  assert.match((await stream.next()).token,/simulated order/);
  const id=(await stream.next()).id;
  const emit=(message:unknown)=>ws.send(JSON.stringify(message));
  const say=(voicePrompt:string)=>emit({type:'prompt',last:true,voicePrompt});
  say('Cancel the whole order');assert.match((await stream.next()).token,/whole order/);
  emit({type:'interrupt'});
  say('Wait, just the green shirt');assert.match((await stream.next()).token,/Which size/);
  say('medium'); assert.match((await stream.next()).token,/confirm green medium/);
  say('confirm green medium');assert.match((await stream.next()).token,/I checked the order/);
  const view=await (await fetch(base+'/api/session/'+id)).json();
  assert.equal(view.items.filter((i:{status:string})=>i.status==='cancelled').length,1);
  assert.ok(view.events.some((e:{name:string})=>e.name==='Write response missing'));
  assert.ok(!('sid' in view));
  ws.close();
});
test('signed Twilio webhook and upgrade accept only the expected account and valid signature',async t=>{
  const {base}=await start(t,{PUBLIC_BASE_URL:origin,TWILIO_ACCOUNT_SID:acct,TWILIO_AUTH_TOKEN:token,DEMO_VIEWER_KEY:viewer});
  const params={AccountSid:acct,CallSid:sid};
  const headers={'Content-Type':'application/x-www-form-urlencoded'};
  const body=new URLSearchParams(params);
  const endpoint=base+'/voice';
  assert.equal((await fetch(endpoint,{method:'POST',headers,body})).status,403);
  const valid=twilio.getExpectedTwilioSignature(token,origin+'/voice',params);
  const r=await fetch(endpoint,{method:'POST',headers:{...headers,'x-twilio-signature':valid},body});
  assert.equal(r.status,200);const twiml=await r.text();assert.match(twiml,/ttsProvider="ElevenLabs"/);assert.match(twiml,/<ConversationRelay url="wss:\/\/voice.example\/relay"/);
  const bad=new WebSocket(base.replace(/^http/,'ws')+'/relay');
  const [err]=await once(bad,'error');assert.match(err.message,/403/);
  const expected=twilio.getExpectedTwilioSignature(token,'wss://voice.example/relay',{});
  const ws=new WebSocket(base.replace(/^http/,'ws')+'/relay',{headers:{'x-twilio-signature':expected}});
  const stream=readMessages(ws);await once(ws,'open');
  ws.send(JSON.stringify({type:'setup',callSid:sid,accountSid:acct,from:'+15555550100'}));
  const greeting=await stream.next();assert.equal(greeting.interruptible,true);
  const sessions=await (await fetch(base+'/api/sessions',{headers:{Authorization:'Bearer '+viewer}})).json();
  assert.equal(sessions.sessions[0].channel,'phone');
  const data=await (await fetch(base+'/api/session/'+sessions.sessions[0].id)).text();
  assert.ok(!data.includes('15555550100')&&!data.includes(sid));
  ws.close();
});

function readMessages(ws:WebSocket) {
  type Message={type:string;token:string;id:string;interruptible:boolean};
  const queue:Message[]=[];
  let wait:((m:Message)=>void)|undefined;
  ws.on('message',data=>{
    const m=JSON.parse(data.toString());
    if(wait){const next=wait;wait=undefined;next(m);}else queue.push(m);
  });
  return {next:()=>queue.length?Promise.resolve(queue.shift()!):
    new Promise<Message>((resolve,reject)=>{
      const timeout=setTimeout(()=>{wait=undefined;reject(new Error('No WebSocket message'));},3000);
      wait=m=>{clearTimeout(timeout);resolve(m);};
    })};
}
