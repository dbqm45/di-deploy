// scripts/backup.sh run with sh against fake docker and rsync on PATH: where its settings come from (the environment
// first, else .env, else the defaults) and that a backup without BACKUP_REMOTE stays on the machine.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(ROOT, 'tests', '.tmp-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const BIN = path.join(TMP, 'bin');
fs.mkdirSync(BIN);
const fake = (name, body) => fs.writeFileSync(path.join(BIN, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
// docker compose exec …: a dump or a tar is some bytes. rsync: its arguments logged to $FAKE/rsync.log.
fake('docker', 'echo data');
fake('rsync', 'printf "%s\\n" "$*" >> "$FAKE/rsync.log"');

let n = 0;
/** A fresh deploy folder (backup.sh, lib.sh, a .env with the given lines) and its fake state. */
function setup(envLines = []) {
    const dir = path.join(TMP, `d${++n}`);
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    for (const f of ['backup.sh', 'lib.sh']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'scripts', f));
    fs.writeFileSync(path.join(dir, '.env'), ['ID_DOMAIN=id.suite.test', ...envLines].join('\n') + '\n');
    const f = path.join(dir, 'fake');
    fs.mkdirSync(f);
    return { dir, f };
}
const run = ({ dir, f }, env = {}) =>
    spawnSync('sh', ['scripts/backup.sh'], { cwd: dir, encoding: 'utf8', env: { PATH: `${BIN}:${process.env.PATH}`, FAKE: f, ...env } });
const rsyncLog = ({ f }) => (fs.existsSync(path.join(f, 'rsync.log')) ? fs.readFileSync(path.join(f, 'rsync.log'), 'utf8') : '');

test('without BACKUP_REMOTE the backup stays on the machine', () => {
    const s = setup(['BACKUP_REMOTE=']);
    const r = run(s);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /backup: backups\/\d{4}-\d\d-\d\dT\d{4}Z/);
    assert.doesNotMatch(r.stdout, /copied to/);
    assert.strictEqual(rsyncLog(s), '');
    const [folder] = fs.readdirSync(path.join(s.dir, 'backups'));
    for (const file of ['keycloak.dump', 'identity.dump', 'shipscope.dump', 'definition.dump', 'release_control.dump', 'quality.dump', 'pdi-registry.tar', 'pdi-registries.tar']) {
        assert.ok(fs.statSync(path.join(s.dir, 'backups', folder, file)).size > 0, file);
    }
});

test('BACKUP_REMOTE and BACKUP_DIR are read from .env, as cron runs the script without them', () => {
    const s = setup(['BACKUP_REMOTE=storagebox:di-suite', 'BACKUP_DIR=copies']);
    const r = run(s);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /backup: copied to storagebox:di-suite/);
    assert.strictEqual(rsyncLog(s), '-a --delete copies/ storagebox:di-suite/\n');
    assert.ok(fs.existsSync(path.join(s.dir, 'copies')));
});

test('a value in the environment wins over .env', () => {
    const s = setup(['BACKUP_REMOTE=storagebox:di-suite']);
    const r = run(s, { BACKUP_REMOTE: 'other:elsewhere' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(rsyncLog(s), '-a --delete backups/ other:elsewhere/\n');
});
