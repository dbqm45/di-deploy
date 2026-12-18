// scripts/suite-secrets.sh on a fresh copy of the repository, with a `docker` that stands in for di-identity's
// `secrets` command (it writes the client secrets Keycloak would have into env/identity.env): what each app gets,
// DI Channels' AI model pair only together with the organization, and that a second run changes nothing.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(ROOT, 'tests', '.tmp-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const CLIENTS = ['DI_RELEASE', 'DI_CHANNELS', 'DI_CHANNELS_MODEL', 'DI_DECISION', 'DI_DECISION_MODEL', 'DI_QUALITY', 'DI_QUALITY_MODEL', 'DI_DEFINITION', 'DI_DEFINITION_MODEL', 'DI_RELEASE_CONTROL', 'SPRINTDECK'];

fs.cpSync(path.join(ROOT, 'scripts'), path.join(TMP, 'scripts'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'bin'));
// The real call mounts ./env at /out; the stand-in writes straight to ./env/identity.env, once per variable.
const fake = CLIENTS.map((c) => `grep -q '^SUITE_CLIENT_SECRET_${c}=' env/identity.env || echo 'SUITE_CLIENT_SECRET_${c}=secret-of-${c.toLowerCase()}' >> env/identity.env`).join('\n');
fs.writeFileSync(path.join(TMP, 'bin', 'docker'), `#!/bin/sh\n${fake}\n`, { mode: 0o755 });

const run = () => execFileSync('sh', ['scripts/suite-secrets.sh'], { cwd: TMP, env: { ...process.env, PATH: `${path.join(TMP, 'bin')}:${process.env.PATH}` } }).toString();
const read = (file) => Object.fromEntries(fs.readFileSync(path.join(TMP, file), 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const write = (file, text) => fs.writeFileSync(path.join(TMP, file), text, { mode: 0o600 });

fs.mkdirSync(path.join(TMP, 'env'));
for (const app of ['identity', 'shipscope', 'pdi', 'definition', 'release-control', 'sprintdeck', 'quality']) write(`env/${app}.env`, '');
write('env/channels.env', `SUITE_CONNECTIONS_SECRET=${'c'.repeat(64)}\nSUITE_ADMIN_SECRET=${'a'.repeat(64)}\nSUITE_MODEL_SECRET=\n`);

test('without an organization: the suite link for DI Channels, but not its AI model pair', () => {
    write('.env', 'ID_DOMAIN=id.acme.dev\nMCP_DOMAIN=mcp.acme.dev\nSUITE_ORGANIZATION=\n');
    const out = run();
    const channels = read('env/channels.env');
    assert.strictEqual(channels.SUITE_ISSUER, 'https://id.acme.dev/realms/suite');
    assert.strictEqual(channels.SUITE_CLIENT_SECRET, 'secret-of-di_channels');
    assert.strictEqual(channels.DI_IDENTITY_URL, 'https://id.acme.dev');
    // DI Channels refuses SUITE_MODEL_SECRET without SUITE_ORGANIZATION: it would not start.
    assert.strictEqual(channels.SUITE_MODEL_SECRET, '');
    assert.strictEqual(channels.SUITE_MODEL_CLIENT_SECRET, undefined);
    assert.strictEqual(read('env/identity.env').MODEL_SECRET_DI_CHANNELS, undefined);
    assert.match(out, /DI Channels' AI model/);
    // DI Quality reads the organization from each request: its model client needs no SUITE_ORGANIZATION.
    const quality = read('env/quality.env');
    assert.strictEqual(quality.OIDC_CLIENT_SECRET, 'secret-of-di_quality');
    assert.strictEqual(quality.SUITE_MODEL_CLIENT_SECRET, 'secret-of-di_quality_model');
    // DI Decision's receiver too: its organization comes from compose.yaml.
    assert.strictEqual(read('env/pdi.env').PDI_SUITE_MODEL_CLIENT_SECRET, 'secret-of-di_decision_model');
});

test('with the organization: the AI model pair equal at both ends and the model client, then a run changes nothing', () => {
    write('.env', 'ID_DOMAIN=id.acme.dev\nMCP_DOMAIN=mcp.acme.dev\nSUITE_ORGANIZATION=acme\n');
    const out = run();
    const [identity, channels, definition] = [read('env/identity.env'), read('env/channels.env'), read('env/definition.env')];
    assert.match(channels.SUITE_MODEL_SECRET, /^[0-9a-f]{64}$/);
    assert.strictEqual(identity.MODEL_SECRET_DI_CHANNELS, channels.SUITE_MODEL_SECRET);
    assert.notStrictEqual(channels.SUITE_MODEL_SECRET, channels.SUITE_CONNECTIONS_SECRET, 'never the connections secret');
    assert.notStrictEqual(channels.SUITE_MODEL_SECRET, channels.SUITE_ADMIN_SECRET, 'never the admin secret');
    assert.strictEqual(channels.SUITE_MODEL_CLIENT_SECRET, 'secret-of-di_channels_model');
    assert.strictEqual(definition.CI_SUITE_MODEL_CLIENT_SECRET, 'secret-of-di_definition_model');
    assert.doesNotMatch(out, new RegExp(channels.SUITE_MODEL_SECRET), 'the secret itself is never printed');
    for (const file of ['identity', 'channels']) assert.strictEqual(fs.statSync(path.join(TMP, 'env', `${file}.env`)).mode & 0o077, 0, `env/${file}.env stays private`);

    const before = Object.fromEntries(fs.readdirSync(path.join(TMP, 'env')).map((f) => [f, fs.readFileSync(path.join(TMP, 'env', f), 'utf8')]));
    const again = run();
    assert.doesNotMatch(again, /^  [A-Z][A-Z0-9_]+$/m, 'nothing handed over the second time');
    for (const [f, text] of Object.entries(before)) assert.strictEqual(fs.readFileSync(path.join(TMP, 'env', f), 'utf8'), text, f);
});

test('an AI model secret already on the DI Identity side is kept and handed to DI Channels', () => {
    const value = 'f'.repeat(64);
    write('env/channels.env', `SUITE_CONNECTIONS_SECRET=${'c'.repeat(64)}\nSUITE_ADMIN_SECRET=${'a'.repeat(64)}\n`);
    const identity = fs.readFileSync(path.join(TMP, 'env', 'identity.env'), 'utf8').replace(/^MODEL_SECRET_DI_CHANNELS=.*$/m, `MODEL_SECRET_DI_CHANNELS=${value}`);
    write('env/identity.env', identity);
    run();
    assert.strictEqual(read('env/channels.env').SUITE_MODEL_SECRET, value);
    assert.strictEqual(read('env/identity.env').MODEL_SECRET_DI_CHANNELS, value);
});
