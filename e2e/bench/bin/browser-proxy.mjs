import http from "node:http";
import { navigationUrl, NavigationAddressError } from "./navigation.mjs";

export function browserProxyArgs(port) {
  const protocol = "http";
  return [
    `--proxy-server=${protocol}://127.0.0.1:${port}`,
    "--proxy-bypass-list=<-loopback>",
    "--disable-background-networking",
    "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  ];
}

function forwardHeaders(headers) {
  const hop = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization",
    "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade"]);
  for (const name of (headers.connection ?? "").toLowerCase().split(",")) hop.add(name.trim());
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !hop.has(name)));
}

/** Browser-wide HTTP egress. A redirect stays a reply, so its next request is checked anew. */
export async function startBrowserProxy(ports) {
  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(navigationUrl(req.url, ports));
    } catch (error) {
      if (!(error instanceof NavigationAddressError)) throw error;
      req.resume();
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end(error.message);
      return;
    }
    const headers = forwardHeaders(req.headers);
    headers.host = url.host;
    const upstream = http.request({
      hostname: "127.0.0.1", port: url.port, path: url.pathname + url.search, method: req.method, headers,
    }, (reply) => {
      res.writeHead(reply.statusCode, forwardHeaders(reply.headers));
      reply.on("error", () => res.destroy());
      reply.pipe(res);
    });
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    req.on("error", () => upstream.destroy());
    res.on("close", () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  });
  const denyTunnel = (_req, socket) => socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  server.on("connect", denyTunnel);
  server.on("upgrade", denyTunnel);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const close = () => { server.close(); server.closeAllConnections(); };
  if (port === ports.broker || (port >= ports.daemonStart && port <= ports.daemonEnd)) {
    close();
    throw new Error("측정 프록시와 Orbit 포트가 겹칩니다.");
  }
  return { port, close };
}
