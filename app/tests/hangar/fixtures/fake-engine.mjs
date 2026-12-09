// A pretend jET engine for tests/engines.test.js: `node fake-engine.mjs --engine [--silent|--crash|--noise]`.
// Serves /api/health (public) and /api/version and /api/whoami (token needed) on a free 127.0.0.1 port.
import http from 'node:http';

const mode = process.argv.slice(3);
if (mode.includes('--crash')) process.exit(3);
const token = process.env.JET_ENGINE_TOKEN ?? '';
const server = http.createServer((req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url === '/api/health') return send(200, { ok: true });
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: { code: 'unauthorized', message: 'no token' } });
  if (req.url === '/api/version') return send(200, { app: 'fake', version: '0.1.0', commit: 'abc', api: '1.0' });
  if (req.url === '/api/capabilities') return send(200, { api: '1.0', features: ['slice'] });
  return send(404, { error: { code: 'not_found', message: req.url } });
});
server.listen(0, '127.0.0.1', () => {
  if (mode.includes('--silent')) return; // never announces itself
  if (mode.includes('--noise')) process.stdout.write('\nstarting up...\n');
  process.stdout.write(`${JSON.stringify({ engine: 'fake', version: '0.1.0', api: '1.0', port: server.address().port })}\n`);
});
