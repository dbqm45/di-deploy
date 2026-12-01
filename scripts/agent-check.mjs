#!/usr/bin/env node
// Checks one suite agent end to end (README.md, "Sprawdzenie całości"), on the computer that holds its private key:
// the key never goes to the server (agent-keys/ there holds public keys only).
//
//   node scripts/agent-check.mjs --key <private JWK file> --client agent-<persona>-<org> --org <alias> \
//     --id https://<ID_DOMAIN> --mcp https://<MCP_DOMAIN>
//
// 1. A token without `organization:*` carries no product role (roles are held only per organization).
// 2. With `organization:*` the agent's roles are under organization.<alias> and di-decision is an audience.
// 3. The DI Decision MCP accepts the token: initialize, tools/list and the read-only find_decisions answer, and a
//    write (present_decision_draft) is refused, since agents only read (DI4).
// Writes nothing anywhere. Node 20+, no dependencies; NODE_EXTRA_CA_CERTS for a local CA (the rehearsal).
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({ options: { key: { type: 'string' }, client: { type: 'string' }, org: { type: 'string' }, id: { type: 'string' }, mcp: { type: 'string' } } });
for (const name of ['key', 'client', 'org', 'id', 'mcp']) {
  if (!a[name]) {
    console.error('usage: node scripts/agent-check.mjs --key <private JWK> --client <agent client id> --org <alias> --id https://<ID_DOMAIN> --mcp https://<MCP_DOMAIN>');
    process.exit(2);
  }
}
const issuer = `${a.id.replace(/\/$/, '')}/realms/suite`;
const jwk = JSON.parse(readFileSync(a.key, 'utf8'));
if (!jwk.d) {
  console.error('--key must be the private JWK (it has "d"); agent-keys/ on the server holds only public keys');
  process.exit(2);
}
const key = createPrivateKey({ key: jwk, format: 'jwk' });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
let failed = false;
const report = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};

/** A token for the agent's own client (private_key_jwt, a fresh assertion each time: Keycloak refuses a reused one). */
async function token(scope) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT', ...(jwk.kid ? { kid: jwk.kid } : {}) });
  const body = b64({ iss: a.client, sub: a.client, aud: issuer, jti: randomUUID(), iat: now, exp: now + 60 });
  const assertion = `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
  const res = await fetch(`${issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion }),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.access_token) throw new Error(`token refused (${res.status} ${json.error ?? ''}${json.error_description ? `: ${json.error_description}` : ''})`);
  return { raw: json.access_token, claims: JSON.parse(Buffer.from(json.access_token.split('.')[1], 'base64url').toString()) };
}
const productRoles = (access) => Object.entries(access ?? {}).filter(([client]) => client !== 'account').flatMap(([client, v]) => (v?.roles ?? []).map((r) => `${client}:${r}`));

try {
  const plain = await token('openid');
  report(productRoles(plain.claims.resource_access).length === 0 && plain.claims.organization === undefined, 'without organization:* the token carries no product role');

  const scoped = await token('openid organization:*');
  const inOrg = productRoles(scoped.claims.organization?.[a.org]?.resource_access);
  report(inOrg.length > 0, `roles in ${a.org}: ${inOrg.join(', ') || 'none'}`);
  report(productRoles(scoped.claims.resource_access).length === 0, 'no product role outside the organization');
  const aud = [scoped.claims.aud].flat();
  report(aud.includes('di-decision'), `di-decision among the audiences (${aud.join(', ')})`);
  report(scoped.claims.kind === 'agent' && typeof scoped.claims.owner === 'string', 'the token names the agent and its owner');

  const mcp = `${a.mcp.replace(/\/$/, '')}/mcp`;
  let id = 0;
  const call = async (method, params) => {
    const res = await fetch(mcp, {
      method: 'POST',
      headers: { authorization: `Bearer ${scoped.raw}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    const text = await res.text();
    let json = {};
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json };
  };
  const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'di-deploy agent-check', version: '1' } });
  report(init.status === 200 && !!init.json.result, `MCP initialize (${init.status})`);
  const list = await call('tools/list', {});
  const names = (list.json.result?.tools ?? []).map((t) => t.name);
  report(names.includes('find_decisions'), `MCP tools/list: ${names.length} tools`);
  const read = await call('tools/call', { name: 'find_decisions', arguments: { query: '' } });
  report(read.json.result?.isError === false, 'find_decisions answers');
  const write = await call('tools/call', { name: 'present_decision_draft', arguments: { statement: 'agent-check: never recorded' } });
  report(write.json.result?.isError === true, 'a write is refused for an agent (DI4)');
} catch (err) {
  report(false, `${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ""}`);
}
console.log(failed ? 'agent-check: failed' : 'agent-check: all ok');
process.exit(failed ? 1 : 0);
