// The env helpers the scripts share (scripts/lib.sh), run with sh on temporary files: a value is set only where it
// is empty or missing, so a script never replaces a secret someone already put there.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(ROOT, 'tests', '.tmp-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const sh = (script, file) => execFileSync('sh', ['-c', `. scripts/lib.sh; ${script}`], { cwd: ROOT, env: { ...process.env, F: file } }).toString();

test('env_fill sets an empty or missing key and never replaces a value', () => {
    const file = path.join(TMP, 'a.env');
    fs.writeFileSync(file, '# comment\nEMPTY=\nSET=keep-me\nURL=https://x/a=b\n');
    assert.strictEqual(sh('env_fill "$F" EMPTY new-1', file), '  EMPTY\n');
    assert.strictEqual(sh('env_fill "$F" SET other', file), '');
    assert.strictEqual(sh('env_fill "$F" MISSING added', file), '  MISSING\n');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '# comment\nEMPTY=new-1\nSET=keep-me\nURL=https://x/a=b\nMISSING=added\n');
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
});

test('env_get reads a value with = inside, and nothing for a missing key or file', () => {
    const file = path.join(TMP, 'b.env');
    fs.writeFileSync(file, 'URL=https://x/a=b\nKEY=base64+/==\n');
    assert.strictEqual(sh('env_get "$F" URL', file), 'https://x/a=b\n');
    assert.strictEqual(sh('env_get "$F" KEY', file), 'base64+/==\n');
    assert.strictEqual(sh('env_get "$F" NOPE', file), '');
    assert.strictEqual(sh('env_get "$F" URL', path.join(TMP, 'none.env')), '');
});

test('every script is POSIX sh with set -eu, run from the repo root', () => {
    for (const name of fs.readdirSync(path.join(ROOT, 'scripts')).filter((n) => n.endsWith('.sh') && n !== 'lib.sh')) {
        const text = fs.readFileSync(path.join(ROOT, 'scripts', name), 'utf8');
        assert.match(text, /^#!\/bin\/sh\n/, name);
        assert.match(text, /^set -eu$/m, name);
        assert.match(text, /^cd "\$\(dirname "\$0"\)\/\.\."$/m, name);
        execFileSync('sh', ['-n', path.join(ROOT, 'scripts', name)]);
    }
});

test('the node checks parse and agent-check needs every argument', () => {
    for (const name of ['agent-check.mjs', 'suite-check-connections.mjs']) execFileSync(process.execPath, ['--check', path.join(ROOT, 'scripts', name)]);
    let out = '';
    try {
        execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'agent-check.mjs'), '--org', 'acme'], { stdio: 'pipe' });
    } catch (err) {
        out = err.stderr.toString();
        assert.strictEqual(err.status, 2);
    }
    assert.match(out, /usage: node scripts\/agent-check\.mjs/);
});

test('the rehearsal overlay stays out of a server start and its CA out of git', () => {
    const overlay = fs.readFileSync(path.join(ROOT, 'rehearsal', 'compose.yaml'), 'utf8');
    for (const service of ['identity', 'channels', 'definition', 'shipscope-web', 'shipscope-worker', 'release-control-api', 'quality', 'pdi-receiver', 'pdi-mcp']) {
        assert.match(overlay, new RegExp(`^  ${service}: \\*`, 'm'), service);
    }
    // Mounts resolve against the project directory (the repo root), so they must name rehearsal/ca/.
    for (const mount of overlay.match(/^\s+- \S+:\/rehearsal-ca\//gm)) assert.match(mount, /- \.\/rehearsal\/ca\//);
    assert.match(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^rehearsal\/ca\/$/m);
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'compose.yaml'), 'utf8'), /rehearsal|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE/);
});
