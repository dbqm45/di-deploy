// scripts/monitor.sh run with sh against fake docker, curl, openssl and df on PATH: what it counts as a problem, when
// it alerts (a change, a reminder, all ok again), and that the webhook and heartbeat URLs never reach a command line.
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
// docker compose ps: $FAKE/ps. curl: every call logged with its stdin; -w prints the code from $FAKE/codes (URL CODE),
// else 200; a POST or a ping fails when $FAKE/webhook-fails exists. openssl: x509 fails when $FAKE/cert-expiring exists.
fake('docker', 'cat "$FAKE/ps"');
fake('curl', `
in="$(cat)"
printf '%s\\n' "ARGS $*" "STDIN $in" >> "$FAKE/curl.log"
case "$*" in *--data-binary*) cat "$(printf '%s' "$*" | sed 's/.*--data-binary @//')" >> "$FAKE/posted" ;; esac
case "$*" in *-w*)
  for a in "$@"; do url="$a"; done
  code="$(awk -v u="$url" '$1 == u { print $2 }' "$FAKE/codes" 2>/dev/null)"; printf '%s' "\${code:-200}"; exit 0 ;;
esac
[ -e "$FAKE/webhook-fails" ] && exit 22
exit 0`);
fake('openssl', 'case "$1" in s_client) echo CERT ;; x509) [ -e "$FAKE/cert-expiring" ] && exit 1; exit 0 ;; esac');
fake('df', 'printf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/x 100 50 50 $(cat "$FAKE/disk" 2>/dev/null || echo 40)%% /\\n"');

const SERVICES = 'caddy db keycloak identity shipscope-web shipscope-worker pdi-receiver pdi-mcp pdi-console channels definition release-control-api release-control-web sprintdeck quality'.split(' ');
const allRunning = () => SERVICES.map((s) => `${s} running ${s === 'db' ? 'healthy' : ''}`).join('\n') + '\nshipscope-migrate exited \n';

let n = 0;
/** A fresh deploy folder (copied scripts, a .env with domains, a fresh backup) and its fake state. */
function setup() {
    const dir = path.join(TMP, `d${++n}`);
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    for (const f of ['monitor.sh', 'lib.sh']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(dir, 'scripts', f));
    fs.writeFileSync(path.join(dir, '.env'), ['ID', 'SHIPSCOPE', 'PDI', 'MCP', 'DECIDE', 'CHANNELS', 'DEFINITION', 'RELEASE_CONTROL', 'SPRINTDECK', 'QUALITY']
        .map((k) => `${k}_DOMAIN=${k.toLowerCase()}.suite.test`).join('\n') + '\nALERT_WEBHOOK_URL=https://hooks.example/secret-hook\n');
    fs.mkdirSync(path.join(dir, 'backups', '2026-11-30T0315Z'), { recursive: true });
    const f = path.join(dir, 'fake');
    fs.mkdirSync(f);
    fs.writeFileSync(path.join(f, 'ps'), allRunning());
    fs.writeFileSync(path.join(f, 'codes'), 'https://pdi.suite.test/ 405\nhttps://decide.suite.test/ 302\n');
    return { dir, f };
}
const run = ({ dir, f }, env = {}) => {
    const r = spawnSync('sh', ['scripts/monitor.sh'], { cwd: dir, encoding: 'utf8', env: { PATH: `${BIN}:${process.env.PATH}`, FAKE: f, ...env } });
    return { ...r, posted: fs.existsSync(path.join(f, 'posted')) ? fs.readFileSync(path.join(f, 'posted'), 'utf8') : '' };
};
const clearPosted = ({ f }) => fs.rmSync(path.join(f, 'posted'), { force: true });

test('all well: exit 0, no alert, the heartbeat pinged', () => {
    const s = setup();
    const r = run(s, { MONITOR_PING_URL: 'https://hc.example/ping/uuid-1' });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /monitor: all ok/);
    assert.strictEqual(r.posted, '');
    assert.match(fs.readFileSync(path.join(s.f, 'curl.log'), 'utf8'), /STDIN url = "https:\/\/hc\.example\/ping\/uuid-1"/);
});

