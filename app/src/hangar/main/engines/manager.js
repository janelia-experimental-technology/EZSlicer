// Running the jET apps' engines on this PC: their own program started hidden in engine mode, talked to over
// HTTP on 127.0.0.1 (docs/Brief for app sessions.md, "If your app runs on the user's PC").
//
//   <exe> --engine          started with JET_ENGINE_TOKEN=<a new secret> in its environment
//   → prints one JSON line  { "engine": "<id>", "version": "1.2.0", "api": "1.0", "port": 51234 }
//   → answers HTTP on 127.0.0.1:<port>, every call with "Authorization: Bearer <token>"
//
// Lines before the JSON (Electron prints a blank one on Windows) are skipped. An engine that doesn't
// answer in time is stopped. Engines stop when Hangar quits, and one that stopped by itself is
// started again the next time it's needed.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { ApiClient } from '../api/client.js';

export const START_TIMEOUT = 30000;

// The engine's announcement in a line of its output, or null.
export function parseAnnouncement(line) {
  const text = String(line ?? '').trim();
  if (!text.startsWith('{')) return null;
  try {
    const a = JSON.parse(text);
    return Number.isInteger(a.port) && a.port > 0 && a.port < 65536 ? a : null;
  } catch {
    return null;
  }
}

export class EngineHost {
  constructor({ spawnImpl = spawn, fetch = globalThis.fetch, startTimeout = START_TIMEOUT, log = () => {} } = {}) {
    this.spawn = spawnImpl;
    this.fetch = fetch;
    this.startTimeout = startTimeout;
    this.log = log;
    this.engines = new Map(); // id → { child, token, port, version, api, client, exited }
    this.starting = new Map(); // id → promise
  }

  running(id) {
    const e = this.engines.get(id);
    return e && !e.exited ? e : null;
  }

  // The engine, started if it isn't running. spec: { exe, args?, cwd?, env? }
  ensure(id, spec) {
    const live = this.running(id);
    if (live) return Promise.resolve(live);
    if (!this.starting.has(id)) this.starting.set(id, this.start(id, spec).finally(() => this.starting.delete(id)));
    return this.starting.get(id);
  }

  start(id, { exe, args = ['--engine'], cwd, env = {} }) {
    const token = crypto.randomBytes(32).toString('hex');
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawn(exe, args, {
          cwd,
          windowsHide: true, // never a console window
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, ...env, JET_ENGINE_TOKEN: token },
        });
      } catch (err) {
        reject(new Error(`Couldn’t start the ${id} engine (${err.message}).`));
        return;
      }
      let settled = false;
      let buffer = '';
      let stderr = '';
      const entry = { id, child, token, exited: false };
      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { child.kill(); } catch { /* already gone */ }
        reject(new Error(message));
      };
      const timer = setTimeout(() => fail(`The ${id} engine didn’t start within ${Math.round(this.startTimeout / 1000)} s.${stderr ? ` It said: ${stderr.trim().slice(-300)}` : ''}`), this.startTimeout);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        if (settled) return; // after the announcement its output is its own business
        buffer += chunk;
        let nl;
        while (!settled && (nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          const a = parseAnnouncement(line);
          if (!a) continue;
          settled = true;
          clearTimeout(timer);
          Object.assign(entry, {
            port: a.port,
            version: String(a.version ?? ''),
            api: String(a.api ?? ''),
            engine: String(a.engine ?? id),
            url: `http://127.0.0.1:${a.port}`,
          });
          entry.client = new ApiClient({ id, name: `the ${id} engine`, host: () => entry.url, fetch: this.fetch, headers: () => ({ Authorization: `Bearer ${token}` }) });
          this.engines.set(id, entry);
          this.log(`[engines] ${id} ${entry.version} (API ${entry.api}) on ${entry.url}`);
          resolve(entry);
        }
      });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
      child.on('error', (err) => fail(`Couldn’t start the ${id} engine (${err.message}).`));
      child.on('exit', (code) => {
        entry.exited = true;
        if (!settled) fail(`The ${id} engine stopped before it was ready (exit ${code}).${stderr ? ` It said: ${stderr.trim().slice(-300)}` : ''}`);
        else this.log(`[engines] ${id} stopped (exit ${code})`);
      });
    });
  }

  // Is it answering? (its public /api/health)
  async healthy(id) {
    const e = this.running(id);
    if (!e) return false;
    const r = await e.client.request('GET', '/api/health', undefined, { timeout: 5000 });
    return r.ok;
  }

  stop(id) {
    const e = this.engines.get(id);
    this.engines.delete(id);
    if (e && !e.exited) {
      try { e.child.kill(); } catch { /* already gone */ }
    }
  }

  stopAll() {
    for (const id of [...this.engines.keys()]) this.stop(id);
  }
}
