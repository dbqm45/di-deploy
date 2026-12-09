// scripts/deploy.sh run with sh in a real git clone of a local "origin", with fake docker and a fake smoke.sh: what it
// accepts as the commit (the forced command's only input), the fast-forward, the *_TAG lines it takes from the
// template, and the smoke retries. Also the Deploy workflow's shape.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(ROOT, 'tests', '.tmp-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const BIN = path.join(TMP, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE/docker.log"\n', { mode: 0o755 });

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).trim();
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, mode ? { mode } : undefined); };

let n = 0;
/**
 * An origin with two commits on main (the second moves SHIPSCOPE_TAG), and a clone of the first: the server.
 * smoke.sh fails until it has been called `smokePasses` times (never when 0).
 */
function setup({ smokePasses = 1 } = {}) {
    const base = path.join(TMP, `s${++n}`);
    const origin = path.join(base, 'origin');
    const dir = path.join(base, 'server');
    const fake = path.join(base, 'fake');
    fs.mkdirSync(fake, { recursive: true });
    fs.mkdirSync(origin, { recursive: true });
    git(origin, 'init', '-q', '-b', 'main');
    for (const f of ['deploy.sh', 'lib.sh']) write(path.join(origin, 'scripts', f), fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8'), 0o755);
    write(path.join(origin, 'scripts', 'smoke.sh'),
        `#!/bin/sh\nc=$(cat "$FAKE/smoke.count" 2>/dev/null || echo 0); c=$((c+1)); echo $c > "$FAKE/smoke.count"\n` +
        `echo "smoke try $c"; [ ${smokePasses} -gt 0 ] && [ $c -ge ${smokePasses} ]\n`, 0o755);
    write(path.join(origin, '.gitignore'), '.env\n.deploy.lock\n');
    write(path.join(origin, 'env.example', 'root.env'), 'POSTGRES_PASSWORD=\nDI_IDENTITY_TAG=0.1.31\nSHIPSCOPE_TAG=0.2.84\n');
    git(origin, 'add', '-A'); git(origin, 'commit', '-q', '-m', 'first');
    const first = git(origin, 'rev-parse', 'HEAD');
    git(base, 'clone', '-q', origin, dir);
    write(path.join(origin, 'env.example', 'root.env'), 'POSTGRES_PASSWORD=\nDI_IDENTITY_TAG=0.1.31\nSHIPSCOPE_TAG=0.2.85\nPDI_TAG=sha-abc\n');
    git(origin, 'commit', '-q', '-am', 'second');
    const second = git(origin, 'rev-parse', 'HEAD');
    write(path.join(dir, '.env'), 'POSTGRES_PASSWORD=secret\nDI_IDENTITY_TAG=0.1.31\nSHIPSCOPE_TAG=0.2.84\n');
    return { dir, origin, fake, first, second };
}
const run = (s, input, env = {}) => spawnSync('sh', ['scripts/deploy.sh'], {
    cwd: s.dir, encoding: 'utf8',
    env: { PATH: `${BIN}:${process.env.PATH}`, FAKE: s.fake, HOME: process.env.HOME, ...GIT_ENV, SSH_ORIGINAL_COMMAND: input, DEPLOY_SMOKE_WAIT: '0', ...env },
});
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

test('only a full sha is accepted from the forced command, nothing runs otherwise', () => {
    const s = setup();
    for (const bad of ['', 'main', s.second.slice(0, 12), `${s.second};id`, s.second.toUpperCase(), `${s.second} x`]) {
        const r = run(s, bad);
        assert.strictEqual(r.status, 2, `${bad}: ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /expected a 40-character commit sha/);
    }
    assert.strictEqual(read(path.join(s.fake, 'docker.log')), '');
});

test('a commit that is not on main is refused', () => {
    const s = setup();
    git(s.origin, 'checkout', '-q', '-b', 'other');
    write(path.join(s.origin, 'x'), 'x'); git(s.origin, 'add', 'x'); git(s.origin, 'commit', '-q', '-m', 'other');
    const r = run(s, git(s.origin, 'rev-parse', 'HEAD'));
    assert.strictEqual(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /is not on origin\/main/);
    assert.strictEqual(read(path.join(s.fake, 'docker.log')), '');
});

test('fast-forwards, takes the template versions, keeps every secret, pulls, starts and retries smoke', () => {
    const s = setup({ smokePasses: 3 });
    const r = run(s, s.second);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(git(s.dir, 'rev-parse', 'HEAD'), s.second);
    assert.match(r.stdout, /deploy: SHIPSCOPE_TAG 0\.2\.84 -> 0\.2\.85/);
    assert.match(r.stdout, /deploy: PDI_TAG \(none\) -> sha-abc/);
    assert.doesNotMatch(r.stdout, /DI_IDENTITY_TAG|POSTGRES_PASSWORD/);
    assert.strictEqual(read(path.join(s.dir, '.env')), 'POSTGRES_PASSWORD=secret\nDI_IDENTITY_TAG=0.1.31\nSHIPSCOPE_TAG=0.2.85\nPDI_TAG=sha-abc\n');
    assert.strictEqual(fs.statSync(path.join(s.dir, '.env')).mode & 0o777, 0o600);
    assert.strictEqual(read(path.join(s.fake, 'docker.log')), 'compose pull --quiet\ncompose up -d\n');
    assert.strictEqual(read(path.join(s.fake, 'smoke.count')).trim(), '3');
    assert.match(r.stdout, new RegExp(`smoke try 3\\ndeploy: ${s.second} ok`));
});

test('an older commit of main leaves the machine where it is', () => {
    const s = setup();
    git(s.dir, 'pull', '-q', '--ff-only');
    const r = run(s, s.first);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(git(s.dir, 'rev-parse', 'HEAD'), s.second);
});

test('a local commit on the machine stops the deploy before docker', () => {
    const s = setup();
    write(path.join(s.dir, 'local'), 'x'); git(s.dir, 'add', 'local'); git(s.dir, 'commit', '-q', '-m', 'local');
    const r = run(s, s.second);
    assert.strictEqual(r.status, 4, r.stdout + r.stderr);
    assert.match(r.stderr, /commits that are not on main/);
    assert.strictEqual(read(path.join(s.fake, 'docker.log')), '');
});

test('smoke failing every try fails the deploy with its output', () => {
    const s = setup({ smokePasses: 0 });
    const r = run(s, s.second, { DEPLOY_SMOKE_TRIES: '2' });
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /smoke try 2/);
    assert.match(r.stderr, /smoke still failing after 2 tries/);
});

test('a second deploy while one runs is refused', () => {
    const s = setup();
    const lock = spawnSync('sh', ['-c', `flock -n "${path.join(s.dir, '.deploy.lock')}" sh -c 'SSH_ORIGINAL_COMMAND=${s.second} sh scripts/deploy.sh'`], {
        cwd: s.dir, encoding: 'utf8', env: { PATH: `${BIN}:${process.env.PATH}`, FAKE: s.fake, HOME: process.env.HOME },
    });
    assert.strictEqual(lock.status, 3, lock.stdout + lock.stderr);
    assert.match(lock.stderr, /another deploy is running/);
});

test('the Deploy workflow runs by hand from main in the prod environment and sends only the sha', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');
    assert.match(yml, /^on:\n {2}workflow_dispatch:\n\n/m);
    assert.match(yml, /if: github\.ref == 'refs\/heads\/main'/);
    assert.match(yml, /environment:\n {6}name: prod\n/);
    assert.match(yml, /^permissions:\n {2}contents: read\n/m);
    assert.match(yml, /StrictHostKeyChecking=yes/);
    assert.match(yml, /"root@\$DEPLOY_HOST" "\$GITHUB_SHA"\n/);
    for (const m of yml.matchAll(/uses:\s*(\S+)/g)) assert.match(m[1], /@[0-9a-f]{40}$/, `${m[1]} pinned to a commit`);
    for (const m of yml.matchAll(/^\s+run: \|\n((?:\s{10}.*\n)+)/gm)) assert.doesNotMatch(m[1], /\$\{\{/, 'no expression inside run');
});
