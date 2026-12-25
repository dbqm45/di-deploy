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
const services = [...compose.split(/^networks:/m)[0].matchAll(/^ {2}([a-z][a-z-]*):\n/gm)].map((m) => m[1]);

test('only Caddy publishes ports, on 80 and 443', () => {
    for (const name of services) {
        if (name === 'caddy') continue;
        assert.doesNotMatch(service(name), /^ {4}ports:/m, `${name} publishes no port`);
    }
    assert.match(service('caddy'), /"80:80"/);
    assert.match(service('caddy'), /"443:443"/);
});

test('the suite issuer is Caddy inside the network, so apps reach it without leaving the machine', () => {
    // Every public name is Caddy inside the network: apps call each other without leaving the machine.
    for (const d of ['ID', 'SHIPSCOPE', 'PDI', 'MCP', 'CHANNELS', 'DEFINITION', 'RELEASE_CONTROL', 'SPRINTDECK', 'QUALITY']) assert.match(service('caddy'), new RegExp(`aliases:[\\s\\S]*- "\\$\\{${d}_DOMAIN\\}"`), d);
    assert.match(service('identity'), /OIDC_ISSUER: https:\/\/\$\{ID_DOMAIN\}\/realms\/suite/);
    // DI Decision: signed /api/suite/* only on pdi's receiver, the page is the console; service accounts for the app
    // switcher (contract 0.38.0).
    assert.match(service('identity'), /APP_URL_DI_DECISION: https:\/\/\$\{PDI_DOMAIN\}\n/);
    assert.match(service('identity'), /PAGE_URL_DI_DECISION: https:\/\/\$\{DECIDE_DOMAIN\}\n/);
    assert.match(service('identity'), /OIDC_SERVICE_CLIENTS: di-channels,di-decision,di-release,di-definition,di-release-control,sprintdeck,di-quality\n/);
    // pdi takes PDI_SUITE_ISSUER, _ORGANIZATION and _CLIENT_SECRET only together: env/pdi.env holds the secret for all three.
    for (const name of ['pdi-receiver', 'pdi-mcp']) assert.match(service(name), /PDI_SUITE_ISSUER: https:\/\/\$\{ID_DOMAIN\}\/realms\/suite/, name);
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
    for (const name of ['pdi-receiver', 'pdi-mcp', 'pdi-console']) {
        assert.match(service(name), /pdi-registries:\/data\/registries/, name);
        assert.doesNotMatch(service(name), /PDI_REGISTRIES_PATH/, `${name}: further organizations stay off until pdi's step 7`);
    }
    assert.match(service('pdi-mcp'), /PDI_MCP_LISTEN: 0\.0\.0\.0/);
    assert.match(service('pdi-mcp'), /PDI_MCP_PUBLIC_URL: https:\/\/\$\{MCP_DOMAIN\}/);
    assert.match(service('pdi-mcp'), /PDI_SERVICE_CLIENTS: di-definition/, 'only DI Definition reads decisions as a service');
});

test('pdi console: the registry volume, its public address and the suite sign-in', () => {
    const console = service('pdi-console');
    assert.match(console, /pdi-registry:\/data\/registry/);
    assert.match(console, /command: \["pdi-console"\]/);
    assert.match(console, /PDI_CONSOLE_PUBLIC_URL: https:\/\/\$\{DECIDE_DOMAIN\}/);
    assert.match(console, /PDI_SUITE_ISSUER: https:\/\/\$\{ID_DOMAIN\}\/realms\/suite/);
    assert.match(console, /PDI_SUITE_HOME_URL: https:\/\/\$\{ID_DOMAIN\}\/admin\n/, 'the app switcher leads to the Admin Console');
    assert.doesNotMatch(console, /ports:/, 'only Caddy publishes ports');
});

test('pdi hints by meaning: MCP and the console turn the model on and keep it in a volume', () => {
    for (const name of ['pdi-mcp', 'pdi-console']) {
        assert.match(service(name), /PDI_SEMANTIC: "1"/, name);
        assert.match(service(name), /pdi-models:\/data\/models/, name);
    }
    assert.doesNotMatch(service('pdi-receiver'), /PDI_SEMANTIC/, 'the receiver gives no hints');
});

