import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export type Item = { id: string; color: string; size: string; status: 'active' | 'cancelled' };
export type Fault = 'none' | 'before' | 'after' | 'unverifiable';
export const items: readonly Item[] = [
  {id:'green-s', color:'green', size:'small', status:'active'},
  {id:'green-m', color:'green', size:'medium', status:'active'},
  {id:'red-m', color:'red', size:'medium', status:'active'},
];
type Session = { sid: string; public_id: string; channel: string; created: number };
export class DemoStore {
  db: DatabaseSync;
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS sessions(sid TEXT PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, channel TEXT NOT NULL, created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS items(sid TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE, id TEXT NOT NULL, color TEXT NOT NULL, size TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(sid,id));
      CREATE TABLE IF NOT EXISTS receipts(op TEXT PRIMARY KEY, sid TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE, item_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,sid TEXT NOT NULL REFERENCES sessions ON DELETE CASCADE, name TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL);`);
  }
  create(sid: string, channel: 'phone' | 'rehearsal') {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT public_id FROM sessions WHERE sid=?').get(sid);
      if (existing) { this.db.exec('COMMIT'); return String(existing.public_id); }
      const id = randomUUID();
      this.db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run(sid,id,channel,Date.now());
      for (const i of items) this.db.prepare('INSERT INTO items VALUES (?,?,?,?,?)').run(sid,i.id,i.color,i.size,i.status);
      this.db.exec('COMMIT');
      return id;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  order(sid: string) {
    return this.db.prepare('SELECT id,color,size,status FROM items WHERE sid=? ORDER BY rowid').all(sid) as unknown as Item[];
  }
  event(sid: string, name: string, detail = '') {
    this.db.prepare('INSERT INTO events(sid,name,detail,at) VALUES (?,?,?,?)').run(sid,name,detail,Date.now());
  }
  apply(sid: string, itemId: string, op: string, fault: Fault) {
    if (fault === 'before') throw new Error('simulated lost request');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const receipt = this.db.prepare('SELECT sid,item_id FROM receipts WHERE op=?').get(op);
      if (receipt) {
        if (receipt.sid !== sid || receipt.item_id !== itemId) throw new Error('operation mismatch');
      } else {
        const change = this.db.prepare("UPDATE items SET status='cancelled' WHERE sid=? AND id=? AND status='active'").run(sid,itemId);
        if (change.changes !== 1) throw new Error('item is not active');
        this.db.prepare('INSERT INTO receipts VALUES (?,?,?)').run(op,sid,itemId);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    if (fault === 'after' || fault === 'unverifiable') throw new Error('simulated lost response');
  }
  verify(sid: string, itemId: string, op: string, fault: Fault) {
    if (fault === 'unverifiable') throw new Error('simulated read failure');
    return Boolean(this.db.prepare(`SELECT 1 FROM receipts r JOIN items i ON i.sid=r.sid AND i.id=r.item_id
      WHERE r.sid=? AND r.item_id=? AND r.op=? AND i.status='cancelled'`).get(sid,itemId,op));
  }
  view(publicId: string) {
    const row = this.db.prepare('SELECT * FROM sessions WHERE public_id=?').get(publicId) as unknown as Session | undefined;
    if (!row) return null;
    return { id: row.public_id, channel: row.channel, startedAt: row.created, items: this.order(row.sid),
      events: this.db.prepare('SELECT name,detail,at FROM events WHERE sid=? ORDER BY id DESC LIMIT 60').all(row.sid).reverse() };
  }
  recent() { return this.db.prepare('SELECT public_id AS id,channel,created AS startedAt FROM sessions ORDER BY created DESC LIMIT 16').all(); }
  prune() { this.db.prepare('DELETE FROM sessions WHERE created < ?').run(Date.now() - 24*60*60*1000); }
  close() { this.db.close(); }
}
