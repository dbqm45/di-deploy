// compose.yaml read as text (no YAML parser, like the products' own deploy tests) and compared with what the apps
// need: one network, the right secrets in the right service, ports only on Caddy, migrations before ShipScope.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const compose = fs.readFileSync(path.join(ROOT, 'compose.yaml'), 'utf8');

/** One service's block, by name. */
function service(name) {
    const match = new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\s*\\n)+)`, 'm').exec(compose);
    assert.ok(match, `compose.yaml has ${name}`);
    return match[1];
}
const services = [...compose.matchAll(/^ {2}([a-z][a-z-]*):\n/gm)].map((m) => m[1]).filter((n) => !['suite', 'db', 'caddy', 'pdi-registry'].includes(n) || ['db', 'caddy'].includes(n));

test('only Caddy publishes ports, on 80 and 443', () => {
    for (const name of services) {
        if (name === 'caddy') continue;
        assert.doesNotMatch(service(name), /^ {4}ports:/m, `${name} publishes no port`);
    }
    assert.match(service('caddy'), /"80:80"/);
    assert.match(service('caddy'), /"443:443"/);
});

test('the suite issuer is Caddy inside the network, so apps reach it without leaving the machine', () => {
    assert.match(service('caddy'), /aliases: \["\$\{ID_DOMAIN\}"\]/);
    assert.match(service('identity'), /OIDC_ISSUER: https:\/\/\$\{ID_DOMAIN\}\/realms\/suite/);
    assert.match(service('pdi-mcp'), /PDI_SUITE_ISSUER: https:\/\/\$\{ID_DOMAIN\}\/realms\/suite/);
});

test('the Keycloak admin console is served for the SSH tunnel only', () => {
    assert.match(service('keycloak'), /KC_HOSTNAME_ADMIN: \$\{KEYCLOAK_ADMIN_URL:-http:\/\/localhost:8080\}/);
    assert.match(service('keycloak'), /KC_HOSTNAME: https:\/\/\$\{ID_DOMAIN\}/);
});

test('ShipScope: migrations once before web and worker, as a non-superuser role; the private key only for the worker', () => {
    assert.match(service('shipscope-migrate'), /command: \["node", "server\/scripts\/migrate\.js"\]/);
    for (const name of ['shipscope-web', 'shipscope-worker']) {
        assert.match(service(name), /shipscope-migrate:\n\s+condition: service_completed_successfully/, name);
    }
    assert.match(compose, /DATABASE_URL: postgres:\/\/shipscope_app:\$\{SHIPSCOPE_DB_PASSWORD\}@db:5432\/shipscope/);
    assert.match(service('shipscope-worker'), /env_file: \[env\/shipscope\.env, env\/shipscope-worker\.env\]/);
    for (const name of services.filter((n) => n !== 'shipscope-worker')) {
        assert.doesNotMatch(service(name), /shipscope-worker\.env/, `${name} never reads the private sealing key`);
    }
    assert.doesNotMatch(service('shipscope-migrate'), /env_file/, 'migrations need only the database');
});

test('pdi: receiver and MCP share the registry volume; MCP listens beyond loopback only with its public address', () => {
    for (const name of ['pdi-receiver', 'pdi-mcp']) assert.match(service(name), /pdi-registry:\/data\/registry/, name);
    assert.match(service('pdi-mcp'), /PDI_MCP_LISTEN: 0\.0\.0\.0/);
    assert.match(service('pdi-mcp'), /PDI_MCP_PUBLIC_URL: https:\/\/\$\{MCP_DOMAIN\}/);
});

test('each app reads only its own env file', () => {
    const own = { identity: 'identity', 'identity-admin': 'identity', 'shipscope-web': 'shipscope', 'pdi-receiver': 'pdi', 'pdi-mcp': 'pdi', channels: 'channels' };
    for (const [name, app] of Object.entries(own)) {
        const files = [...service(name).matchAll(/env\/([a-z-]+)\.env/g)].map((m) => m[1]);
        assert.deepStrictEqual(files, [app], name);
    }
});

test('Postgres gives every app its own non-superuser role; ShipScope\'s never bypasses Row-Level Security', () => {
    const init = fs.readFileSync(path.join(ROOT, 'postgres', 'init.sql'), 'utf8');
    for (const [role, db] of [['keycloak', 'keycloak'], ['identity', 'identity'], ['shipscope_app', 'shipscope']]) {
        assert.match(init, new RegExp(`CREATE ROLE ${role} LOGIN NOSUPERUSER`), role);
        assert.match(init, new RegExp(`CREATE DATABASE ${db} OWNER ${role};`), db);
    }
    assert.match(init, /CREATE ROLE shipscope_app LOGIN NOSUPERUSER NOBYPASSRLS/);
    assert.doesNotMatch(init, /PASSWORD '[^:]/, 'passwords come from the environment');
});

test('every env file a service reads has a template, and secrets are never committed', () => {
    for (const m of compose.matchAll(/env\/([a-z-]+)\.env/g)) {
        assert.ok(fs.existsSync(path.join(ROOT, 'env.example', `${m[1]}.env`)), `env.example/${m[1]}.env`);
    }
    const ignored = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n');
    for (const entry of ['.env', 'env/', 'backups/', 'agent-keys/']) assert.ok(ignored.includes(entry), entry);
    for (const file of fs.readdirSync(path.join(ROOT, 'env.example'))) {
        for (const line of fs.readFileSync(path.join(ROOT, 'env.example', file), 'utf8').split('\n')) {
            if (/^[A-Z_]*(SECRET|PASSWORD|TOKEN|PRIVATE_KEY)[A-Z_]*=./.test(line)) assert.fail(`${file}: a value in ${line.split('=')[0]}`);
        }
    }
});
