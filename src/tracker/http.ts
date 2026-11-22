const SOCKET_ERRORS = new Set(["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"]);
const STOP_ERRORS = new Set([
  "ABORT_ERR", "UND_ERR_ABORTED",
  "ETIMEDOUT", "ERR_SOCKET_CONNECTION_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
]);

function isSocketDisconnect(error: unknown): boolean {
  const seen = new Set<object>();
  let disconnected = false;
  while (error !== null && typeof error === "object" && !seen.has(error)) {
    seen.add(error);
    const { name, code, cause } = error as { name?: unknown; code?: unknown; cause?: unknown };
    if (name === "AbortError" || name === "TimeoutError" || (typeof code === "string" && STOP_ERRORS.has(code))) return false;
    if (typeof code === "string" && SOCKET_ERRORS.has(code)) disconnected = true;
    error = cause;
  }
  return disconnected;
}

/** 응답 머리를 받기 전에 끊긴 읽기만 호출자가 준비한 요청으로 한 번 더 보낸다. */
export async function retryTrackerRead(send: (init: RequestInit) => Promise<Response>, init: RequestInit): Promise<Response> {
  const method = init.method?.toUpperCase() ?? "GET";
  try {
    return await send(init);
  } catch (error) {
    if ((method !== "GET" && method !== "HEAD") || init.signal?.aborted || !isSocketDisconnect(error)) throw error;
    return send(init);
  }
}
