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
