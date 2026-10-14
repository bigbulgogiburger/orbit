// 모의 모델 API 서버(127.0.0.1, 포트 0) — orbit 두뇌 시험용. 요청마다 각본 함수가 답을 정한다. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
import { type IncomingHttpHeaders, createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type MockReply = { status?: number; json?: unknown; raw?: string; delayMs?: number; hang?: boolean };
export type MockCall = { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };
export type MockApi = { url: string; calls: MockCall[]; close: () => Promise<void> };

export async function mockApi(script: (body: Record<string, unknown>, n: number) => MockReply): Promise<MockApi> {
  const calls: MockCall[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (d: string) => (raw += d));
    req.on("end", () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        /* 시험이 본문을 확인한다 */
      }
      calls.push({ path: req.url ?? "", headers: req.headers, body });
      const r = script(body, calls.length);
      if (r.hang === true) return; // 답하지 않는다
      const send = (): void => {
        res.writeHead(r.status ?? 200, { "content-type": "application/json" });
        res.end(r.raw ?? JSON.stringify(r.json ?? {}));
      };
      if (r.delayMs !== undefined) setTimeout(send, r.delayMs);
      else send();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}

// ── 응답 모양 ────────────────────────────────────────
type AUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
const U0: AUsage = { input_tokens: 10, output_tokens: 5 };

export const aText = (text: string, usage: AUsage | null = U0, stop = "end_turn") => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "mock-claude",
  content: [{ type: "text", text }],
  stop_reason: stop,
  ...(usage === null ? {} : { usage }),
});

export const aTool = (calls: { name: string; input: unknown }[], usage: AUsage = U0) => ({
  id: "msg_2",
  type: "message",
  role: "assistant",
  model: "mock-claude",
  content: calls.map((c, i) => ({ type: "tool_use", id: `tu_${i}_${c.name}`, name: c.name, input: c.input })),
  stop_reason: "tool_use",
  usage,
});

const OU = { prompt_tokens: 30, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 10 } };
export const oText = (text: string) => ({ id: "c1", model: "mock-gpt", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: OU });
export const oTool = (calls: { name: string; input: unknown }[]) => ({
  id: "c2",
  model: "mock-gpt",
  choices: [
    {
      index: 0,
      message: { role: "assistant", content: null, tool_calls: calls.map((c, i) => ({ id: `call_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } })) },
      finish_reason: "tool_calls",
    },
  ],
  usage: OU,
});

/** 요청 본문(Anthropic)의 마지막 user 메시지에 든 tool_result 들. */
export function lastToolResults(body: Record<string, unknown>): { tool_use_id: string; content: string; is_error: boolean }[] {
  const msgs = body.messages as { role: string; content: unknown }[];
  const last = msgs[msgs.length - 1];
  return Array.isArray(last?.content) ? (last.content as { tool_use_id: string; content: string; is_error: boolean }[]) : [];
}
