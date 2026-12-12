import assert from 'node:assert/strict';

export const origin = 'https://paper.thanejoss.com';
export const session = letter => '__Host-logicmap-access=' + letter.repeat(43);

const identities = new Map([
  ['A', ['alice', 'logicmap', 'profile']],
  ['B', ['bob', 'logicmap', 'profile']],
  ['C', ['alice', 'account', 'profile usage:read']],
  ['D', ['bob', 'account', 'profile usage:read']]
]);

export const LOGIN = {
  async fetch(url, init) {
    assert.equal(url, 'https://login.thanejoss.com/oauth/userinfo');
    const headers = new Headers(init.headers);
    assert.equal(headers.has('X-Document-Token'), false);
    const token = headers.get('Authorization')?.replace(/^Bearer /, '');
    const identity = identities.get(token?.[0]);
    if (!identity || token !== token[0].repeat(43)) return new Response(null, { status: 401 });
    const [sub, client_id, scope] = identity;
    return Response.json({ sub, name: 'Reader', client_id, scope });
  }
};
