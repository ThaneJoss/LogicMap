interface Service {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export interface AuthBindings {
  LOGIN: Service;
  DECISIONS: Service;
}

interface User {
  id: string;
  name: string;
}

const site = 'https://paper.thanejoss.com';
const issuer = 'https://login.thanejoss.com';
const client = 'logicmap';
const callback = site + '/api/auth/callback';
const flowCookie = '__Host-logicmap-oauth';
const sessionCookie = '__Host-logicmap-access';
const flowSeconds = 600;
const opaque = /^[A-Za-z0-9_-]{43}$/;
const securityHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
};

async function verifiedSession(request: Request, env: AuthBindings) {
  if (new URL(request.url).origin !== site) return null;
  const token = cookieValue(request, sessionCookie);
  if (!opaque.test(token)) return null;
  const user = await profile(env, token, client);
  return user ? { user, token } : null;
}

export async function readSession(request: Request, env: AuthBindings): Promise<User | null> {
  return (await verifiedSession(request, env))?.user ?? null;
}

// Keep the token inside the service call. Analysis receives no credentials and
// only invokes the account Worker after checking visit ownership and the cache.
export async function readDocumentSession(request: Request, env: AuthBindings) {
  const session = await verifiedSession(request, env);
  if (!session) return null;
  const { user, token } = session;
  return {
    user,
    decide(body: string, signal: AbortSignal) {
      return env.DECISIONS.fetch('https://account.thanejoss.com/internal/logicmap/decisions', {
        method: 'POST', redirect: 'manual', signal, body,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
      });
    }
  };
}

export async function readUsageAccount(request: Request, env: AuthBindings): Promise<User | null> {
  const url = new URL(request.url);
  if (url.origin !== site || request.method !== 'GET' || url.pathname !== '/api/auth/usage') return null;
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  return token ? profile(env, token, 'account') : null;
}

export async function handleAuth(request: Request, env: AuthBindings): Promise<Response> {
  const url = new URL(request.url);
  const missing = () => Response.json({ error: '接口不存在。' }, { status: 404, headers: securityHeaders });
  if (url.origin !== site) return missing();
  const route = request.method + ' ' + url.pathname;
  try {
    switch (route) {
      case 'GET /api/auth/login':
        return await authorize();
      case 'GET /api/auth/callback':
        return await complete(request, env, url.searchParams);
      case 'GET /api/auth/get-session': {
        const user = await readSession(request, env);
        return Response.json(user ? { user } : null, { headers: securityHeaders });
      }
      case 'GET /api/auth/analysis-key':
        if (url.search || request.headers.has('Authorization')) return missing();
        return await personalKeyStatus(request, env);
      case 'POST /api/auth/sign-out':
        return await logout(request, env);
      default:
        return missing();
    }
  } catch {
    if (route === 'GET /api/auth/callback') return retry(503);
    return Response.json({ error: '登录服务暂时不可用，请稍后重试。' }, { status: 503, headers: securityHeaders });
  }
}

