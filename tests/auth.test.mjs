import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { handleAuth, readSession, readUsageAccount } from '../src/auth.ts';

const origin = 'https://paper.thanejoss.com';
const issuer = 'https://login.thanejoss.com';
const code = 'C'.repeat(43);
const token = 'T'.repeat(43);
const access = '__Host-logicmap-access=' + token;
const user = { sub: 'subject-1', name: '读者', client_id: 'logicmap', scope: 'profile', extra: 'private' };
const grant = { access_token: token, token_type: 'Bearer', expires_in: 900, scope: 'profile' };

function auth(endpoint, env, cookie = '', init = {}) {
  const request = new Request(origin + '/api/auth/' + endpoint, {
    ...init, headers: { Cookie: cookie, ...init.headers }
  });
  return handleAuth(request, env);
}

function provider(handler) {
  return { LOGIN: { fetch: (url, init) => handler(new Request(url, init)) } };
}

async function begin() {
  const start = await auth('login?returnTo=https://other.invalid/', {});
  assert.equal(start.status, 302);
  assert.equal(start.headers.get('Cache-Control'), 'no-store');
  assert.equal(start.headers.get('Referrer-Policy'), 'no-referrer');
  const url = new URL(start.headers.get('Location'));
  assert.equal(url.origin + url.pathname, issuer + '/oauth/authorize');
  const { state, code_challenge: challenge, ...params } = Object.fromEntries(url.searchParams);
  assert.deepEqual(params, {
    client_id: 'logicmap', scope: 'profile', response_type: 'code',
    redirect_uri: origin + '/api/auth/callback', code_challenge_method: 'S256'
  });
  assert.match(state, /^[\w-]{43}$/);
  assert.match(challenge, /^[\w-]{43}$/);
  const cookie = start.headers.get('Set-Cookie');
  assert.match(cookie, /^__Host-logicmap-oauth=/);
  for (const flag of ['Max-Age=600', 'Secure', 'HttpOnly', 'Path=/', 'SameSite=Lax']) assert.ok(cookie.includes(flag));
  assert.doesNotMatch(cookie, /Domain=/i);
  return { flow: cookie.split(';')[0], challenge, callback: 'callback?code=' + code + '&state=' + state };
}

test('OAuth binds the PKCE exchange to this client and exposes only the profile', async () => {
  const { flow, challenge, callback } = await begin();
  const calls = [];
  const env = provider(async request => {
    calls.push(request.url);
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.has('Cookie'), false);
    assert.equal(request.headers.has('X-Document-Token'), false);
    if (request.url === issuer + '/oauth/token') {
      assert.equal(request.method, 'POST');
      const fields = Object.fromEntries(await request.formData());
      assert.deepEqual(fields, {
        grant_type: 'authorization_code', client_id: 'logicmap', redirect_uri: origin + '/api/auth/callback',
        code, code_verifier: fields.code_verifier
      });
      assert.equal(createHash('sha256').update(fields.code_verifier).digest('base64url'), challenge);
      return Response.json(grant);
    }
    assert.equal(request.headers.get('Authorization'), 'Bearer ' + token);
    return Response.json(user);
  });
  const result = await auth(callback + '&returnTo=//other.invalid', env, flow);
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('Location'), '/');
  assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer');
  const cookies = result.headers.getSetCookie();
  assert.ok(cookies.some(value => value.startsWith('__Host-logicmap-oauth=; Max-Age=0')));
  const session = cookies.find(value => value.startsWith(access + ';'));
  for (const flag of ['Max-Age=900', 'Secure', 'HttpOnly', 'Path=/', 'SameSite=Lax']) assert.ok(session.includes(flag));
  assert.doesNotMatch(session, /Domain=/i);
  const response = await auth('get-session', env, access, {
    headers: { Authorization: 'Bearer analysis-key', 'X-Document-Token': 'private-document-token' }
  });
  assert.deepEqual(await response.json(), { user: { id: user.sub, name: user.name } });
  assert.deepEqual(calls, ['/oauth/token', '/oauth/userinfo', '/oauth/userinfo'].map(path => issuer + path));
});

test('rejects unbound, expired, ambiguous and denied callbacks before exchange', async () => {
  const { flow, callback } = await begin();
  let calls = 0;
  const env = provider(() => { calls++; return Response.json(grant); });
  for (const [query, cookie] of [
    [callback, ''], [callback, (await begin()).flow], [callback, flow.replace(/\.\d+$/, '.1')],
    [callback, flow + '; ' + flow], [callback + '&code=' + code, flow], [callback + '&state=other', flow],
    [callback + '&iss=https://other.invalid', flow], [callback + '&error=access_denied', flow]
  ]) {
    const result = await auth(query, env, cookie);
    assert.equal(result.status, 400);
    assert.match(result.headers.get('Set-Cookie'), /Max-Age=0/);
    const html = await result.text();
    assert.ok(html.includes('/api/auth/login'));
    assert.ok(!html.includes(code));
  }
  assert.equal(calls, 0);
});

test('rejects malformed or misdirected grants and protects failure details', async () => {
  for (const result of [
    Response.json({ ...grant, expires_in: 0 }), Response.json({ ...grant, scope: 'usage:read' }),
    Response.json({ ...grant, token_type: 'other' }), new Response('private-error', { status: 500 })
  ]) {
    const { flow, callback } = await begin();
    const response = await auth(callback, provider(() => result), flow);
    assert.equal(response.status, 503);
    assert.ok(!response.headers.get('Set-Cookie').includes(token));
    assert.ok(!(await response.text()).includes('private-error'));
  }
});