test('channels: its delivery marks live in a volume, so a restart does not send a retried message twice', () => {
    assert.match(service('channels'), /channels-data:\/data/, 'channels keeps its delivery marks over restarts');
    assert.match(service('channels'), /DI_CHANNELS_STATE_DIR: \/data/);
});

test('each app reads only its own env file', () => {
    const own = { identity: 'identity', 'identity-admin': 'identity', 'shipscope-web': 'shipscope', 'pdi-receiver': 'pdi', 'pdi-mcp': 'pdi', 'pdi-console': 'pdi', channels: 'channels', definition: 'definition', 'release-control-api': 'release-control', sprintdeck: 'sprintdeck', quality: 'quality', 'model-gateway': 'model-gateway' };
    for (const [name, app] of Object.entries(own)) {
        const files = [...service(name).matchAll(/env\/([a-z-]+)\.env/g)].map((m) => m[1]);
        assert.deepStrictEqual(files, [app], name);
    }
});

test('Postgres gives every app its own non-superuser role; ShipScope\'s never bypasses Row-Level Security', () => {
    const init = fs.readFileSync(path.join(ROOT, 'postgres', 'init.sql'), 'utf8');
    // Idempotent (scripts/db-init.sh runs it on a running database): every role without superuser or BYPASSRLS.
    assert.match(init, /format\('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L', role, password\)/);
    assert.match(init, /WHERE NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = wanted\.role\)\n\\gexec/);
    assert.match(init, /WHERE NOT EXISTS \(SELECT 1 FROM pg_database WHERE datname = wanted\.db\)\n\\gexec/);
    for (const [role, db] of [['keycloak', 'keycloak'], ['identity', 'identity'], ['shipscope_app', 'shipscope'], ['definition', 'definition'], ['release_control', 'release_control'], ['quality', 'quality']]) {
        assert.match(init, new RegExp(`\\('${role}', :'\\w+_password'\\)`), role);
        assert.match(init, new RegExp(`\\('${db}', '${role}'\\)`), db);
        if (role === 'keycloak') assert.match(service('keycloak'), /KC_DB_USERNAME: keycloak/);
        else assert.match(compose, new RegExp(`postgres://${role}:\\$\\{[A-Z_]+_DB_PASSWORD\\}@db:5432/${db}`), `${db}: the app connects as ${role}`);
    }
    assert.doesNotMatch(init, /PASSWORD '/, 'passwords come from the environment');
    // A folder mount: a single-file mount keeps the old file after git pull replaces it.
    assert.match(service('db'), /- \.\/postgres:\/docker-entrypoint-initdb\.d:ro/);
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

test('DI Quality reads stories from DI Definition at its public address', () => {
    assert.match(service('quality'), /DEFINITION_URL: https:\/\/\$\{DEFINITION_DOMAIN\}\n/);
});

test('DI Quality takes runs from a person signed in with qa login', () => {
    assert.match(service('quality'), /OIDC_AUTHORIZED_PARTIES: di-quality-cli\n/);
});

test('DI Definition and DI Release Control: their own databases, behind Caddy as their only proxy', () => {
    assert.match(service('definition'), /CI_TRUST_PROXY: "1"/);
    assert.match(service('definition'), /CI_ALLOWED_HOSTS: \$\{DEFINITION_DOMAIN\}/);
    assert.match(service('definition'), /CI_AUTH_MODE: accounts/);
    assert.match(service('release-control-migrate'), /SEED_DEMO_DATA: "false"/, 'no demo data on a server');
    for (const name of ['release-control-api', 'release-control-web']) {
        assert.match(service(name), /release-control-migrate|release-control-api/, name);
    }
    assert.match(service('release-control-api'), /aliases: \[api\]/, 'the dashboard nginx resolves api at start');
    assert.match(service('release-control-api'), /TRUST_PROXY: uniquelocal/);
});

test('every app image comes from ghcr.io/dbqm45 with a tag from .env (latest by default, pinned in the template) and can also be built', () => {
    const apps = ['keycloak', 'identity', 'shipscope-migrate', 'pdi-receiver', 'channels', 'definition', 'release-control-migrate', 'release-control-api', 'release-control-web', 'sprintdeck', 'quality'];
    for (const name of apps) {
        assert.match(service(name), /image: ghcr\.io\/dbqm45\/[a-z0-9_/-]+:\$\{[A-Z_]+_TAG:-latest\}/, name);
        assert.match(service(name), /build:/, `${name}: docker compose build still works from SRC`);
    }
    for (const name of ['identity-admin', 'shipscope-web', 'shipscope-worker', 'pdi-mcp']) {
        assert.match(service(name), /image: ghcr\.io\/dbqm45\//, `${name} runs the same image as its sibling`);
    }
    const example = fs.readFileSync(path.join(ROOT, 'env.example', 'root.env'), 'utf8');
    // The template pins a version or a full commit, never latest: a server runs what suite.yaml names.
    for (const m of compose.matchAll(/\$\{([A-Z_]+_TAG):-latest\}/g)) {
        assert.match(example, new RegExp(`^${m[1]}=(\\d+\\.\\d+\\.\\d+|sha-[0-9a-f]{40})$`, 'm'), m[1]);
    }
});

test('the model gateway: off by default, Envoy pinned by digest, its key only in its own env file', () => {
    const gateway = service('model-gateway');
    assert.match(gateway, /profiles: \[model-gateway\]/, 'runs only with COMPOSE_PROFILES=model-gateway');
    assert.match(gateway, /image: envoyproxy\/envoy:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}\n/);
    assert.match(gateway, /env_file: env\/model-gateway\.env\n/);
    assert.match(gateway, /- \.\/model-gateway:\/etc\/model-gateway:ro/);
    for (const name of services.filter((n) => n !== 'model-gateway')) {
        assert.doesNotMatch(service(name), /model-gateway\.env/, `${name} never reads the provider key`);
    }
    const envoy = fs.readFileSync(path.join(ROOT, 'model-gateway', 'envoy.yaml'), 'utf8');
    // Only the organization's own audience (step 8g of di-identity's model plan), never the shared one.
    assert.match(envoy, /audiences: \[di-model-gateway:@SUITE_ORGANIZATION@\]/);
    assert.doesNotMatch(envoy.replace(/^\s*#.*$/gm, ''), /di-model-gateway[^:]/);
    assert.match(envoy, /forward: false/, 'the suite token goes no further than the gateway');
    for (const azp of ['di-definition-model', 'di-channels-model', 'di-quality-model', 'di-decision-model']) assert.match(envoy, new RegExp(`exact: ${azp} `), azp);
    assert.match(envoy, /match: \{ path: \/v1\/models, headers: \[\{ name: ":method", string_match: \{ exact: GET \} \}\] \}/);
    assert.match(envoy, /match: \{ path: \/v1\/messages, headers: \[\{ name: ":method", string_match: \{ exact: POST \} \}\] \}/);
    assert.match(envoy, /match: \{ prefix: "\/" \}\n\s+direct_response: \{ status: 404 \}/);
    assert.doesNotMatch(envoy, /sk-ant-/, 'no key in the repository');
    const start = fs.readFileSync(path.join(ROOT, 'model-gateway', 'start.sh'), 'utf8');
    assert.match(start, /ENVIRON\["ANTHROPIC_API_KEY"\]/, 'the key never goes on a command line');
    assert.doesNotMatch(start, /echo[^\n]*ANTHROPIC_API_KEY/, 'the key is never printed');
});

test('Sprintdeck offers only rooms of an organization on the suite server', () => {
    assert.match(service('sprintdeck'), /^ {6}SPRINTDECK_ANONYMOUS_ROOMS: "0"$/m);
});
