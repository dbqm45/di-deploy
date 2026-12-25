// scripts/init.sh on a fresh copy of the repository, with a `docker` that always fails (no images yet): the files
// it creates, the secrets it fills, the secrets two apps share, the addresses it links once the domains are real,
// and that a second run changes nothing.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(ROOT, 'tests', '.tmp-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

for (const entry of ['scripts', 'env.example']) fs.cpSync(path.join(ROOT, entry), path.join(TMP, entry), { recursive: true });
fs.mkdirSync(path.join(TMP, 'bin'));
fs.writeFileSync(path.join(TMP, 'bin', 'docker'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

const run = () => execFileSync('sh', ['scripts/init.sh'], { cwd: TMP, env: { ...process.env, PATH: `${path.join(TMP, 'bin')}:${process.env.PATH}` } }).toString();
const read = (file) => Object.fromEntries(fs.readFileSync(path.join(TMP, file), 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

test('first run: every file, random secrets, shared secrets equal at both ends, no links with example domains', () => {
    const out = run();
    for (const app of ['identity', 'shipscope', 'shipscope-worker', 'pdi', 'channels', 'definition', 'release-control', 'sprintdeck', 'quality']) {
        assert.ok(fs.existsSync(path.join(TMP, 'env', `${app}.env`)), app);
        assert.strictEqual(fs.statSync(path.join(TMP, 'env', `${app}.env`)).mode & 0o077, 0, `env/${app}.env is private`);
    }
    const root = read('.env');
    for (const key of ['POSTGRES_PASSWORD', 'KEYCLOAK_DB_PASSWORD', 'IDENTITY_DB_PASSWORD', 'SHIPSCOPE_DB_PASSWORD', 'DEFINITION_DB_PASSWORD', 'RELEASE_CONTROL_DB_PASSWORD', 'KEYCLOAK_ADMIN_PASSWORD']) {
        assert.match(root[key], /^[0-9a-f]{48}$/, key);
    }
    const [pdi, channels, definition] = [read('env/pdi.env'), read('env/channels.env'), read('env/definition.env')];
    assert.match(pdi.PDI_CHANNELS_SIGNING_SECRET, /^[0-9a-f]{64}$/);
    assert.strictEqual(channels.PDI_CHANNELS_SIGNING_SECRET, pdi.PDI_CHANNELS_SIGNING_SECRET);
    assert.strictEqual(definition.PDI_SIGNING_SECRET, pdi.PDI_CI_FOR_SDLC_SIGNING_SECRET);
    assert.strictEqual(definition.CI_CHANNELS_SIGNING_SECRET, channels.CI_CHANNELS_SIGNING_SECRET);
    assert.match(pdi.PDI_SPRINTDECK_SECRET, /^[0-9a-f]{64}$/, 'the Sprintdeck room pair');
    assert.strictEqual(read('env/sprintdeck.env').PDI_SPRINTDECK_SECRET, pdi.PDI_SPRINTDECK_SECRET);
    assert.strictEqual(pdi.PDI_SPRINTDECK_URL, '', 'no room before the domain is real');
    const sprintdeckOrg = read('env/sprintdeck.env').SPRINTDECK_ORG_SECRET;
    assert.match(sprintdeckOrg, /^[0-9a-f]{64}$/, "Sprintdeck's organization secret, generated here");
    assert.notStrictEqual(sprintdeckOrg, pdi.PDI_SPRINTDECK_SECRET, 'never the room secret');
    assert.match(out, /SPRINTDECK_ORG_SECRET → Sprintdeck's Supabase Vault, with scripts\/sprintdeck-vault\.sh/);
    assert.doesNotMatch(out, new RegExp(sprintdeckOrg), 'the secret itself is never printed');
    const identityEnv = read('env/identity.env');
    assert.match(identityEnv.CONNECTIONS_SECRET_DI_RELEASE, /^[0-9a-f]{64}$/);
    assert.strictEqual(read('env/shipscope.env').SUITE_CONNECTIONS_SECRET, identityEnv.CONNECTIONS_SECRET_DI_RELEASE);
    assert.strictEqual(definition.CI_SUITE_CONNECTIONS_SECRET, identityEnv.CONNECTIONS_SECRET_DI_DEFINITION);
    assert.notStrictEqual(identityEnv.CONNECTIONS_SECRET_DI_RELEASE, identityEnv.CONNECTIONS_SECRET_DI_DEFINITION, 'one secret per pair');
    assert.strictEqual(read('env/pdi.env').PDI_SUITE_CONNECTIONS_SECRET, identityEnv.CONNECTIONS_SECRET_DI_DECISION);
    assert.strictEqual(read('env/channels.env').SUITE_CONNECTIONS_SECRET, identityEnv.CONNECTIONS_SECRET_DI_CHANNELS);
    assert.match(pdi.PDI_SUITE_ADMIN_SECRET, /^[0-9a-f]{64}$/, 'the operating model pair (AC3)');
    assert.strictEqual(identityEnv.OPERATING_MODEL_SECRET_DI_DECISION, pdi.PDI_SUITE_ADMIN_SECRET);
    // The AI model page's pair (AN14): its own secret, never the connections one.
    assert.match(identityEnv.MODEL_SECRET_DI_DEFINITION, /^[0-9a-f]{64}$/);
    assert.strictEqual(definition.CI_SUITE_MODEL_SECRET, identityEnv.MODEL_SECRET_DI_DEFINITION);
    assert.notStrictEqual(definition.CI_SUITE_MODEL_SECRET, definition.CI_SUITE_CONNECTIONS_SECRET, 'never the connections secret');
    assert.notStrictEqual(pdi.PDI_SUITE_ADMIN_SECRET, pdi.PDI_SUITE_CONNECTIONS_SECRET, 'never the connections secret');
    assert.match(channels.SUITE_ADMIN_SECRET, /^[0-9a-f]{64}$/, 'the channels settings pair (AC4)');
    assert.strictEqual(identityEnv.CHANNELS_ADMIN_SECRET_DI_CHANNELS, channels.SUITE_ADMIN_SECRET);
    assert.notStrictEqual(channels.SUITE_ADMIN_SECRET, channels.SUITE_CONNECTIONS_SECRET, 'never the connections secret');
    assert.strictEqual(channels.DI_CHANNELS_APPROVER, undefined, 'the approver is set in the console now');
    assert.strictEqual(new Set(['RELEASE', 'DEFINITION', 'DECISION', 'CHANNELS'].map((a) => identityEnv[`CONNECTIONS_SECRET_DI_${a}`])).size, 4, 'one secret per pair');
    assert.match(pdi.PDI_DI_QUALITY_SIGNING_SECRET, /^[0-9a-f]{64}$/, 'the DI Quality sender secret, generated here');
    assert.match(out, /PDI_DI_QUALITY_SIGNING_SECRET → the CI that runs DI Quality/);
    assert.doesNotMatch(out, new RegExp(pdi.PDI_DI_QUALITY_SIGNING_SECRET), 'the secret itself is never printed');
    assert.match(pdi.PDI_TF_SIGNING_SECRET, /^[0-9a-f]{64}$/, "tf's sender secret, generated here");
    assert.notStrictEqual(pdi.PDI_TF_SIGNING_SECRET, pdi.PDI_DI_QUALITY_SIGNING_SECRET, 'one secret per sender');
    assert.match(out, /PDI_TF_SIGNING_SECRET → the repository running tf's phases/);
    assert.doesNotMatch(out, new RegExp(pdi.PDI_TF_SIGNING_SECRET), 'the secret itself is never printed');
    assert.match(pdi.PDI_CONNECTIONS_KEY, /^[A-Za-z0-9+/]{43}=$/, "DI Decision's key for further organizations' connections");
    assert.doesNotMatch(out, new RegExp(pdi.PDI_CONNECTIONS_KEY.replace(/[+/=]/g, '\\$&')), 'the key itself is never printed');
    assert.match(out, /PDI_CONNECTIONS_KEY → a safe place apart from the backups/);
    assert.match(read('env/shipscope.env').TOKEN_ENCRYPTION_KEY, /^[A-Za-z0-9+/]{43}=$/);
    assert.match(channels.DI_CHANNELS_TOKEN_KEY, /^[A-Za-z0-9+/]{43}=$/, "DI Channels' sealing key for Slack workspaces");
    assert.doesNotMatch(out, new RegExp(channels.DI_CHANNELS_TOKEN_KEY.replace(/[+/=]/g, '\\$&')), 'the key itself is never printed');
    const qualityKey = read('env/quality.env').QUALITY_TOKEN_KEY;
    assert.match(qualityKey, /^[A-Za-z0-9+/]{43}=$/, "DI Quality's sealing key for organizations' criteria tokens");
    assert.notStrictEqual(qualityKey, channels.DI_CHANNELS_TOKEN_KEY);
    assert.doesNotMatch(out, new RegExp(qualityKey.replace(/[+/=]/g, '\\$&')), 'the key itself is never printed');
    assert.match(out, /ShipScope sealing keys: build the images first/);
    assert.doesNotMatch(out, /^Linked:/m, 'no links while the domains are example.com');
    assert.strictEqual(pdi.PDI_CHANNELS_URL, '');
    assert.match(out, /\.env: ID_DOMAIN/);
});

test('with real domains: the addresses between apps and the sign-in redirects; a run after that changes nothing', () => {
    const file = path.join(TMP, '.env');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/example\.com/g, 'acme.dev'));
    const out = run();
    assert.match(out, /^Linked:/m);
    assert.strictEqual(read('env/pdi.env').PDI_CHANNELS_URL, 'https://channels.acme.dev');
    assert.strictEqual(read('env/pdi.env').PDI_CI_FOR_SDLC_URL, 'https://definition.acme.dev');
    assert.strictEqual(read('env/definition.env').PDI_EVENTS_URL, 'https://pdi.acme.dev');
    assert.strictEqual(read('env/channels.env').DI_DEFINITION_URL, 'https://definition.acme.dev');
    const identity = read('env/identity.env');
    assert.strictEqual(identity.REDIRECT_DI_RELEASE, 'https://shipscope.acme.dev/*');
    assert.strictEqual(identity.REDIRECT_DI_DEFINITION, 'https://definition.acme.dev/*');
    assert.strictEqual(identity.REDIRECT_DI_RELEASE_CONTROL, 'https://control.acme.dev/*');
    assert.strictEqual(identity.REDIRECT_DI_ADMIN, 'https://id.acme.dev/*');
    assert.strictEqual(identity.APP_URL_DI_RELEASE, 'https://shipscope.acme.dev');
    assert.strictEqual(identity.APP_URL_DI_RELEASE_CONTROL, 'https://control.acme.dev');
    assert.strictEqual(identity.APP_URL_DI_DEFINITION, 'https://definition.acme.dev');
    assert.strictEqual(identity.REDIRECT_DI_DECISION, 'https://decide.acme.dev/callback');
    assert.strictEqual(identity.APP_URL_DI_DECISION, undefined); // compose.yaml sets both of DI Decision's addresses
    assert.strictEqual(read('env/pdi.env').PDI_CONSOLE_URL, 'https://decide.acme.dev');
    assert.strictEqual(identity.APP_URL_DI_CHANNELS, `https://${read('.env').CHANNELS_DOMAIN}`);
    assert.strictEqual(identity.APP_URL_SPRINTDECK, 'https://sprintdeck.acme.dev');
    assert.strictEqual(identity.REDIRECT_SPRINTDECK, 'https://sprintdeck.acme.dev/auth/suite/callback');
    assert.strictEqual(read('env/pdi.env').PDI_SPRINTDECK_URL, 'https://sprintdeck.acme.dev');
    assert.strictEqual(identity.APP_URL_DI_QUALITY, 'https://quality.acme.dev');
    assert.strictEqual(identity.REDIRECT_DI_QUALITY, 'https://quality.acme.dev/callback');
    assert.strictEqual(read('env/channels.env').DI_CHANNELS_PUBLIC_URL, '', 'no Slack OAuth address without the client id and secret');

    const before = Object.fromEntries(fs.readdirSync(path.join(TMP, 'env')).map((f) => [f, fs.readFileSync(path.join(TMP, 'env', f), 'utf8')]));
    const rootBefore = fs.readFileSync(file, 'utf8');
    const again = run();
    assert.doesNotMatch(again, /^  [A-Z][A-Z0-9_]+$/m, 'nothing generated or linked the second time');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), rootBefore);
    for (const [f, text] of Object.entries(before)) assert.strictEqual(fs.readFileSync(path.join(TMP, 'env', f), 'utf8'), text, f);
});

test("DI Channels' Slack OAuth address only once both the client id and the secret are set; never a value replaced", () => {
    const file = path.join(TMP, 'env', 'channels.env');
    const set = (key, value) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`));
    const key = read('env/channels.env').DI_CHANNELS_TOKEN_KEY;
    set('SLACK_CLIENT_ID', '1234567890.1234567890');
    run();
    assert.strictEqual(read('env/channels.env').DI_CHANNELS_PUBLIC_URL, '', 'the id alone would stop DI Channels from starting');
    set('SLACK_CLIENT_SECRET', 'slack-client-secret');
    const out = run();
    const channels = read('env/channels.env');
    assert.strictEqual(channels.DI_CHANNELS_PUBLIC_URL, `https://${read('.env').CHANNELS_DOMAIN}`);
    assert.strictEqual(channels.DI_CHANNELS_TOKEN_KEY, key, 'the sealing key never changes');
    assert.doesNotMatch(out, /slack-client-secret/, 'the secret is never printed');
});
