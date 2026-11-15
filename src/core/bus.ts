// 이벤트 버스 — "무엇이 바뀌었다"를 DB events 표에 남기고 같은 프로세스의 듣는 쪽에 알린다.
// 웹 SSE 는 events 표를 id 순서로 읽으므로 CLI(다른 프로세스)가 바꾼 것도 화면에 온다. 놓친 이벤트는 Last-Event-ID 로 다시 받는다.
// 내용은 싣지 않는다(화면이 API 로 다시 읽는다) — 이벤트로 비밀·본문이 새지 않게.
import { type Db, inTx } from "./db.ts";

export type BusEvent = { seq: number; topic: string; id?: string; projectId?: string; at: string };
type Listener = (e: BusEvent) => void;

const KEEP = 20_000;
const ready = new WeakSet<Db>();

function ensureEvents(db: Db): void {
  if (ready.has(db)) return;
  db.exec("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, ref_id TEXT, project_id TEXT, at TEXT NOT NULL)");
  // 덩어리 안에서 만든 표는 되돌려질 수 있으니 기억하지 않는다.
  if (!inTx(db)) ready.add(db);
}

const TOPIC = /^[a-z][a-z0-9._-]{0,39}$/;

export class Bus {
  private listeners = new Set<Listener>();
  private db: Db | null;
  private emitted = 0;
  constructor(db: Db | null = null) {
    this.db = db;
  }
  emit(topic: string, extra: { id?: string; projectId?: string } = {}): void {
    if (!TOPIC.test(topic)) throw new Error(`이벤트 주제 모양이 아니에요: ${topic}`);
    const at = new Date().toISOString();
    let seq = 0;
    if (this.db !== null) {
      ensureEvents(this.db);
      seq = Number(this.db.prepare("INSERT INTO events (topic, ref_id, project_id, at) VALUES (?, ?, ?, ?)").run(topic, extra.id ?? null, extra.projectId ?? null, at).lastInsertRowid);
      if (++this.emitted % 500 === 0) this.db.prepare("DELETE FROM events WHERE seq <= ?").run(seq - KEEP);
    }
    const e: BusEvent = { seq, topic, ...extra, at };
    for (const l of [...this.listeners]) {
      try {
        l(e);
      } catch {
        /* 듣는 쪽 오류가 쓰는 쪽을 막지 않는다 */
      }
    }
  }
  on(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  /** seq 다음 이벤트들(다른 프로세스가 쓴 것 포함). */
  since(seq: number, limit = 500): BusEvent[] {
    if (this.db === null) return [];
    ensureEvents(this.db);
    return (this.db.prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?").all(seq, limit) as Record<string, unknown>[]).map((r) => ({
      seq: Number(r.seq),
      topic: String(r.topic),
      ...(r.ref_id === null ? {} : { id: String(r.ref_id) }),
      ...(r.project_id === null ? {} : { projectId: String(r.project_id) }),
      at: String(r.at),
    }));
  }
  lastSeq(): number {
    if (this.db === null) return 0;
    ensureEvents(this.db);
    const r = this.db.prepare("SELECT MAX(seq) AS s FROM events").get() as { s: number | null };
    return Number(r.s ?? 0);
  }
  get size(): number {
    return this.listeners.size;
  }
}