test('only a valid LogicMap session authenticates a document request', async () => {
  const request = new Request(origin + '/api/documents', { headers: { Cookie: access } });
  assert.equal(await readSession(new Request(origin), {}), null);
  assert.equal(await readSession(new Request('http://localhost:3000/', request), {}), null);
  for (const data of [{ ...user, client_id: 'account' }, { ...user, scope: 'other' }, { ...user, sub: '' }]) {
    assert.equal(await readSession(request, provider(() => Response.json(data))), null);
  }
  for (const status of [401, 403]) {
    assert.equal(await readSession(request, provider(() => new Response(null, { status }))), null);
  }
  for (const status of [302, 400, 429, 502]) {
    const env = provider(() => new Response(null, { status }));
    await assert.rejects(readSession(request, env));
    assert.equal((await auth('get-session', env, access)).status, 503);
  }
  assert.equal(await (await auth('get-session', {})).json(), null);
  assert.equal((await auth('unknown', {})).status, 404);
});

test('only same-origin POST can sign out, and a failed revocation remains retryable', async () => {
  const signOut = { method: 'POST', headers: { Origin: origin } };
  const env = provider(async request => {
    assert.equal(request.url, issuer + '/oauth/revoke');
    assert.equal(request.method, 'POST');
    assert.deepEqual(Object.fromEntries(await request.formData()), { token });
    return new Response(null);
  });
  assert.equal((await auth('sign-out', {}, access)).status, 404);
  assert.equal((await auth('sign-out', {}, access, { method: 'POST' })).status, 403);
  assert.equal((await auth('sign-out', {}, access, { method: 'POST', headers: { Origin: issuer } })).status, 403);
  const failure = await auth('sign-out', provider(() => new Response(null, { status: 503 })), access, signOut);
  assert.equal(failure.status, 503);
  assert.equal(failure.headers.has('Set-Cookie'), false);
  const result = await auth('sign-out', env, access, signOut);
  assert.deepEqual(await result.json(), { success: true });
  assert.equal(result.headers.getSetCookie().length, 2);
  for (const value of result.headers.getSetCookie()) assert.match(value, /Max-Age=0/);
});

test('usage accepts just the account bearer with usage:read on the registered endpoint', async () => {
  const url = origin + '/api/auth/usage';
  const headers = { Authorization: 'Bearer ' + token };
  const request = new Request(url + '?user_id=other', { headers });
  const account = { ...user, client_id: 'account', scope: 'profile usage:read' };
  const env = provider(upstream => {
    assert.equal(upstream.url, issuer + '/oauth/userinfo');
    assert.equal(upstream.headers.get('Authorization'), 'Bearer ' + token);
    return Response.json(account);
  });
  assert.deepEqual(await readUsageAccount(request, env), { id: user.sub, name: user.name });
  for (const invalid of [
    new Request(url, { headers: { Cookie: access } }),
    new Request(url, { headers: { Authorization: 'Basic ' + token } }),
    new Request(url, { headers, method: 'POST' }),
    new Request(issuer + '/api/auth/usage', { headers }),
    new Request(origin + '/api/documents', { headers })
  ]) assert.equal(await readUsageAccount(invalid, {}), null);
  for (const data of [user, { ...user, scope: account.scope }, { ...account, scope: 'profile' },
    { ...account, scope: 'usage:read-any' }]) {
    assert.equal(await readUsageAccount(request, provider(() => Response.json(data))), null);
  }
  assert.equal(await readSession(new Request(url, { headers: { Cookie: access } }), env), null);
  await assert.rejects(readUsageAccount(request, provider(() => new Response(null, { status: 500 }))));
});

test('personal key status is limited to the signed-in user and exposes only its state', async () => {
  const calls = [];
  const headers = { 'X-LogicMap-User': user.sub };
  let status;
  const env = {
    ...provider(() => Response.json(user)),
    DECISIONS: { fetch: async (url, init) => {
      calls.push([url, init]);
      return status;
    } }
  };
  for (const [cookie, expected] of [['', user.sub], [access, 'other'], [access, '']]) {
    const result = await auth('analysis-key', env, cookie, { headers: { 'X-LogicMap-User': expected } });
    assert.equal(result.status, 401);
  }
  assert.equal((await auth('analysis-key?id=other', env, access, { headers })).status, 404);
  assert.equal((await auth('analysis-key', env, access, { headers: { ...headers, Authorization: 'Bearer ignored' } })).status, 404);
  assert.equal(calls.length, 0);
  for (const state of ['missing', 'active', 'exhausted', 'invalid', 'blocked']) {
    status = Response.json({ state, last4: 'xxxx', version: 'private' });
    const response = await auth('analysis-key', env, access, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { state });
  }
  assert.equal(calls.length, 5);
  for (const [url, options] of calls) {
    assert.equal(url, 'https://account.thanejoss.com/internal/logicmap/key-status');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.method, 'GET');
    assert.deepEqual(options.headers, { Authorization: 'Bearer ' + token });
  }
  for (const unavailable of [Response.json({ state: 'unknown' }), new Response('private', { status: 502 }),
    new Response('private', { status: 401 }), new Response('malformed')]) {
    status = unavailable;
    const result = await auth('analysis-key', env, access, { headers });
    assert.equal(result.status, unavailable.status === 401 ? 401 : 503);
    assert.doesNotMatch(await result.text(), /private|unknown|malformed/);
  }
});
