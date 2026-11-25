// 창구 시험 도우미 - 로컬 모의 HTTP 서버(포트 0)·모의 Telegram Bot API·DB 전체 덤프. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
import { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { App } from "../../src/core/app.ts";
import { setGatewaySending } from "../../src/gateway/deliver.ts";

// 시험 프로세스는 데몬처럼 바로 보낸다(데몬에서는 서비스 "gateway-send" 가 켠다). CLI 처럼 보내지 않는 경우는 시험이 잠깐 끈다.
setGatewaySending(true);

export type Hit = { method: string; path: string; headers: IncomingHttpHeaders; body: string };
export type Mock = { url: string; hits: Hit[]; close: () => Promise<void> };

const servers: Server[] = [];

/** 모의 서버를 띄운다. handler 가 응답을 정한다(늦게 답하기·끊기 포함). */
export function mockServer(handler: (h: Hit, res: ServerResponse, req: IncomingMessage) => void | Promise<void>): Promise<Mock> {
  const hits: Hit[] = [];
  return new Promise((ok) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const h: Hit = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
        hits.push(h);
        void Promise.resolve(handler(h, res, req)).catch(() => {
          if (!res.headersSent) res.writeHead(500).end();
        });
      });
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      const port = typeof a === "object" && a !== null ? a.port : 0;
      ok({
        url: `http://127.0.0.1:${port}`,
        hits,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

/** 한 번도 연결한 적 없는 닫힌 포트의 주소(연결 거부 시험용 - 쓰던 주소는 연결 재사용 때문에 "끊김"이 될 수 있다). */
export function deadUrl(): Promise<string> {
  return new Promise((ok) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a !== null ? a.port : 0;
      s.close(() => ok(`http://127.0.0.1:${port}`));
    });
  });
}

export async function closeMocks(): Promise<void> {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((done) => s.close(() => done()));
  }
}

export const json = (res: ServerResponse, status: number, v: unknown): void => {
  const body = JSON.stringify(v);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) }).end(body);
};

export type TgUpdate = Record<string, unknown> & { update_id: number };
export type TgMock = Mock & {
  sent: Record<string, unknown>[];
  answers: Record<string, unknown>[];
  offsets: number[];
  updates: TgUpdate[];
};

/** 모의 Telegram Bot API - /bot<token>/sendMessage·getUpdates·answerCallbackQuery. 토큰이 틀리면 401. onAnswer 는 버튼 답 표시를 받는 순간 부른다. */
export async function telegramMock(token: string, o: { onAnswer?: (body: Record<string, unknown>) => void; onUpdates?: () => void } = {}): Promise<TgMock> {
  const sent: Record<string, unknown>[] = [];
  const answers: Record<string, unknown>[] = [];
  const offsets: number[] = [];
  const updates: TgUpdate[] = [];
  const m = await mockServer((h, res) => {
    const prefix = `/bot${token}/`;
    if (!h.path.startsWith(prefix)) return json(res, 401, { ok: false, error_code: 401, description: "Unauthorized" });
    const method = h.path.slice(prefix.length);
    const body = (h.body === "" ? {} : JSON.parse(h.body)) as Record<string, unknown>;
    if (method === "sendMessage") {
      sent.push(body);
      return json(res, 200, { ok: true, result: { message_id: sent.length, chat: { id: body.chat_id } } });
    }
    if (method === "getUpdates") {
      const offset = typeof body.offset === "number" ? body.offset : 0;
      offsets.push(offset);
      o.onUpdates?.(); // 응답을 기다리는 사이에 일어난 일(예: 창구 끄기)을 흉내 낸다
      return json(res, 200, { ok: true, result: updates.filter((u) => u.update_id >= offset) });
    }
    if (method === "answerCallbackQuery") {
      answers.push(body);
      o.onAnswer?.(body);
      return json(res, 200, { ok: true, result: true });
    }
    return json(res, 404, { ok: false, error_code: 404, description: "Not Found" });
  });
  return Object.assign(m, { sent, answers, offsets, updates });
}

/** 조건이 될 때까지 기다린다(시간 초과면 던진다). */
export async function waitFor(pred: () => boolean, ms = 5000, what = "조건"): Promise<void> {
  const until = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > until) throw new Error(`${what} 기다림 시간 초과`);
    await new Promise((d) => setTimeout(d, 20));
  }
}

/** DB 의 표를 글로 덤프한다(비밀 값이 어디에도 없는지 볼 때). skip 에 적은 표는 뺀다. */
export function dumpDb(app: App, skip: readonly string[] = []): string {
  const tables = (app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).filter((t) => !skip.includes(t.name));
  return tables.map((t) => `${t.name}:${JSON.stringify(app.db.prepare(`SELECT * FROM "${t.name.replace(/"/g, '""')}"`).all())}`).join("\n");
}