test('each kind of problem is found, alerted once as JSON, and the URLs never reach curl\'s arguments', () => {
    const s = setup();
    fs.writeFileSync(path.join(s.f, 'ps'), allRunning().replace('channels running', 'channels restarting').replace('db running healthy', 'db running unhealthy').replace(/^pdi-mcp .*\n/m, ''));
    fs.appendFileSync(path.join(s.f, 'codes'), 'https://shipscope.suite.test/health/worker 503\n');
    fs.writeFileSync(path.join(s.f, 'cert-expiring'), '');
    fs.writeFileSync(path.join(s.f, 'disk'), '91');
    fs.rmSync(path.join(s.dir, 'backups'), { recursive: true });
    const r = run(s, { MONITOR_PING_URL: 'https://hc.example/ping/uuid-1' });
    assert.strictEqual(r.status, 1);
    for (const want of [/channels: restarting/, /db: unhealthy/, /pdi-mcp: no container/, /DI Release worker: HTTP 503 \(want 200\)/,
        /certificate of id\.suite\.test: expires within 14 days/, /disk of \.: 91% used/, /backup: none in backups\/ newer than 26 hours/]) {
        assert.match(r.stdout, want);
        assert.match(JSON.parse(r.posted).text, want);
    }
    assert.match(JSON.parse(r.posted).text, /^di-suite on .*: \d+ problem\(s\)\n- /);
    assert.doesNotMatch(r.stdout, /shipscope-migrate/, 'one-shot containers are not watched');
    const log = fs.readFileSync(path.join(s.f, 'curl.log'), 'utf8');
    assert.doesNotMatch(log.split('\n').filter((l) => l.startsWith('ARGS')).join('\n'), /secret-hook|uuid-1/);
    assert.doesNotMatch(log, /uuid-1/, 'no heartbeat while there are problems');
    assert.doesNotMatch(r.stdout + r.stderr, /secret-hook/);

    clearPosted(s);
    assert.strictEqual(run(s).posted, '', 'the same problems: no second alert');
});

test('a reminder after MONITOR_REPEAT_HOURS, a new alert when the list changes, and "all ok again"', () => {
    const s = setup();
    fs.appendFileSync(path.join(s.f, 'codes'), 'https://channels.suite.test/health 502\n');
    assert.match(JSON.parse(run(s).posted).text, /1 problem\(s\)/);
    clearPosted(s);
    const old = new Date(Date.now() - 7 * 3600e3);
    fs.utimesSync(path.join(s.dir, 'monitor', 'alerted'), old, old);
    assert.match(JSON.parse(run(s).posted).text, /still 1 problem\(s\)/);

    clearPosted(s);
    fs.appendFileSync(path.join(s.f, 'codes'), 'https://definition.suite.test/api/health 500\n');
    assert.match(JSON.parse(run(s).posted).text, /: 2 problem\(s\)/);

    clearPosted(s);
    fs.writeFileSync(path.join(s.f, 'codes'), 'https://pdi.suite.test/ 405\nhttps://decide.suite.test/ 302\n');
    const r = run(s);
    assert.strictEqual(r.status, 0);
    assert.match(JSON.parse(r.posted).text, /all ok again/);
});

test('a failed webhook is tried again on the next run; without a webhook problems are only printed', () => {
    const s = setup();
    fs.appendFileSync(path.join(s.f, 'codes'), 'https://channels.suite.test/health 502\n');
    fs.writeFileSync(path.join(s.f, 'webhook-fails'), '');
    assert.match(run(s).stderr, /webhook failed/);
    fs.rmSync(path.join(s.f, 'webhook-fails'));
    clearPosted(s);
    assert.match(JSON.parse(run(s).posted).text, /DI Channels: HTTP 502/);

    const quiet = setup();
    fs.writeFileSync(path.join(quiet.dir, '.env'), fs.readFileSync(path.join(quiet.dir, '.env'), 'utf8').replace(/^ALERT_WEBHOOK_URL=.*$/m, 'ALERT_WEBHOOK_URL='));
    fs.appendFileSync(path.join(quiet.f, 'codes'), 'https://channels.suite.test/health 502\n');
    const r = run(quiet);
    assert.strictEqual(r.status, 1);
    assert.match(r.stdout, /DI Channels: HTTP 502/);
    assert.strictEqual(r.posted, '');
});

test('certificate and backup checks can be turned off (the rehearsal\'s short-lived local certificates)', () => {
    const s = setup();
    fs.writeFileSync(path.join(s.f, 'cert-expiring'), '');
    fs.rmSync(path.join(s.dir, 'backups'), { recursive: true });
    const r = run(s, { MONITOR_CERT_DAYS: '0', MONITOR_BACKUP_HOURS: '0' });
    assert.strictEqual(r.status, 0, r.stdout);
});