async function personalKeyStatus(request: Request, env: AuthBindings) {
  const expired = () => Response.json({ error: '请重新登录。', code: 'login_required' }, { status: 401, headers: securityHeaders });
  const session = await verifiedSession(request, env);
  if (!session || request.headers.get('X-LogicMap-User') !== session.user.id) return expired();

  // Do not forward the browser's user ID. The account service independently verifies the session.
  const response = await env.DECISIONS.fetch('https://account.thanejoss.com/internal/logicmap/key-status', {
    method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(6000),
    headers: { Authorization: 'Bearer ' + session.token }
  });
  if (response.status === 401) return expired();
  const data: unknown = response.ok ? await response.json() : null;
  if (!record(data) || typeof data.state !== 'string' ||
      !['active', 'missing', 'exhausted', 'invalid', 'blocked'].includes(data.state)) {
    return Response.json({ error: '暂时无法确认个人密钥状态。' }, { status: 503, headers: securityHeaders });
  }
  return Response.json({ state: data.state }, { headers: securityHeaders });
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function cookieValue(request: Request, key: string) {
  const pairs = (request.headers.get('Cookie') ?? '').split(/;\s*/).filter(pair => pair.startsWith(key + '='));
  return pairs.length === 1 ? pairs[0].slice(key.length + 1) : '';
}

function cookie(key: string, value = '', seconds = 0) {
  return `${key}=${value}; Max-Age=${seconds}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

async function authorize() {
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const params = new URLSearchParams({
    response_type: 'code', client_id: client, redirect_uri: callback, scope: 'profile',
    state, code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: 'S256'
  });
  const flow = [state, verifier, Date.now() + flowSeconds * 1000].join('.');
  return new Response(null, { status: 302, headers: {
    ...securityHeaders,
    Location: issuer + '/oauth/authorize?' + params,
    'Set-Cookie': cookie(flowCookie, flow, flowSeconds)
  } });
}

function retry(status: number) {
  return new Response(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>登录未完成</title><h1>登录未完成</h1><p><a href="/api/auth/login">重新登录</a> · <a href="/">返回 LogicMap</a></p></html>',
    { status, headers: { ...securityHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': cookie(flowCookie) } }
  );
}

async function complete(request: Request, env: AuthBindings, params: URLSearchParams) {
  const parts = cookieValue(request, flowCookie).split('.');
  const [state, verifier, expires] = parts;
  const code = params.get('code');
  if (parts.length !== 3 || !opaque.test(state) || !opaque.test(verifier) ||
      !Number.isSafeInteger(Number(expires)) || Number(expires) <= Date.now() ||
      params.has('error') || params.getAll('state').length !== 1 || params.get('state') !== state ||
      params.getAll('code').length !== 1 || !code || !opaque.test(code) ||
      params.getAll('iss').length > 1 || (params.has('iss') && params.get('iss') !== issuer)) {
    return retry(400);
  }

  const response = await postForm(env, 'token', {
    grant_type: 'authorization_code', client_id: client, redirect_uri: callback, code, code_verifier: verifier
  });
  if (!response.ok) return retry([400, 401, 403].includes(response.status) ? 400 : 503);
  const grant: unknown = await response.json();
  if (!record(grant) || grant.token_type !== 'Bearer' ||
      typeof grant.access_token !== 'string' || !opaque.test(grant.access_token) ||
      typeof grant.expires_in !== 'number' || !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0 ||
      (grant.scope !== undefined && grant.scope !== 'profile')) return retry(503);
  if (!await profile(env, grant.access_token, client)) return retry(400);

  const headers = new Headers({ ...securityHeaders, Location: '/' });
  headers.append('Set-Cookie', cookie(flowCookie));
  headers.append('Set-Cookie', cookie(sessionCookie, grant.access_token, grant.expires_in));
  return new Response(null, { status: 303, headers });
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function profile(env: AuthBindings, token: string, audience: 'logicmap' | 'account'): Promise<User | null> {
  const response = await env.LOGIN.fetch(issuer + '/oauth/userinfo', {
    headers: { Authorization: 'Bearer ' + token }, redirect: 'manual', signal: AbortSignal.timeout(8000)
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('登录服务暂时不可用。');
  const data: unknown = await response.json();
  if (!record(data) || data.client_id !== audience || typeof data.scope !== 'string' ||
      typeof data.sub !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(data.sub) ||
      typeof data.name !== 'string' || !data.name.trim()) return null;
  if (audience === 'account') {
    if (!data.scope.split(' ').includes('usage:read')) return null;
  } else if (data.scope !== 'profile') return null;
  return { id: data.sub, name: data.name };
}

function postForm(env: AuthBindings, endpoint: 'token' | 'revoke', fields: Record<string, string>) {
  return env.LOGIN.fetch(issuer + '/oauth/' + endpoint, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', signal: AbortSignal.timeout(8000)
  });
}

async function logout(request: Request, env: AuthBindings) {
  if (request.headers.get('Origin') !== site) {
    return Response.json({ error: '仅接受同源请求。' }, { status: 403, headers: securityHeaders });
  }
  const token = cookieValue(request, sessionCookie);
  if (opaque.test(token)) {
    const response = await postForm(env, 'revoke', { token });
    // Preserve the token on failure so the user can retry global revocation.
    if (!response.ok) throw new Error('退出登录失败。');
  }
  const headers = new Headers(securityHeaders);
  headers.append('Set-Cookie', cookie(flowCookie));
  headers.append('Set-Cookie', cookie(sessionCookie));
  return Response.json({ success: true }, { headers });
}
