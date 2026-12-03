const get=id=>document.getElementById(id);
let ws, currentId='', mode='local', canRun=false, running=false, speechVersion=0, loading=false;
let pollId=0;
const buttons=['interrupt','run','submit','turn'];
function setConnected(value){for(const b of buttons)get(b).disabled=!value;get('start').disabled=!canRun;}
function speakList(where,title,detail){
  const li=document.createElement('li'), strong=document.createElement('strong'), value=document.createElement('span');
  strong.textContent=title;value.textContent=detail;li.append(strong,value);get(where).append(li);
  if(where==='conversation')li.scrollIntoView({block:'nearest'});
}
function switchMode(next){
  if(next===mode)return;mode=next;currentId='';pollId++;
  get('local').hidden=next!=='local';get('phone').hidden=next!=='phone';
  for(const id of ['local','phone']){get('tab-'+id).classList.toggle('active',id===next);get('tab-'+id).setAttribute('aria-pressed',String(id===next));}
  for(const id of ['order','events'])get(id).replaceChildren();
  get('order-note').textContent='Start a rehearsal or select a call.';
  if(next==='phone') {ws?.close();setConnected(false);} else get('sessions').value='';
}
get('tab-local').onclick=()=>switchMode('local');get('tab-phone').onclick=()=>switchMode('phone');
async function refresh(){
  const id=currentId, ticket=++pollId;if(!id)return;
  try {
    const r=await fetch('/api/session/'+encodeURIComponent(id));
    if(!r.ok)return;
    const v=await r.json();
    if(id!==currentId || ticket!==pollId)return;
    get('order-note').textContent=v.channel==='phone'?'Live Twilio call · simulated order':'Browser rehearsal · simulated order';
    get('order').replaceChildren(); get('events').replaceChildren();
    for(const i of v.items){
      const li=document.createElement('li'),label=document.createElement('span'),status=document.createElement('span');
      label.textContent=i.color[0].toUpperCase()+i.color.slice(1)+' shirt · '+i.size;
      status.textContent=i.status;status.className='chip '+i.status;li.append(label,status);get('order').append(li);
    }
    for(const e of v.events)speakList('events',e.name,e.detail);
  } catch { /* next poll retries this read only */ }
}
function transmit(evt){if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify(evt));}
function turn(text){speakList('conversation','Caller',text);transmit({type:'prompt',last:true,voicePrompt:text});}
function interrupt(){speakList('conversation','Caller','[interrupted the agent]');transmit({type:'interrupt'});}
get('start').onclick=()=>{
  ws?.close();currentId='';pollId++;get('conversation').replaceChildren();get('order').replaceChildren();get('events').replaceChildren();
  const next=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/rehearsal');ws=next;
  next.onopen=()=>{if(ws===next)transmit({type:'setup',fault:get('fault').value});};
  next.onmessage=e=>{
    if(ws!==next || mode!=='local')return;
    const m=JSON.parse(e.data);
    if(m.type==='ready'){currentId=m.id;setConnected(true);get('connection').textContent='Rehearsal is connected.';}
    if(m.type==='text'){speechVersion++;speakList('conversation','Voice Undo',m.token);}
    void refresh();
  };
  next.onclose=()=>{if(ws===next){setConnected(false);get('connection').textContent='Rehearsal ended. You can start a new one.';}};
};
get('turn-form').onsubmit=e=>{e.preventDefault();const s=get('turn').value.trim();if(s&&ws?.readyState===1)turn(s);get('turn').value='';};
get('interrupt').onclick=interrupt;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
get('run').onclick=async()=>{
  if(running || !currentId || ws?.readyState!==1)return;
  running=true;const runId=currentId;
  const step=async text=>{
    if(runId!==currentId || ws?.readyState!==1)throw new Error('closed');
    const last=speechVersion;turn(text);
    for(let i=0;i<30;i++){await sleep(60);if(last!==speechVersion)return;}
    throw new Error('timed out');
  };
  try{
    await step('Cancel the whole order');
    interrupt();await step('Wait, just the green shirt');
    await step('Medium');await step('Confirm green medium');
  }catch{get('connection').textContent='Example stopped. Start a new rehearsal to retry.';}
  finally{running=false;}
};
get('viewer').onsubmit=async e=>{
  e.preventDefault();if(loading)return;loading=true;
  try{
    const r=await fetch('/api/sessions',{headers:{Authorization:'Bearer '+get('viewer-key').value}});
    if(!r.ok)throw new Error('Viewer key rejected or not configured.');
    const list=(await r.json()).sessions.filter(s=>s.channel==='phone');
    get('sessions').replaceChildren(new Option('Select a call',''),...list.map(s=>new Option(new Date(s.startedAt).toLocaleString(),s.id)));
    currentId=list[0]?.id??'';get('sessions').value=currentId;
    get('phone-state').textContent=list.length?'Following the latest phone call.':'No phone calls have arrived yet.';
    void refresh();
  } catch(err) { get('phone-state').textContent=err.message; }
  finally {loading=false;}
};
get('sessions').onchange=()=>{currentId=get('sessions').value;void refresh();};
fetch('/health').then(r=>r.json()).then(h=>{
  canRun=h.rehearsal;setConnected(false);
  if(!canRun){get('connection').textContent='Rehearsal is disabled on this host.';switchMode('phone');}
}).catch(()=>setConnected(false));
setInterval(refresh,700);
