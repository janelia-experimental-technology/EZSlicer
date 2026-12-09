// Signing in through the jET Gateway (src/main/signin.js).   npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignIn, ALLOWED_HOSTS } from '../../src/hangar/main/signin.js';

const reply = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('signin: whoami gives the account and roles, and is kept for half an hour', async () => {
  let calls = 0;
  let now = 0;
  const seen = [];
  const fetch = async (url, init) => {
    calls += 1;
    seen.push(init.credentials);
    return reply(200, { user: 'talbotj', domain: 'HHMI', name: 'Jeff Talbot', via: 'windows', roles: ['borrower', 'staff', 'dev'] })();
  };
  const changes = [];
  const s = new SignIn({ host: () => 'http://gw', fetch, onChange: (x) => changes.push(x.state), clock: () => now });
  const me = await s.whoami();
  assert.deepEqual([me.state, me.account, me.name, me.roles], ['signed-in', ['HHMI', 'talbotj'].join(String.fromCharCode(92)), 'Jeff Talbot', ['borrower', 'staff', 'dev']]);
  assert.equal(seen[0], 'include', 'cookies are sent and kept');
  assert.ok(s.has('staff') && !s.has('kiosk'));
  now += 60_000;
  await s.whoami();
  assert.equal(calls, 1, 'answered from memory');
  now += 31 * 60_000;
  await s.whoami();
  assert.equal(calls, 2);
  assert.deepEqual(changes, ['signed-in'], 'told once, not on every check');
});

test('signin: refused and unreachable are told apart', async () => {
  const refused = await new SignIn({ host: () => 'http://gw', fetch: reply(401, { error: { code: 'sign_in', message: 'Windows sign-in was refused (x)' } }) }).whoami();
  assert.deepEqual([refused.state, refused.error], ['refused', 'Windows sign-in was refused (x)']);
  const down = await new SignIn({ host: () => 'http://127.0.0.1:9', fetch: async () => { throw new Error('ECONNREFUSED'); } }).whoami();
  assert.equal(down.state, 'unreachable');
  assert.match(down.error, /Can’t reach the jET Gateway/);
});

test('signin: Windows sign-in is only offered to jET hosts', () => {
  assert.deepEqual(ALLOWED_HOSTS.split(','), ['*.hhmi.org', 'jetliquid-ww1']);
});
