// scripts/sprintdeck-vault.sh on a fresh copy of the scripts, with a `docker` that stands in for psql in the postgres
// image: it answers what the database would (created, same, different) and records what it was given, so the tests
// check that the secret and the connection string reach psql only through the environment, never on a command line
// or in the SQL, and that a Vault secret with another value is reported, not replaced.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(ROOT, 'tests', '.tmp-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const SECRET = 'a1'.repeat(32);
const URL = 'postgresql://postgres.ref:db-password-1@pooler.example.com:5432/postgres';
fs.cpSync(path.join(ROOT, 'scripts'), path.join(TMP, 'scripts'), { recursive: true });
fs.mkdirSync(path.join(TMP, 'bin'));
fs.mkdirSync(path.join(TMP, 'env'));
fs.writeFileSync(path.join(TMP, 'bin', 'docker'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" > args.log',
    'cat > stdin.log',
    'printf "%s %s\\n" "$SPRINTDECK_ORG_SECRET" "$SPRINTDECK_DATABASE_URL" > env.log',
    'echo "$FAKE_STATE"',
].join('\n') + '\n', { mode: 0o755 });

const run = (env = {}, input = '') => {
    const r = spawnSync('sh', ['scripts/sprintdeck-vault.sh'], { cwd: TMP, input, env: { PATH: `${path.join(TMP, 'bin')}:${process.env.PATH}`, ...env } });
    return { status: r.status, out: r.stdout.toString(), err: r.stderr.toString() };
};
const log = (name) => fs.readFileSync(path.join(TMP, name), 'utf8');

test('without SPRINTDECK_ORG_SECRET it stops before asking anything', () => {
    fs.writeFileSync(path.join(TMP, 'env', 'sprintdeck.env'), 'SPRINTDECK_ORG_SECRET=\n');
    const r = run({ SPRINTDECK_DATABASE_URL: URL, FAKE_STATE: 'created' });
    assert.strictEqual(r.status, 1);
    assert.match(r.err, /run scripts\/init\.sh first/);
});

test('stores the secret through the environment only, and says so without printing it', () => {
    fs.writeFileSync(path.join(TMP, 'env', 'sprintdeck.env'), `SUITE_ORGANIZATION=acme\nSPRINTDECK_ORG_SECRET=${SECRET}\n`);
    const r = run({ SPRINTDECK_DATABASE_URL: URL, FAKE_STATE: 'created' });
    assert.strictEqual(r.status, 0, r.err);
    assert.strictEqual(r.out, 'sprintdeck_org_secret: stored in the Vault\n');
    assert.strictEqual(log('env.log'), `${SECRET} ${URL}\n`, 'psql gets both from its environment');
    const args = log('args.log');
    assert.match(args, /^run --rm -i -e SPRINTDECK_DATABASE_URL -e SPRINTDECK_ORG_SECRET postgres:16-alpine sh -c /);
    for (const text of [args, log('stdin.log'), r.out, r.err]) {
        assert.ok(!text.includes(SECRET), 'never the secret');
        assert.ok(!text.includes('db-password-1'), 'never the connection string');
    }
    assert.match(log('stdin.log'), /^\\getenv v SPRINTDECK_ORG_SECRET$/m);
    assert.match(log('stdin.log'), /vault\.create_secret\(:'v', 'sprintdeck_org_secret'/);
});

test('the same value is left alone, another one is reported and never replaced', () => {
    assert.deepStrictEqual(run({ SPRINTDECK_DATABASE_URL: URL, FAKE_STATE: 'same' }), { status: 0, out: 'sprintdeck_org_secret: already in the Vault with this value\n', err: '' });
    const different = run({ SPRINTDECK_DATABASE_URL: URL, FAKE_STATE: 'different' });
    assert.strictEqual(different.status, 3);
    assert.match(different.err, /holds another value; left as it is/);
    assert.doesNotMatch(log('stdin.log'), /update|delete|vault\.update_secret/i, 'the SQL can only create');
    assert.strictEqual(run({ SPRINTDECK_DATABASE_URL: URL, FAKE_STATE: '' }).status, 1);
});

test('asks for the connection string when it is not in the environment, and refuses an empty one', () => {
    const asked = run({ FAKE_STATE: 'same' }, `${URL}\n`);
    assert.strictEqual(asked.status, 0, asked.err);
    assert.match(asked.err, /connection string \(not shown\)/);
    assert.ok(!asked.err.includes('db-password-1'));
    assert.strictEqual(log('env.log'), `${SECRET} ${URL}\n`);
    const empty = run({ FAKE_STATE: 'same' }, '');
    assert.strictEqual(empty.status, 1);
    assert.match(empty.err, /no connection string given/);
});
