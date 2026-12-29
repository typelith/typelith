// lith:http on Node, for the V8JS baselines (tools/trace.mjs). listen has no Node baseline (their tests run only on wasmtime).
import * as nodeHttp from 'node:http';
import { Readable } from 'node:stream';

const unavailable = (name) => () => Promise.reject(new Error(`lith:http ${name} has no Node baseline`));
export const listen = unavailable('listen');

// The URL of a request, by the host's rule (std fetch-server.ts __requestUrl): the path is the request line's, and a Host
// that is not a host and a port is refused.
function requestUrl(req, server) {
  const address = server.address();
  const host = req.headersDistinct.host?.join(', ') ?? `${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`;
  if (!/^[!-~]+$/.test(host) || /[#/?@\\]/.test(host)) throw new TypeError('Invalid Host header');
  const at = req.url.startsWith('/') ? -1 : req.url.indexOf('://');
  if (at >= 0) return `http://${req.url.slice(at + 3)}`;
  return `http://${host}${req.url.startsWith('/') ? '' : '/'}${req.url}`;
}

// serve over node:http with the web Request / Response, for the V8JS baselines (one request per connection, like the host).
export const serve = (options, handler) => new Promise((resolve, reject) => {
  const server = nodeHttp.createServer(async (req, res) => {
    // a Fetch Request refuses a body on GET and HEAD, whatever length the client wrote
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD' &&
      (req.headers['transfer-encoding'] !== undefined || (req.headers['content-length'] ?? '0') !== '0');
    // the client going away aborts the request's signal, like the host
    const gone = new AbortController();
    res.once('close', () => { if (!res.writableFinished) gone.abort(new Error('The client went away')); });
    let request;
    try {
      request = new Request(requestUrl(req, server), {
      method: req.method, headers: Object.entries(req.headers).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v]])),
      signal: gone.signal,
      ...(hasBody ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
      });
    } catch {
      res.writeHead(400, { connection: 'close' }).end('Bad Request');
      return;
    }
    let response;
    try { response = await handler(request); } catch (e) {
      console.error('serve: the handler failed: ' + e);
      response = new Response('Internal Server Error', { status: 500 });
    }
    if (gone.signal.aborted) {
      if (response.body !== null) response.body.cancel(gone.signal.reason).catch(() => {});
      return;
    }
    res.statusCode = response.status;
    res.setHeader('connection', 'close');
    for (const [k, v] of response.headers) res.appendHeader(k, v);
    if (response.body !== null) {
      // the response body is cancelled with the signal's reason when the client goes away
      const reader = response.body.getReader();
      const cancel = () => { reader.cancel(gone.signal.reason).catch(() => {}); };
      gone.signal.addEventListener('abort', cancel);
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || gone.signal.aborted) break;
          if (!res.write(value)) await new Promise((r) => { res.once('drain', r); res.once('close', r); });
        }
      } catch (e) {
        if (!gone.signal.aborted) throw e;
      } finally {
        gone.signal.removeEventListener('abort', cancel);
      }
      if (gone.signal.aborted) return;
    }
    res.end();
  });
  let onFinished;
  const finished = new Promise((r) => { onFinished = r; });
  server.on('error', reject);
  server.listen(options.port, options.host ?? '127.0.0.1', () => {
    const a = server.address();
    resolve({
      address: a.address, port: a.port, finished,
      close() { server.close(() => onFinished()); server.closeAllConnections(); return finished; },
    });
  });
});
