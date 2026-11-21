export class NavigationAddressError extends Error {
  constructor() {
    super("이동 주소는 127.0.0.1 또는 localhost의 설정된 Orbit·로그인 중계 HTTP 포트를 쓰세요.");
  }
}

export function navigationUrl(value, ports) {
  if (typeof value !== "string" || !/^http[:]\/\/(?:127\.0\.0\.1|localhost):[0-9]+(?=[/?#]|$)/i.test(value) || !URL.canParse(value)) {
    throw new NavigationAddressError();
  }
  const url = new URL(value);
  const port = Number(url.port);
  if (port !== ports.broker && !(port >= ports.daemonStart && port <= ports.daemonEnd)) throw new NavigationAddressError();
  return url.href;
}

// The browser pauses each document request, including each stop in a redirect.
export function documentRequestCommand({ requestId, request }, ports) {
  try {
    navigationUrl(request?.url, ports);
    return { method: "Fetch.continueRequest", params: { requestId } };
  } catch (error) {
    if (!(error instanceof NavigationAddressError)) throw error;
    return { method: "Fetch.failRequest", params: { requestId, errorReason: "BlockedByClient" }, reason: error.message };
  }
}
