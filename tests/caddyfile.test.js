// The Caddyfile decides what is public. Caddy runs `handle` before `respond` whatever the order in the file, so every
// rule must be a handle block (a bare respond next to a catch-all never answers: dbqm45/di-identity#16).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const text = fs.readFileSync(path.join(__dirname, '..', 'Caddyfile'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

/** Site blocks by their address placeholder, e.g. { ID_DOMAIN: '…body…' }. */
const sites = Object.fromEntries([...text.matchAll(/^\{\$([A-Z_]+)\} \{\n([\s\S]*?)^\}/gm)].map((m) => [m[1], m[2]]));

/** Where a request path goes on a site: the first directive of the first handle block that takes it. */
function route(site, p) {
    const body = sites[site];
    const matchers = Object.fromEntries([...body.matchAll(/^\s*@(\w+)\s+path\s+(.+)$/gm)].map((m) => [m[1], m[2].trim().split(/\s+/)]));
    const takes = (pattern) => (pattern.endsWith('/*') ? p.startsWith(pattern.slice(0, -1)) : p === pattern);
    for (const m of body.matchAll(/^\s*handle(?:\s+@(\w+))?\s*\{\s*\n\s*([^\n]+)/gm)) {
        if (!m[1] || (matchers[m[1]] || []).some(takes)) return m[2].trim();
    }
    return '';
}

test('one site per app, each answering only through handle blocks', () => {
    assert.deepStrictEqual(Object.keys(sites).sort(), ['AI_DOMAIN', 'CHANNELS_DOMAIN', 'DECIDE_DOMAIN', 'DEFINITION_DOMAIN', 'ID_DOMAIN', 'MCP_DOMAIN', 'PDI_DOMAIN', 'QUALITY_DOMAIN', 'RELEASE_CONTROL_DOMAIN', 'ROOT_DOMAIN', 'SHIPSCOPE_DOMAIN', 'SPRINTDECK_DOMAIN']);
    for (const [site, body] of Object.entries(sites)) {
        assert.doesNotMatch(body, /^\t(respond|reverse_proxy)\b/m, `${site}: no directive outside a handle`);
        assert.strictEqual([...body.matchAll(/^\thandle \{/gm)].length, 1, `${site}: one catch-all`);
    }
});

test('identity: Keycloak admin paths and the master realm never reach Keycloak', () => {
    for (const p of ['/admin/master/console/', '/admin/realms/suite/users']) assert.strictEqual(route('ID_DOMAIN', p), 'reverse_proxy identity:3000', p);
    for (const p of ['/realms/master', '/realms/master/protocol/openid-connect/token']) assert.strictEqual(route('ID_DOMAIN', p), 'respond 404', p);
    assert.strictEqual(route('ID_DOMAIN', '/realms/suite/protocol/openid-connect/token'), 'reverse_proxy keycloak:8080');
    for (const p of ['/health', '/api/people', '/admin', '/admin/login']) assert.strictEqual(route('ID_DOMAIN', p), 'reverse_proxy identity:3000', p);
});

test('each app site goes to its service and port from compose.yaml', () => {
    const compose = fs.readFileSync(path.join(__dirname, '..', 'compose.yaml'), 'utf8');
    const expected = { SHIPSCOPE_DOMAIN: 'shipscope-web:3000', PDI_DOMAIN: 'pdi-receiver:8787', MCP_DOMAIN: 'pdi-mcp:8790', DECIDE_DOMAIN: 'pdi-console:8788', CHANNELS_DOMAIN: 'channels:3100', DEFINITION_DOMAIN: 'definition:4317', RELEASE_CONTROL_DOMAIN: 'release-control-web:80', SPRINTDECK_DOMAIN: 'sprintdeck:3000', QUALITY_DOMAIN: 'quality:3000', AI_DOMAIN: 'model-gateway:10000' };
    for (const [site, upstream] of Object.entries(expected)) {
        assert.strictEqual(route(site, '/'), `reverse_proxy ${upstream}`, site);
        assert.match(compose, new RegExp(`^ {2}${upstream.split(':')[0]}:`, 'm'), `${upstream} is a compose service`);
    }
});

test('the suite\'s own address only redirects to the sign-in, temporarily, and is optional in compose', () => {
    for (const p of ['/', '/pricing', '/admin']) assert.strictEqual(route('ROOT_DOMAIN', p), 'redir https://{$ID_DOMAIN}/admin 302', p);
    assert.doesNotMatch(sites.ROOT_DOMAIN, /reverse_proxy/);
    const compose = fs.readFileSync(path.join(__dirname, '..', 'compose.yaml'), 'utf8');
    assert.match(compose, /ROOT_DOMAIN: \$\{ROOT_DOMAIN:-localhost\}/);
});

test('the model gateway\'s address is optional in compose and never a public name by default', () => {
    const compose = fs.readFileSync(path.join(__dirname, '..', 'compose.yaml'), 'utf8');
    assert.match(compose, /AI_DOMAIN: \$\{AI_DOMAIN:-model-gateway\.localhost\}/);
    // No network alias: inside the suite network the name would be Caddy's private address, which the apps refuse
    // for a model gateway.
    assert.doesNotMatch(compose, /^\s+- "\$\{AI_DOMAIN/m);
});

test('local certificates only through CADDY_GLOBAL_OPTIONS (empty on a server)', () => {
    assert.match(text, /^\{\n\t\{\$CADDY_GLOBAL_OPTIONS\}\n\}/m);
    assert.doesNotMatch(text, /local_certs|tls internal/);
});

test('Release Control: /api goes to the API itself, so it sees the client address Caddy forwards', () => {
    for (const p of ['/api', '/api/me', '/api/v1/sdk/flags']) assert.strictEqual(route('RELEASE_CONTROL_DOMAIN', p), 'reverse_proxy release-control-api:3000', p);
    assert.strictEqual(route('RELEASE_CONTROL_DOMAIN', '/settings'), 'reverse_proxy release-control-web:80');
});
