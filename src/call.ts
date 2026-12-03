import { randomUUID } from 'node:crypto';
import type { Classifier } from './intent.ts';
import { normalized } from './intent.ts';
import type { DemoStore, Fault, Item } from './store.ts';

type Proposal = { item: Item; revision: number; heardEligible: boolean; op: string };
type RelayMessage = { type?: unknown; last?: unknown; voicePrompt?: unknown; turnState?: unknown };
export type Speech = { type: 'text'; token: string; last: true; interruptible: true; preemptible: true };
const name = (i: Item) => `${i.color} shirt, size ${i.size}`;
const phrase = (i: Item) => `confirm ${i.color} ${i.size}`;
const greeting = "Hi, this is Voice Undo. This is a simulated order. Which item would you like to cancel?";

export class Call {
  readonly publicId: string;
  readonly sid: string;
  private store: DemoStore;
  private classify: Classifier;
  private out: (speech: Speech) => void;
  private fault: Fault;
  private epoch = 0;
  private revision = 0;
  private pending: Proposal | null = null;
  private clarificationColor: string | null = null;
  private abort?: AbortController;
  private closed = false;
  private uncertain = false;
  constructor(opts: {sid:string; channel:'phone'|'rehearsal'; store:DemoStore; classify:Classifier; out:(speech:Speech)=>void; fault?:Fault}) {
    this.sid=opts.sid; this.store=opts.store; this.classify=opts.classify; this.out=opts.out; this.fault=opts.fault ?? 'none';
    this.publicId=this.store.create(this.sid,opts.channel);
    this.store.event(this.sid,'Connected',opts.channel === 'phone' ? 'Twilio Conversation Relay' : 'Local simulator');
    this.say(greeting);
  }
  private say(token: string) {
    if (!this.closed) this.out({type:'text',token,last:true,interruptible:true,preemptible:true});
  }
  private readback(p: Proposal) {
    p.heardEligible=true;
    this.say(`I’ll cancel just the ${name(p.item)}. The other items stay on the order. To confirm, say “${phrase(p.item)}.”`);
  }
  private advance() {
    this.abort?.abort();
    return ++this.epoch;
  }
  interrupt() {
    if (this.closed) return;
    this.advance();
    if (this.pending) this.pending.heardEligible=false;
    this.store.event(this.sid,'Interrupted','Previous playback stopped; any unfinished read-back must be repeated.');
  }
  close() {
    if (this.closed) return;
    this.closed=true; this.advance(); this.pending=null; this.store.event(this.sid,'Call ended');
  }
  async event(message: RelayMessage) {
    if (this.closed) return;
    if (message.type === 'interrupt') { this.interrupt(); return; }
    if (message.type !== 'prompt') return;
    if (message.last !== true || typeof message.voicePrompt !== 'string') return;
    const started = Date.now();
    const text = message.voicePrompt.trim().slice(0,500);
    const t = normalized(text);
    if (!t) return;
    const epoch = this.advance();
    if (this.uncertain) {
      this.say("I can’t verify the previous change yet. I won’t make any more changes on this call.");
      return;
    }
    const old = this.pending;
    // Model output can never authorize mutation: use explicit full confirmation for the exact active proposal.
    if (old && t === phrase(old.item)) {
      if (!old.heardEligible || old.revision !== this.revision) {
        this.store.event(this.sid,'Confirmation ignored','The previous read-back was interrupted.');
        this.readback(old);
        return;
      }
      this.pending=null;
      this.store.event(this.sid,'Confirmed',name(old.item));
      try { this.store.apply(this.sid,old.item.id,old.op,this.fault); }
      catch { this.store.event(this.sid,'Write response missing','Reading order and operation receipt; not retrying the write.'); }
      let verified=false;
      try { verified=this.store.verify(this.sid,old.item.id,old.op,this.fault); } catch { /* never infer success */ }
      if (verified) {
        this.store.event(this.sid,'Verified',name(old.item));
        this.say(`I checked the order. The ${name(old.item)} is cancelled. The other items were not changed.`);
      } else {
        this.uncertain=true;
        this.store.event(this.sid,'Unverified','No success claim; further changes are blocked on this call.');
        this.say("I can’t verify that change yet. I won’t make another attempt on this call.");
      }
      return;
    }
    if (old && /^(yes|yeah|yep|okay|ok|sure|confirm)$/.test(t)) { this.readback(old); return; }
    if (/^confirm\b/.test(t) && !/\b(but|wait|actually|instead)\b/.test(t)) {
      if (old) this.readback(old);
      else this.say("There’s no item ready to confirm. Which shirt should I cancel?");
      return;
    }
    // Any other turn revokes the prior proposal, even while the intent provider is still thinking.
    if (old) this.store.event(this.sid,'Proposal revoked','The caller changed or clarified the request.');
    this.pending=null; this.revision++;
    const c = new AbortController(); this.abort=c;
    let intent;
    try { intent=await this.classify(text,c.signal); }
    catch { if (this.epoch===epoch && !this.closed) this.say('I couldn’t interpret that. Which shirt and size?'); return; }
    if (epoch!==this.epoch || this.closed) return;
    this.store.event(this.sid,'Turn understood',`${Date.now()-started} ms • application processing`);
    // Avoid carrying a color through negations or through a change to whole-order scope.
    if (intent.kind === 'deny') { this.clarificationColor=null; this.say("No changes made on that request."); return; }
    if (intent.kind === 'all') {
      this.clarificationColor=null;
      this.store.event(this.sid,'Whole order requested','No write. This demo can cancel a single item only.');
      this.say("I heard that you want to cancel the whole order. I can only cancel one item at a time in this demo. There’s a green shirt in small, a green shirt in medium, and a red shirt in medium. Which one should I cancel?");
      return;
    }
    if (intent.kind !== 'item') { this.clarificationColor=null; this.say('Please tell me the color and size of the shirt you want to cancel.'); return; }
    const color = intent.color ?? this.clarificationColor;
    const options = this.store.order(this.sid).filter(i => (!color || i.color === color) && (!intent.size || i.size===intent.size));
    if (options.length !== 1) {
      this.clarificationColor = options.length ? color : null;
      this.store.event(this.sid,'Clarification needed',options.length ? 'More than one item matches.' : 'No matching item.');
      if (color === 'green' && !intent.size && options.length) this.say('There are two green shirts, small and medium. Which size?');
      else this.say(options.length ? 'Which color and size should I cancel?' : 'I couldn’t find a match. Please give me the color and size.');
      return;
    }
    this.clarificationColor=null;
    const item=options[0];
    if (item.status==='cancelled') { this.say(`The ${name(item)} is already cancelled. I haven’t made another change.`); return; }
    const p: Proposal={item,revision:this.revision,heardEligible:false,op:randomUUID()};
    this.pending=p; this.store.event(this.sid,'Confirmation pending',name(item)); this.readback(p);
  }
}
