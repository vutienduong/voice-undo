import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import twilio from 'twilio';
import { Call } from './call.ts';
import { classifier } from './intent.ts';
import { DemoStore, type Fault } from './store.ts';

type Env = Record<string,string|undefined>;
function safeEquals(a: unknown, b: string) {
  if (typeof a !== 'string') return false;
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
function send(res: ServerResponse, status: number, type: string, payload: string) {
  res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'X-Frame-Options':'DENY'});
  res.end(payload);
}
const json = (res: ServerResponse,status: number,data: unknown) => send(res,status,'application/json; charset=utf-8',JSON.stringify(data));
async function read(req: IncomingMessage) {
  let bytes=0, s='';
  req.setEncoding('utf8');
  for await (const t of req) {
    bytes+=Buffer.byteLength(t);
    if (bytes>16_384) throw new Error('body too large');
    s+=t;
  }
  return s;
}
const clients = new Map([
  ['/', ['index.html','text/html; charset=utf-8']], ['/demo',['index.html','text/html; charset=utf-8']],
  ['/app.js',['app.js','text/javascript; charset=utf-8']], ['/styles.css',['styles.css','text/css; charset=utf-8']],
]);
const invalidCall = '<Response><Say>The Voice Undo demo is not available right now.</Say><Hangup/></Response>';
export function createApp(env: Env = process.env, providedStore?: DemoStore) {
  const token=env.TWILIO_AUTH_TOKEN ?? '', account=env.TWILIO_ACCOUNT_SID ?? '';
  const publicOrigin=env.PUBLIC_BASE_URL ? new URL(env.PUBLIC_BASE_URL) : null;
  if (publicOrigin && (publicOrigin.protocol!=='https:' || publicOrigin.href!==publicOrigin.origin+'/' ||
       publicOrigin.username || publicOrigin.password)) throw new Error('PUBLIC_BASE_URL must be a bare HTTPS origin');
  const enabled=Boolean(publicOrigin && token && /^AC[a-f0-9]{32}$/i.test(account));
  if (Boolean(publicOrigin || token || account) && !enabled) throw new Error('Set PUBLIC_BASE_URL, TWILIO_AUTH_TOKEN and TWILIO_ACCOUNT_SID together');
  const rehearsal=env.ENABLE_REHEARSAL==='1' || (!publicOrigin && env.ENABLE_REHEARSAL!=='0');
  const viewer=env.DEMO_VIEWER_KEY ?? '';
  if (enabled && viewer && viewer.length<24) throw new Error('DEMO_VIEWER_KEY needs at least 24 characters');
  if (Boolean(env.OPENAI_API_KEY)!==Boolean(env.OPENAI_MODEL)) throw new Error('Set OPENAI_API_KEY and OPENAI_MODEL together');
  const phoneFault=(env.PHONE_DEMO_FAULT ?? 'none') as Fault;
  if (!['none','before','after','unverifiable'].includes(phoneFault)) throw new Error('Invalid PHONE_DEMO_FAULT');
  const cap=Number(env.DAILY_PHONE_CAP ?? 50);
  if (!Number.isSafeInteger(cap) || cap<1 || cap>500) throw new Error('DAILY_PHONE_CAP must be 1–500');
  const path=env.DB_PATH ?? './data/voice-undo.db';
  if (!providedStore && path!==':memory:') mkdirSync(dirname(path),{recursive:true});
  const store=providedStore ?? new DemoStore(path);
  const phoneClassifier=classifier(env.OPENAI_API_KEY,env.OPENAI_MODEL);
  const localClassifier=classifier(undefined,undefined);
  const phoneUrl=publicOrigin ? publicOrigin.origin+'/voice' : '';
  const relayUrl=publicOrigin ? 'wss://'+publicOrigin.host+'/relay' : '';
  const activePhone = new Set<string>();
  const wss = new WebSocketServer({noServer:true,maxPayload:16_384});
  const authorized = (req: IncomingMessage, urls: string[], body: Record<string,string|string[]> = {}) => {
    const sig=req.headers['x-twilio-signature'];
    if (!enabled || typeof sig!=='string') return false;
    try { return urls.some(url=>twilio.validateRequest(token,sig,url,body)); } catch { return false; }
  };
  const acceptVoice = (xml:string,res:ServerResponse) => send(res,200,'text/xml; charset=utf-8',xml);
  const server = createServer((req,res)=>{void (async()=>{
    const p=req.url ?? '';
    if (req.method === 'GET' && clients.has(p)) {
      const [filename,mime]=clients.get(p)!;
      return send(res,200,mime,readFileSync(new URL('../public/'+filename,import.meta.url),'utf8'));
    }
    if (req.method==='GET' && p==='/health') return json(res,200,{ok:true,telephonyConfigured:enabled,rehearsal,aiConfigured:Boolean(env.OPENAI_API_KEY)});
    if (req.method==='GET' && p==='/api/sessions') {
      if (!viewer || !safeEquals(req.headers.authorization,'Bearer '+viewer)) return json(res,401,{error:'Viewer key needed'});
      return json(res,200,{sessions:store.recent()});
    }
    if (req.method==='GET' && /^\/api\/session\/[a-f0-9-]{36}$/.test(p)) {
      const view=store.view(p.split('/').at(-1)!);
      return json(res,view ? 200 : 404,view ?? {error:'Session not found'});
    }
    if (req.method==='POST' && p==='/voice') {
      const params:Record<string,string|string[]> = Object.create(null);
      for (const [k,v] of new URLSearchParams(await read(req))) {
        const old=params[k]; params[k]=old===undefined ? v : Array.isArray(old) ? [...old,v] : [old,v];
      }
      if (!authorized(req,[phoneUrl],params) || params.AccountSid!==account) return json(res,403,{error:'Invalid Twilio request'});
      const count=Number(store.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE channel='phone' AND created >= ?").get(Date.now()-86_400_000)?.n ?? 0);
      if (activePhone.size>=3 || count>=cap || usedPhoneSlots()>=cap) return acceptVoice(invalidCall,res);
      return acceptVoice(`<Response><Connect><ConversationRelay url="${relayUrl}" language="en-US" ttsProvider="ElevenLabs" interruptible="speech" turnDetection="true" /></Connect><Hangup/></Response>`,res);
    }
    return json(res,404,{error:'Not found'});
  })().catch(()=>{if(!res.headersSent)json(res,400,{error:'Request could not be processed'});else res.end();});});
  const recentMinutes:number[]=[];
  function usedPhoneSlots() {
    const cutoff=Date.now()-86_400_000;
    while(recentMinutes.length && recentMinutes[0]<cutoff) recentMinutes.shift();
    return recentMinutes.length;
  }
  server.on('upgrade',(req,socket,head)=>{
    const isPhone=req.url==='/relay';
    const isLocal=req.url==='/rehearsal';
    if (isPhone && !authorized(req,[relayUrl,relayUrl+'/',phoneUrl.replace(/\/voice$/,'/relay'),phoneUrl.replace(/\/voice$/,'/relay/')]) ||
        isLocal && (!rehearsal || req.headers.origin!==(publicOrigin?.origin ?? 'http://'+req.headers.host)) ||
        !isPhone && !isLocal || wss.clients.size>=24) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(req,socket,head,ws=>{
      let call:Call|undefined, messages=0;
      const onSend=(msg:unknown)=>{if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(msg));};
      const ttl=setTimeout(()=>{ if(isPhone) onSend({type:'end'}); ws.close(1000,'Demo ended'); },180_000);
      ttl.unref();
      const setupTimeout=setTimeout(()=>{ if(!call) ws.close(1008,'Setup required'); },5000);
      setupTimeout.unref();
      ws.on('error',()=>ws.terminate());
      ws.on('message',buf=>{void (async()=>{
        if (++messages>360) {ws.close(1008,'Demo limit'); return;}
        const m=JSON.parse(buf.toString());
        if (!m || typeof m!=='object') {ws.close(1008,'Invalid message');return;}
        if (!call) {
          if (m.type!=='setup') {ws.close(1008,'Setup required');return;}
          const sid = isPhone ? m.callSid : 'local-'+randomUUID();
          if (isPhone && (m.accountSid!==account || typeof sid!=='string' || !/^CA[a-f0-9]{32}$/i.test(sid) || activePhone.has(sid) || activePhone.size>=3 || usedPhoneSlots()>=cap)) {
            ws.close(1008,'Call not permitted'); return;
          }
          const localFault=['before','after','unverifiable'].includes(m.fault) ? m.fault as Fault : 'none';
          call=new Call({sid,channel:isPhone?'phone':'rehearsal',store,classify:isPhone?phoneClassifier:localClassifier,out:onSend,fault:isPhone?phoneFault:localFault});
          if (isPhone) {activePhone.add(sid); recentMinutes.push(Date.now());}
          else onSend({type:'ready',id:call.publicId});
          return;
        }
        if (m.type==='error' && isPhone) {store.event(call.sid,'Relay error','The call ended without making any unconfirmed change.');ws.close(1011,'Relay error');return;}
        await call.event(m);
      })().catch(()=>ws.close(1011,'Demo could not process this turn'));});
      ws.on('close',()=>{
        clearTimeout(ttl); clearTimeout(setupTimeout);
        if (call) {call.close(); activePhone.delete(call.sid);}
      });
    });
  });
  store.prune();
  const cleanup=setInterval(()=>store.prune(),3600_000); cleanup.unref();
  server.on('close',()=>{clearInterval(cleanup); wss.close();});
  async function close() {
    const listening = server.listening ? new Promise<void>(resolve=>server.close(()=>resolve())) : Promise.resolve();
    await Promise.all([...wss.clients].map(ws=>{
      if(ws.readyState===WebSocket.CLOSED)return Promise.resolve();
      const closed=once(ws,'close').catch(()=>undefined); ws.terminate(); return closed;
    }));
    await listening;
    clearInterval(cleanup);
    if(!providedStore)store.close();
  }
  return {server,wss,store,close};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {server,close}=createApp();
  const port=Number(process.env.PORT||3000);
  server.listen(port,process.env.HOST || '127.0.0.1',()=>console.log('Voice Undo listening on port '+port));
  const stop=()=>{void close();};
  process.once('SIGTERM',stop); process.once('SIGINT',stop);
}
