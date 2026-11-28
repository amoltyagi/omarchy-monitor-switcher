import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = fileURLToPath(new URL('../bin/monitor-switcher', import.meta.url));
const advertised = [
  '3840x2160@60.00Hz', '1920x1080@360.00Hz', '3840x2160@240.00Hz',
  '3840x2160@59.94Hz', '3840x2160@239.97Hz', '3840x2160@240.00Hz',
  '3840x2160@120.00', 'garbage', '3840x2160@240.00Hz trailing',
];

// Never delegates to a real hyprctl. Every invocation requires the sandbox marker
// and a small allowlist; all other commands fail closed.
const stub = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const home = process.env.HOME;
if (!home || !path.basename(home).startsWith('monitor-switcher-test-') ||
    fs.readFileSync(path.join(home, 'SANDBOX'), 'utf8') !== 'no live monitors') process.exit(97);
const args = process.argv.slice(2).join(' ');
fs.appendFileSync(path.join(home, 'calls'), args + '\\n');
const control = JSON.parse(fs.readFileSync(path.join(home, 'control.json'), 'utf8'));
const liveFile = path.join(home, 'live.json');
const lua = path.join(home, '.local/state/omarchy/toggles/hypr/monitor-switcher.lua');
if (args === 'monitors all -j') {
  if (control.failure === 'apply' && fs.existsSync(path.join(home, '.local/state/monitor-switcher/refresh-pending.json'))) {
    console.log('invalid monitor data'); process.exit(0);
  }
  process.stdout.write(fs.readFileSync(liveFile));
} else if (args === 'reload') {
  if (control.failure === 'hang-reload' || control.failure === 'orphan-reload') {
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'],
      { stdio: ['ignore', 'inherit', 'inherit'] });
    fs.writeFileSync(path.join(home, 'hung-pids.json'), JSON.stringify([process.pid, child.pid]));
    if (control.failure === 'orphan-reload') process.exit(0);
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
    return;
  }
  const layout = fs.existsSync(lua) ? fs.readFileSync(lua, 'utf8') : null;
  const text = layout ?? '';
  const mode = text.match(/output = "DP-1", mode = "([0-9]+)x([0-9]+)@([0-9.]+)"/);
  const changing = (mode && Number(mode[3]) !== 60) || (control.failGenerated && text.startsWith('-- GENERATED'));
  const reloadCall = fs.readFileSync(path.join(home, 'calls'), 'utf8').split('\\n').filter(c => c === 'reload').length;
  if (control.failReloadAt && reloadCall >= control.failReloadAt) {
    fs.appendFileSync(path.join(home, 'reload-failures'), 'failed\\n');
    console.error('stub reload failure'); process.exit(1);
  }
  if ((changing && control.failure === 'reload') || control.failure === 'always-reload') {
    fs.appendFileSync(path.join(home, 'reload-failures'), 'failed\\n');
    console.error('stub reload failure'); process.exit(1);
  }
  if (changing && control.failure === 'rejection') { console.log('error: unsupported mode'); process.exit(0); }
  // Optional slow-DRM simulation: a >3s modeset must still be allowed to finish
  // under the backend's 10s modeset bound instead of being killed and rolled back.
  if (control.reloadDelayMs) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(control.reloadDelayMs));
  }
  const live = JSON.parse(fs.readFileSync(layout === null && control.failure !== 'verify' ? path.join(home, 'base-live.json') : liveFile, 'utf8'));
  for (const line of text.split('\\n')) {
    const name = line.match(/output = "([A-Za-z0-9_.-]+)"/);
    const monitor = name && live.find(m => m.name === name[1]);
    if (!monitor) continue;
    if (line.includes('disabled = true')) {
      if (!control.ignorePower) { monitor.disabled = true; monitor.width = monitor.height = 0; }
      continue;
    }
    // Simulated driver wedge: an enabled monitor comes back modeless (0x0)
    // after reload. A direct hyprctl disable/enable bounce is what recovers.
    if (control.failure === 'wedge' && monitor.name === (control.wedgeTarget || 'DP-2') && !monitor.wedged) {
      monitor.wedged = true;
      monitor.baseWidth = monitor.width; monitor.baseHeight = monitor.height;
      monitor.disabled = false; monitor.width = monitor.height = 0;
      continue;
    }
    const m = line.match(/mode = "([0-9]+)x([0-9]+)@([0-9.]+)"/);
    if (monitor.wedged) continue;
    const p = line.match(/position = "(-?[0-9]+)x(-?[0-9]+)"/);
    const s = line.match(/scale = ([0-9.]+)/);
    const t = line.match(/transform = ([0-9]+)/);
    if (m && control.failure !== 'verify') {
      monitor.width = Number(m[1]); monitor.height = Number(m[2]);
      monitor.refreshRate = Number(m[3]) + (monitor.name === 'DP-1' ? control.rateOffset || 0 : 0);
      if (monitor.name === 'DP-1' && text.startsWith('-- GENERATED') && control.liveRate !== undefined) monitor.refreshRate = control.liveRate;
      if (changing && control.failure === 'resolution' && monitor.name === 'DP-1') monitor.width = 1920;
    }
    if (!control.ignorePower) monitor.disabled = false;
    if (p && !control.ignorePosition) { monitor.x = Number(p[1]); monitor.y = Number(p[2]); }
    if (s && !control.ignoreScale) monitor.scale = Number(s[1]);
    if (t) monitor.transform = Number(t[1]);
  }
  fs.writeFileSync(liveFile, JSON.stringify(live));
  fs.appendFileSync(path.join(home, 'applied-layouts'), JSON.stringify(layout) + '\\n');
  console.log('ok');
} else if (args === 'configerrors -j') {
  const text = fs.existsSync(lua) ? fs.readFileSync(lua, 'utf8') : '';
  const changing = text.includes('@240.00') || (control.failGenerated && text.startsWith('-- GENERATED'));
  // A freshly generated guarded layout can introduce a NEW compositor error
  // while the pre-existing ones stay the same (A1 baseline comparison).
  const errors = control.newConfigerrors && text.startsWith('-- GENERATED')
    ? control.newConfigerrors
    : control.failure === 'configerrors' && changing ? ['stub invalid mode'] : (control.configerrors ?? []);
  console.log(JSON.stringify(errors));
} else if (args === 'eval hl.dispatch(hl.dsp.focus({monitor = "DP-1"}))' || args === 'eval hl.dispatch(hl.dsp.focus({monitor = "DP-2"}))') {
  const live = JSON.parse(fs.readFileSync(liveFile, 'utf8'));
  for (const m of live) m.focused = m.name === (args.includes('"DP-1"') ? 'DP-1' : 'DP-2');
  fs.writeFileSync(liveFile, JSON.stringify(live));
  console.log('ok');
} else if (args.startsWith('eval hl.monitor({ output = "') && args.includes('disabled = ')) {
  // Simulated driver wedge: on reload the target comes back modeless; the
  // disable → settle → enable bounce releases and re-acquires the CRTC.
  // The same bounce is the re-layout trigger after scale/position changes.
  const live = JSON.parse(fs.readFileSync(liveFile, 'utf8'));
  const name = args.match(/output = "([A-Za-z0-9_.-]+)"/)[1];
  const monitor = live.find(m => m.name === name);
  fs.appendFileSync(path.join(home, 'bounces'), name + ' ' + (args.includes('disabled = true') ? 'off' : 'on') + '\\n');
  // A re-enable that the compositor rejects must fall back to a reload (A3).
  if (!args.includes('disabled = true') && control.failReenable === name) {
    console.error('stub eval failure'); process.exit(1);
  }
  if (monitor) {
    if (args.includes('disabled = true')) {
      // Remember the running size so the re-enable restores it, like a real bounce.
      if (monitor.width > 0 && monitor.height > 0 && !monitor.wedged) { monitor.baseWidth = monitor.width; monitor.baseHeight = monitor.height; }
      monitor.disabled = true; monitor.width = monitor.height = 0;
    }
    else if (control.wedgeForever && monitor.wedged) {
      // The driver stays wedged: the enable does not restore a mode.
      monitor.disabled = false; monitor.width = monitor.height = 0;
    }
    else {
      monitor.disabled = false;
      monitor.width = monitor.baseWidth || monitor.width || 1920;
      monitor.height = monitor.baseHeight || monitor.height || 1080;
      // Simulate a compositor that reapplies the wrong origin after the bounce.
      if (control.bounceShift) monitor.x = (monitor.x ?? 0) + Number(control.bounceShift);
    }
    fs.writeFileSync(liveFile, JSON.stringify(live));
  }
  console.log('ok');
} else { console.error('FORBIDDEN hyprctl invocation: ' + args); process.exit(98); }
`;

test('clean configerrors can contain blank entries on Hyprland Lua builds', async t => {
  const f = await fixture(t, { control: { configerrors: ['', '  '] } });
  const result = await f.run('apply');
  assert.equal(result.code, 0, result.stderr);
});

async function waitFor(check, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail('timed out waiting for sandbox condition');
}

async function fixture(t, options = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'monitor-switcher-test-'));
  const config = path.join(home, '.config/monitor-switcher/config.json');
  const generated = path.join(home, '.local/state/omarchy/toggles/hypr/monitor-switcher.lua');
  const stateDir = path.join(home, '.local/state/monitor-switcher');
  const pending = path.join(stateDir, 'refresh-pending.json');
  const bin = path.join(home, 'bin');
  await Promise.all([mkdir(path.dirname(config), { recursive: true }),
    mkdir(path.dirname(generated), { recursive: true }), mkdir(stateDir, { recursive: true }), mkdir(bin)]);
  const monitors = options.monitors ?? [
    { output: 'DP-1', alias: 'Main', mode: 'preferred', mode_w: 3840, mode_h: 2160,
      scale: 1.5, transform: 1, position: '-1440x100', custom: { keep: true } },
    { output: 'DP-2', alias: 'Side', mode: '1920x1080@60', scale: 1, transform: 0, position: '0x0' },
  ];
  const live = options.live ?? [
    { name: 'DP-1', width: 3840, height: 2160, scale: 1.5, transform: 1,
      x: -1440, y: 100, refreshRate: 60, disabled: false, availableModes: advertised },
    { name: 'DP-2', width: 1920, height: 1080, scale: 1, transform: 0,
      x: 0, y: 0, refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] },
  ];
  const originalConfig = JSON.stringify(monitors, null, 4) + '\n\n';
  const originalLua = '-- previous generated layout\nhl.monitor({ output = "DP-1", mode = "3840x2160@60.00", position = "-1440x100", scale = 1.5, transform = 1 })\n\n';
  await Promise.all([
    writeFile(config, originalConfig), writeFile(generated, originalLua),
    writeFile(path.join(home, 'SANDBOX'), 'no live monitors'),
    writeFile(path.join(home, 'live.json'), JSON.stringify(live)),
    writeFile(path.join(home, 'base-live.json'), JSON.stringify(live)),
    writeFile(path.join(home, 'control.json'), JSON.stringify(options.control ?? {})),
    writeFile(path.join(stateDir, 'state.json'), JSON.stringify({ disabled: options.disabled ?? [] })),
    writeFile(path.join(bin, 'hyprctl'), stub, { mode: 0o700 }),
  ]);
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: 'C' };
  const children = new Set();
  function run(...args) {
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/bash', [backend, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(child);
      let stdout = '', stderr = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`command timed out: ${args}`)); }, 30000);
      child.stdout.on('data', data => { stdout += data; });
      child.stderr.on('data', data => { stderr += data; });
      child.on('error', reject);
      child.on('close', (code, signal) => {
        clearTimeout(timer); children.delete(child);
        resolve({ code, signal, stdout, stderr });
      });
    });
  }
  // Spawn without waiting, exposing the child (the watchdog FD test inspects it).
  function start(...args) {
    const child = spawn('/usr/bin/bash', [backend, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    const done = new Promise(resolve => child.on('close', (code, signal) => {
      children.delete(child);
      resolve({ code, signal, stdout, stderr });
    }));
    return { child, done };
  }
  const lockFailures = async pid => {
    const { readdir, readlink } = await import('node:fs/promises');
    const dirs = await readdir(`/proc/${pid}/fd`).catch(() => []);
    const targets = await Promise.all(dirs.map(fd =>
      readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')));
    return targets.filter(target => target === path.join(stateDir, 'lock')).length;
  };
  const json = async file => JSON.parse(await readFile(file, 'utf8'));
  const watchdogs = new Set();
  async function rememberWatchdog() {
    try { watchdogs.add((await json(path.join(stateDir, 'refresh-watchdog.json'))).pid); } catch {}
  }
  async function stopWatchdog() {
    const { pid } = await json(path.join(stateDir, 'refresh-watchdog.json'));
    // The watchdog may already have exited (e.g. after exhausting its rollback
    // attempt cap), which is fine: the test only needs it gone.
    try { process.kill(-pid, 'SIGKILL'); } catch {}
    watchdogs.delete(pid);
  }
  t.after(async () => {
    for (const child of children) child.kill('SIGKILL');
    await rememberWatchdog();
    for (const pid of watchdogs) {
      // Only the detached session created and acknowledged inside this fixture.
      try { process.kill(-pid, 'SIGKILL'); } catch {}
    }
    for (const pid of await json(path.join(home, 'hung-pids.json')).catch(() => [])) {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
    await rm(home, { recursive: true, force: true });
  });
  return { home, config, generated, stateDir, pending, bin, env, run, start, lockFailures, json, rememberWatchdog, stopWatchdog,
    originalConfig, originalLua, monitors, live,
    async ok(...args) { const result = await run(...args); assert.equal(result.code, 0, result.stderr); return result; },
    async unchanged() {
      assert.equal(await readFile(config, 'utf8'), originalConfig);
      assert.equal(await readFile(generated, 'utf8'), originalLua);
    },
    async noPending() { await assert.rejects(readFile(pending), { code: 'ENOENT' }); },
    async control(value) {
      await writeFile(path.join(home, 'control.tmp'), JSON.stringify(value));
      await rename(path.join(home, 'control.tmp'), path.join(home, 'control.json'));
    },
    async setPending(value) {
      await writeFile(`${pending}.tmp`, JSON.stringify(value));
      await rename(`${pending}.tmp`, pending);
    },
  };
}

test('disabled rules are guarded so an unplugged selection can never black out every display', async t => {
  const f = await fixture(t, { disabled: ['DP-1'] });
  await f.ok('apply');
  const lua = await readFile(f.generated, 'utf8');
  // Only enabled outputs decide whether the layout may switch others off.
  assert.match(lua, /^local wanted = \{ "DP-2", \}$/m);
  assert.match(lua, /\/sys\/class\/drm\/card" \.\. card \.\. "-" \.\. name \.\. "\/status"/);
  // Every hl.monitor rule sits inside the guard; nothing is disabled outside it.
  const start = lua.indexOf('if layout_active then');
  const body = lua.slice(start, lua.indexOf('\nend\n', start));
  assert.equal((lua.match(/hl\.monitor\(/g) || []).length, (body.match(/hl\.monitor\(/g) || []).length);
  assert.match(body, /output = "DP-1", disabled = true/);
  // Hotplug in either direction re-evaluates the guard.
  assert.match(lua, /hl\.on\("monitor\.added", resync\)/);
  assert.match(lua, /hl\.on\("monitor\.removed", resync\)/);
});

test('migrate adds the boot guard to a pre-3.2.2 layout without changing or reloading it', async t => {
  const f = await fixture(t);
  const old = f.originalLua + 'hl.monitor({ output = "DP-2", disabled = true })\n';
  await writeFile(f.generated, old);
  const result = await f.ok('migrate');
  assert.match(result.stderr, /added the boot guard/);
  const lua = await readFile(f.generated, 'utf8');
  assert.match(lua, /^local wanted = \{ "DP-1", \}$/m);
  const start = lua.indexOf('if layout_active then');
  const body = lua.slice(start, lua.indexOf('\nend\n', start));
  assert.match(body, /^  hl\.monitor\(\{ output = "DP-1", mode = "3840x2160@60\.00", position = "-1440x100", scale = 1\.5, transform = 1 \}\)$/m);
  assert.match(body, /^  hl\.monitor\(\{ output = "DP-2", disabled = true \}\)$/m);
  assert.equal((lua.match(/hl\.monitor\(/g) || []).length, 2);
  const calls = await readFile(path.join(f.home, 'calls'), 'utf8').catch(() => '');
  assert.doesNotMatch(calls, /reload/);
  // Second run is a byte-for-byte no-op.
  await f.ok('migrate');
  assert.equal(await readFile(f.generated, 'utf8'), lua);
});

test('migrate leaves guarded, missing and unrecognised layouts untouched', async t => {
  const f = await fixture(t);
  await f.ok('apply');
  const guarded = await readFile(f.generated, 'utf8');
  await f.ok('migrate');
  assert.equal(await readFile(f.generated, 'utf8'), guarded);

  const tampered = f.originalLua + 'os.execute("touch /tmp/pwned")\n';
  await writeFile(f.generated, tampered);
  const refused = await f.run('migrate');
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /unrecognised content/);
  assert.equal(await readFile(f.generated, 'utf8'), tampered);

  const allOff = '-- old\nhl.monitor({ output = "DP-1", disabled = true })\n';
  await writeFile(f.generated, allOff);
  assert.notEqual((await f.run('migrate')).code, 0);
  assert.equal(await readFile(f.generated, 'utf8'), allOff);

  await rm(f.generated);
  await f.ok('migrate');
  await assert.rejects(readFile(f.generated));
});

test('state advertises sorted unique rates at configured resolution, not transient live resolution/Hz', async t => {
  const f = await fixture(t);
  f.live[0].width = 1920;
  f.live[0].height = 1080;
  f.live[0].refreshRate = 239.999;
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  const m = state.monitors[0];
  assert.equal(state.refreshPending, null);
  assert.equal(m.configuredWidth, 3840);
  assert.equal(m.configuredHeight, 2160);
  assert.equal(m.transform, 1);
  assert.equal(m.refreshRate, 239.999);
  assert.deepEqual(m.refreshModes, [
    { mode: '3840x2160@59.94', rate: 59.94 }, { mode: '3840x2160@60.00', rate: 60 },
    { mode: '3840x2160@120.00', rate: 120 }, { mode: '3840x2160@239.97', rate: 239.97 },
    { mode: '3840x2160@240.00', rate: 240 },
  ]);
});

test('disabled zero geometry and unplugged monitors retain configured dimensions and null refresh', async t => {
  const f = await fixture(t);
  f.live[0] = { ...f.live[0], width: 0, height: 0, disabled: true, refreshRate: 0 };
  f.monitors.push({ output: 'DP-3', mode: '2560x1440@144', scale: 1, transform: 3 });
  await writeFile(f.config, JSON.stringify(f.monitors));
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const { monitors } = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(monitors[0].width, 0);
  assert.equal(monitors[0].configuredWidth, 3840);
  assert.equal(monitors[0].refreshRate, null);
  assert.equal(monitors[0].refreshModes.length, 5);
  assert.equal(monitors[2].configuredWidth, 2560);
  assert.equal(monitors[2].configuredHeight, 1440);
  assert.equal(monitors[2].refreshRate, null);
  assert.deepEqual(monitors[2].refreshModes, []);
});

test('exact 240 mode persists, drops snapshots and preserves settings; confirm keeps both files', async t => {
  const f = await fixture(t, { control: { rateOffset: -0.001 } });
  const started = Date.now() / 1000;
  const result = await f.ok('refresh', 'main', '240');
  assert.match(result.stdout, /3840x2160@240.00 pending/);
  const pending = await f.json(f.pending);
  assert.match(pending.token, /^[a-f0-9]{32}$/);
  assert.ok(pending.expiresAt >= started + 19);
  assert.ok(pending.expiresAt > Date.now() / 1000 + 13);
  assert.equal(pending.config, f.originalConfig);
  assert.equal(pending.generated, f.originalLua);
  const cfg = await f.json(f.config);
  const { mode_w, mode_h, ...expected } = f.monitors[0];
  assert.deepEqual(cfg[0], { ...expected, mode: '3840x2160@240.00' });
  assert.deepEqual(cfg[1], f.monitors[1]);
  const lua = await readFile(f.generated, 'utf8');
  assert.match(lua, /mode = "3840x2160@240.00", position = "-1440x100", scale = 1.5, transform = 1/);
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.deepEqual(state.refreshPending, { token: pending.token, output: 'DP-1', mode: pending.mode, expiresAt: pending.expiresAt, reverting: false });
  assert.match((await f.ok('confirm', pending.token)).stdout, /confirmed/);
  await f.noPending();
  assert.deepEqual(await f.json(f.config), cfg);
  assert.equal(await readFile(f.generated, 'utf8'), lua);
});

test('fractional selection is exact and explicit revert restores both files byte for byte', async t => {
  const f = await fixture(t);
  await f.ok('refresh', '1', '239.97');
  const pending = await f.json(f.pending);
  assert.equal(pending.mode, '3840x2160@239.97');
  await f.ok('revert', pending.token);
  await f.unchanged();
  await f.noPending();
});

test('invalid rates, unsupported rates, unknown and nonactive IDs are rejected without writes', async t => {
  const f = await fixture(t);
  for (const rate of ['', 'NaN', 'Infinity', '-1', '0', '240Hz', '2.4e2', '240;true', '239.98', '360', '999999999999999999999999']) {
    assert.notEqual((await f.run('refresh', 'DP-1', rate)).code, 0, rate);
    await f.unchanged();
    await f.noPending();
  }
  for (const id of ['missing', '0', '99']) assert.match((await f.run('refresh', id, '240')).stderr, /unknown monitor/);
  await writeFile(path.join(f.stateDir, 'state.json'), JSON.stringify({ disabled: ['DP-1'] }));
  assert.match((await f.run('refresh', 'DP-1', '240')).stderr, /connected and active/);
  await writeFile(path.join(f.stateDir, 'state.json'), JSON.stringify({ disabled: [] }));
  f.live[0].disabled = true;
  f.live[0].width = f.live[0].height = 0;
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  assert.match((await f.run('refresh', 'DP-1', '240')).stderr, /connected and active/);
  f.live.shift();
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  assert.match((await f.run('refresh', 'DP-1', '240')).stderr, /connected and active/);
  await f.unchanged();
  assert.doesNotMatch(await readFile(path.join(f.home, 'calls'), 'utf8'), /reload/);
});

for (const failure of ['apply', 'rejection', 'reload', 'configerrors', 'verify', 'resolution']) {
  test(`${failure} failure restores files and retains pending until live recovery is verified`, async t => {
    const f = await fixture(t, { control: { failure } });
    const result = await f.run('refresh', 'DP-1', '240');
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /refresh failed; restoring/);
    await f.unchanged();
    if (failure === 'apply') {
      // A broken monitor query cannot certify rollback, even when files restored.
      const pending = await f.json(f.pending);
      await f.control({});
      await f.ok('state', '--json');
    }
    await f.noPending();
    assert.equal((await f.json(path.join(f.home, 'live.json')))[0].refreshRate, 60);
  });
}

test('verification distinguishes 59.94 from 60 despite small precision tolerance', async t => {
  const f = await fixture(t, { control: { failure: 'verify' } });
  const result = await f.run('refresh', 'DP-1', '59.94');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /verification failed/);
  await f.unchanged();
  await f.noPending();
});

test('verification cannot mistake the adjacent 239.97 mode for 240', async t => {
  const f = await fixture(t, { control: { rateOffset: -0.03 } });
  const result = await f.run('refresh', 'DP-1', '240');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /verification failed/);
  await f.unchanged();
  // The same rate offset also prevents an exact restore; retain the backup.
  const pending = await f.json(f.pending);
  await f.control({});
  await f.ok('state', '--json');
  await f.noPending();
});

for (const [rate, liveRate, accepted] of [
  [59.99, 60, false], [60, 59.99, false], [60, 59.994, false],
  [60, 59.997, true], [74.98, 74.977, true], [74.97, 74.977, false],
]) {
  test(`two-decimal verification: requested ${rate}, live ${liveRate}, accepted ${accepted}`, async t => {
    const f = await fixture(t, { control: { liveRate } });
    f.live[0].availableModes = [...advertised, '3840x2160@59.99Hz', '3840x2160@74.97Hz', '3840x2160@74.98Hz'];
    await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
    const result = await f.run('refresh', 'DP-1', String(rate));
    if (accepted) {
      assert.equal(result.code, 0, result.stderr);
      const pending = await f.json(f.pending);
      assert.equal(pending.mode, `3840x2160@${rate.toFixed(2)}`);
      await f.ok('revert', pending.token);
    } else {
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /verification failed/);
    }
    await f.unchanged();
    await f.noPending();
  });
}

test('watchdog launch failure refuses the change and restores backups', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.bin, 'setsid'), '#!/usr/bin/bash\nexit 1\n', { mode: 0o700 });
  const result = await f.run('refresh', 'DP-1', '240');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /could not launch.*watchdog/);
  await f.unchanged();
  await f.noPending();
});

test('rollback reload failure retains the transaction and refuses confirm while reverting', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  await f.control({ failure: 'always-reload' });
  const result = await f.run('revert', pending.token);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /previous files restored, but rollback reload failed/);
  await f.unchanged();
  assert.equal((await f.json(f.pending)).reverting, true);
  assert.equal((await f.json(path.join(f.home, 'live.json')))[0].refreshRate, 240);
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.refreshPending.token, pending.token);
  assert.equal(state.refreshPending.reverting, true);
  assert.match((await f.run('confirm', pending.token)).stderr, /confirmation refused/);
  assert.equal((await f.json(f.pending)).token, pending.token);
  assert.match((await f.run('refresh', 'DP-1', '120')).stderr, /display change pending/);
  // With no worker, confirm must recover but must never keep a reverting change.
  await f.stopWatchdog();
  await f.control({});
  assert.match((await f.run('confirm', pending.token)).stderr, /confirmation refused/);
  await f.unchanged();
  await f.noPending();
});

for (const failure of ['hang-reload', 'orphan-reload']) {
  test(`ordinary apply bounds ${failure}, kills children and releases the lock for state`, async t => {
    const f = await fixture(t, { control: { failure } });
    const begin = Date.now();
    const applying = f.run('apply');
    const pidsFile = path.join(f.home, 'hung-pids.json');
    await waitFor(() => f.json(pidsFile).then(() => true, () => false));
    const firstPids = await f.json(pidsFile);
    const reading = f.run('state', '--json');
    const [result, state] = await Promise.all([applying, reading]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /reload failed or timed out/);
    assert.equal(state.code, 0, state.stderr);
    assert.equal(JSON.parse(state.stdout).refreshPending, null);
    assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
    assert.equal((await readFile(path.join(f.home, 'calls'), 'utf8')).split('\n').filter(call => call === 'reload').length, 2);
    // Two 10s modeset timeouts (the failed apply reload and its rollback reload)
    // are the expected bound now that reloads allow slow 4K DRM modesets.
    assert.ok(Date.now() - begin < 25000, 'a reload or inherited pipe/lock must not hang');
    for (const pid of [...firstPids, ...await f.json(pidsFile)]) {
      await waitFor(async () => {
        const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
        return stat === null || stat.includes(') Z ');
      });
    }
  });
}

test('pending state is read-only; all concurrent modifiers including plan are refused', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const beforeConfig = await readFile(f.config, 'utf8');
  const beforeLua = await readFile(f.generated, 'utf8');
  const beforePending = await readFile(f.pending, 'utf8');
  f.live.push({ name: 'NEW', width: 800, height: 600, disabled: false, scale: 1 });
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const commands = [['refresh', 'DP-1', '120'], ['scale', 'DP-1', '2'], ['toggle', 'DP-2'],
    ['enable', 'DP-2'], ['disable', 'DP-2'], ['move', 'DP-2', '3000x0'], ['swap', '1', '2'],
    ['pack'], ['apply'], ['plan', '--json']];
  const results = await Promise.all(commands.map(args => f.run(...args)));
  for (const result of results) { assert.equal(result.code, 75); assert.match(result.stderr, /display change pending/); }
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors.length, 2);
  assert.equal(await readFile(f.config, 'utf8'), beforeConfig);
  assert.equal(await readFile(f.generated, 'utf8'), beforeLua);
  assert.equal(await readFile(f.pending, 'utf8'), beforePending);
  await f.ok('revert', state.refreshPending.token);
});

test('concurrent refresh requests serialize and only one can create a transaction', async t => {
  const f = await fixture(t);
  const results = await Promise.all([f.run('refresh', 'DP-1', '240'), f.run('refresh', 'DP-1', '120')]);
  assert.equal(results.filter(r => r.code === 0).length, 1);
  assert.match(results.find(r => r.code !== 0).stderr, /display change pending/);
  const pending = await f.json(f.pending);
  assert.equal(pending.config, f.originalConfig);
  await f.ok('revert', pending.token);
  await f.unchanged();
});

test('concurrent confirm/revert serialize and exactly one finalizes the transaction', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  const results = await Promise.all([f.run('confirm', pending.token), f.run('revert', pending.token)]);
  assert.equal(results.filter(r => r.code === 0).length, 1);
  await f.noPending();
  if (results[0].code === 0) assert.equal((await f.json(f.config))[0].mode, '3840x2160@240.00');
  else await f.unchanged();
});

test('invalid/stale tokens and an old worker cannot affect a later transaction', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const first = await f.json(f.pending);
  await f.rememberWatchdog();
  for (const token of ['../../config', 'x', '0'.repeat(32)]) {
    for (const command of ['confirm', 'revert']) assert.notEqual((await f.run(command, token)).code, 0);
  }
  assert.equal((await f.json(f.pending)).token, first.token);
  await f.ok('confirm', first.token);
  assert.notEqual((await f.run('confirm', first.token)).code, 0);
  await f.ok('refresh', 'DP-1', '120');
  const second = await f.json(f.pending);
  assert.notEqual(first.token, second.token);
  assert.notEqual((await f.run('revert', first.token)).code, 0);
  assert.notEqual((await f.run('_refresh-watchdog', first.token)).code, 0);
  assert.equal((await f.json(f.pending)).token, second.token);
  assert.equal((await f.json(f.config))[0].mode, '3840x2160@120.00');
  await f.ok('revert', second.token);
  assert.equal((await f.json(f.config))[0].mode, '3840x2160@240.00');
});

test('expired watchdog worker restores both files; confirm cannot keep an expired change', async t => {
  const f = await fixture(t);
  for (const command of ['_refresh-watchdog', 'confirm']) {
    await f.ok('refresh', 'DP-1', '240');
    await f.stopWatchdog();
    const pending = await f.json(f.pending);
    pending.expiresAt = Math.floor(Date.now() / 1000) - 1;
    await f.setPending(pending);
    const result = await f.run(command, pending.token);
    assert.equal(result.code, command === 'confirm' ? 76 : 0, result.stderr);
    await f.unchanged();
    await f.noPending();
  }
});

test('real watchdog retains failed rollback and retries successfully without further commands', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  await f.control({ failure: 'always-reload' });
  await f.setPending({ ...pending, expiresAt: Math.floor(Date.now() / 1000) - 1 });
  // Only observe files here: state/confirm/revert would trigger entry-time recovery.
  await waitFor(async () => {
    const failures = await readFile(path.join(f.home, 'reload-failures'), 'utf8').catch(() => '');
    return failures.trim().split('\n').length >= 2;
  });
  assert.equal((await f.json(f.pending)).reverting, true);
  assert.equal((await f.json(path.join(f.home, 'live.json')))[0].refreshRate, 240);
  await f.unchanged();
  await f.control({});
  await waitFor(() => readFile(f.pending).then(() => false, error => error.code === 'ENOENT'));
  await f.unchanged();
  assert.equal((await f.json(path.join(f.home, 'live.json')))[0].refreshRate, 60);
  await f.rememberWatchdog();
  await f.ok('refresh', 'DP-1', '120');
  const next = await f.json(f.pending);
  assert.notEqual(next.token, pending.token);
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal((await f.json(f.pending)).token, next.token);
  assert.equal((await f.json(f.config))[0].mode, '3840x2160@120.00');
  await f.ok('confirm', next.token);
});

for (const phase of ['expired', 'reverting']) {
  test(`state recovers ${phase} transaction after worker loss and preserves both backups`, async t => {
    const f = await fixture(t);
    await f.ok('refresh', 'DP-1', '240');
    const pending = await f.json(f.pending);
    await f.stopWatchdog();
    await f.control({ failure: 'always-reload' });
    if (phase === 'expired') {
      await f.setPending({ ...pending, expiresAt: Math.floor(Date.now() / 1000) - 1 });
    } else {
      assert.notEqual((await f.run('revert', pending.token)).code, 0);
      assert.equal((await f.json(f.pending)).reverting, true);
      assert.ok(pending.expiresAt > Date.now() / 1000);
    }
    const retrying = JSON.parse((await f.ok('state', '--json')).stdout);
    assert.equal(retrying.refreshPending.reverting, true);
    assert.equal(retrying.monitors[0].refreshRate, 240);
    await f.unchanged();
    await f.control({});
    const state = JSON.parse((await f.ok('state', '--json')).stdout);
    assert.equal(state.refreshPending, null);
    assert.equal(state.monitors[0].refreshRate, 60);
    await f.unchanged();
    await f.noPending();
    await f.ok('refresh', 'DP-1', '120');
    const next = await f.json(f.pending);
    assert.notEqual(next.token, pending.token);
    assert.notEqual((await f.run('_refresh-watchdog', pending.token)).code, 0);
    assert.equal((await f.json(f.pending)).token, next.token);
    await f.ok('revert', next.token);
  });
}

test('concurrent recovery rolls back once and an old watchdog cannot revert the next token', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  await f.rememberWatchdog();
  await f.setPending({ ...pending, expiresAt: Math.floor(Date.now() / 1000) - 1 });
  const results = await Promise.all([
    f.run('state', '--json'), f.run('state', '--json'), f.run('confirm', pending.token),
  ]);
  for (const result of results.slice(0, 2)) {
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).refreshPending, null);
  }
  assert.notEqual(results[2].code, 0);
  const reloads = async () => (await readFile(path.join(f.home, 'calls'), 'utf8')).split('\n').filter(call => call === 'reload').length;
  assert.equal(await reloads(), 2, 'one apply and exactly one rollback');
  assert.deepEqual(await f.json(f.config), f.monitors);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
  await f.ok('refresh', 'DP-1', '120');
  const next = await f.json(f.pending);
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal((await f.json(f.pending)).token, next.token);
  assert.equal((await f.json(f.config))[0].mode, '3840x2160@120.00');
  assert.equal(await reloads(), 3);
  await f.ok('confirm', next.token);
});

test('detached watchdog survives launcher exit, closes lock/stdio, and reverts at the deadline', async t => {
  const f = await fixture(t);
  const begin = Date.now();
  await f.ok('refresh', 'DP-1', '240');
  assert.ok(Date.now() - begin < 15000, 'launcher must not wait for watchdog output/lock');
  const { pid } = await f.json(path.join(f.stateDir, 'refresh-watchdog.json'));
  const { readlink, readdir } = await import('node:fs/promises');
  for (const fd of ['0', '1', '2']) assert.equal(await readlink(`/proc/${pid}/fd/${fd}`), '/dev/null');
  // Polling briefly acquires a new lock, but no inherited lock may survive sleep.
  await waitFor(async () => {
    const targets = await Promise.all((await readdir(`/proc/${pid}/fd`))
      .map(fd => readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')));
    return !targets.includes(path.join(f.stateDir, 'lock'));
  });
  const pending = await f.json(f.pending);
  const deadline = pending.expiresAt * 1000 + 5000;
  while (Date.now() < deadline) {
    try { await readFile(f.pending); } catch (error) { if (error.code === 'ENOENT') break; throw error; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  await f.noPending();
  assert.ok(Date.now() >= pending.expiresAt * 1000, 'must not expire early');
  await f.unchanged();
});

test('rollback removes generated Lua if no previous file existed', async t => {
  const f = await fixture(t);
  await rm(f.generated);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  assert.equal(pending.generated, null);
  await f.ok('revert', pending.token);
  assert.equal(await readFile(f.config, 'utf8'), f.originalConfig);
  await assert.rejects(readFile(f.generated), { code: 'ENOENT' });
  await f.noPending();
});

test('unsafe config, generated, pending and lock paths fail closed', async t => {
  for (const target of ['config', 'generated', 'pending', 'lock', 'ancestor']) {
    const f = await fixture(t);
    const decoy = path.join(f.home, 'decoy');
    await writeFile(decoy, 'do not touch');
    const file = target === 'lock' ? path.join(f.stateDir, 'lock')
      : target === 'ancestor' ? path.dirname(f.generated) : f[target];
    await rm(file, { recursive: true, force: true });
    await symlink(target === 'ancestor' ? f.home : decoy, file);
    const result = await f.run('refresh', 'DP-1', '240');
    assert.notEqual(result.code, 0, target);
    assert.equal(await readFile(decoy, 'utf8'), 'do not touch');
  }
});

test('baseline scale rounding and overlap refusal still work', async t => {
  const f = await fixture(t);
  await f.ok('scale', 'Main', '1.61');
  assert.equal((await f.json(f.config))[0].scale, 1.66667);
  const before = await f.json(f.config);
  const lua = await readFile(f.generated, 'utf8');
  const applied = await readFile(path.join(f.home, 'applied-layouts'), 'utf8');
  const result = await f.run('move', 'DP-2', '-1000x100');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /overlap/);
  assert.deepEqual(await f.json(f.config), before);
  assert.equal(await readFile(f.generated, 'utf8'), lua);
  assert.equal(await readFile(path.join(f.home, 'applied-layouts'), 'utf8'), applied);
  const boxes = JSON.parse((await f.ok('plan', '--json')).stdout);
  assert.equal(boxes[0].w, 1296);
  assert.equal(boxes[0].h, 2304);
});

for (const command of [['scale', 'DP-1', '2'], ['toggle', 'DP-1']]) {
  for (const failure of ['reload', 'configerrors']) {
    for (const missing of [false, true]) {
      test(`ordinary ${command[0]} ${failure} failure restores config/state and ${missing ? 'absent' : 'previous'} Lua`, async t => {
        const f = await fixture(t, { control: { failure, failGenerated: true } });
        if (missing) await rm(f.generated);
        const result = await f.run(...command);
        assert.notEqual(result.code, 0);
        assert.match(result.stderr, failure === 'reload' ? /reload failed/ : /compositor configerrors/);
        assert.match(result.stderr, command[0] === 'scale' ? /scale reverted/ : /toggle failed/);
        assert.deepEqual(await f.json(f.config), f.monitors);
        assert.deepEqual(await f.json(path.join(f.stateDir, 'state.json')), { disabled: [] });
        if (missing) await assert.rejects(readFile(f.generated), { code: 'ENOENT' });
        else assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
        // The pre-flight `configerrors -j` snapshots the errors that already
        // existed, so only errors introduced by this apply can fail it.
        const calls = (await readFile(path.join(f.home, 'calls'), 'utf8')).trim().split('\n')
          .filter(call => call !== 'monitors all -j');
        assert.deepEqual(calls, failure === 'reload'
          ? ['configerrors -j', 'reload', 'reload', 'configerrors -j']
          : ['configerrors -j', 'reload', 'configerrors -j', 'reload', 'configerrors -j']);
        const applied = (await readFile(path.join(f.home, 'applied-layouts'), 'utf8')).trim().split('\n').map(JSON.parse);
        assert.equal(applied.length, failure === 'reload' ? 1 : 2);
        if (failure === 'configerrors') {
          assert.match(applied[0], command[0] === 'scale'
            ? /output = "DP-1".*scale = 2/ : /output = "DP-1", disabled = true/);
        }
        assert.equal(applied.at(-1), missing ? null : f.originalLua, 'rollback must reload the original layout');
        await f.noPending();
      });
    }
  }
}

test('ordinary apply refuses unsafe or oversized generated backups without writing or reloading', async t => {
  for (const target of ['symlink', 'ancestor', 'oversized']) {
    const f = await fixture(t);
    if (target === 'oversized') {
      await writeFile(f.generated, ' '.repeat(1048577));
    } else if (target === 'symlink') {
      const decoy = path.join(f.home, 'decoy');
      await rename(f.generated, decoy);
      await symlink(decoy, f.generated);
    } else {
      const dir = path.dirname(f.generated);
      const decoy = path.join(f.home, 'decoy');
      await rename(dir, decoy);
      await symlink(decoy, dir);
    }
    const before = await readFile(f.generated, 'utf8');
    const result = await f.run('scale', 'DP-1', '2');
    assert.notEqual(result.code, 0, target);
    assert.deepEqual(await f.json(f.config), f.monitors);
    assert.deepEqual(await f.json(path.join(f.stateDir, 'state.json')), { disabled: [] });
    assert.equal(await readFile(f.generated, 'utf8'), before);
    assert.doesNotMatch(await readFile(path.join(f.home, 'calls'), 'utf8'), /reload/);
    await f.noPending();
  }
});

test('refresh refuses an overlapping layout before creating a transaction or changing files', async t => {
  const f = await fixture(t);
  f.monitors[1].position = '-1000x100';
  const config = JSON.stringify(f.monitors);
  await writeFile(f.config, config);
  const result = await f.run('refresh', 'DP-1', '240');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /overlap/);
  assert.equal(await readFile(f.config, 'utf8'), config);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
  await f.noPending();
});

test('malformed and oversized pending transactions fail closed, including state', async t => {
  const f = await fixture(t);
  for (const content of ['not JSON', '{}', ' '.repeat(1048576) + '{}']) {
    await writeFile(f.pending, content);
    for (const args of [['state', '--json'], ['apply'], ['confirm', '0'.repeat(32)]]) {
      assert.notEqual((await f.run(...args)).code, 0);
    }
    await f.unchanged();
  }
});

test('an enabled modeless display stays visible and can be recovered without losing the healthy display', async t => {
  const f = await fixture(t);
  f.live[1] = { ...f.live[1], width: 0, height: 0, scale: 1, dpmsStatus: true };
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors.length, 2);
  assert.equal(state.enabledCount, 1);
  assert.equal(state.monitors[1].status, 'No active mode');
  assert.equal(state.monitors[1].enabled, true);
  assert.equal(state.monitors[1].usable, false);
  assert.equal(state.monitors[1].scale, null);
  assert.equal(state.monitors[1].refreshRate, null);
  assert.equal(state.monitors[1].configuredWidth, 1920);
  assert.match((await f.run('disable', 'DP-1')).stderr, /last active display/);
  assert.match((await f.run('focus', 'DP-2')).stderr, /no usable desktop/);
  await f.ok('apply');
  const recovered = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(recovered.enabledCount, 2);
  assert.equal(recovered.monitors[1].width, 1920);
  await f.ok('focus', 'DP-2');
  assert.equal((await f.json(path.join(f.home, 'live.json')))[1].focused, true);
});

test('modeless output can be disabled; externally disabled output toggles on', async t => {
  const f = await fixture(t);
  f.live[1].width = f.live[1].height = 0;
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  await f.ok('disable', 'DP-2');
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, ['DP-2']);
  await writeFile(path.join(f.stateDir, 'state.json'), JSON.stringify({ disabled: [] }));
  await f.ok('toggle', 'DP-2');
  assert.equal((await f.json(path.join(f.home, 'live.json')))[1].disabled, false);
});

test('duplicate outputs fail clearly without multiplying metadata or writing rules', async t => {
  const f = await fixture(t);
  const config = JSON.stringify([...f.monitors, { ...f.monitors[1], alias: 'Duplicate' }]);
  await writeFile(f.config, config);
  for (const command of [['state', '--json'], ['enable', 'DP-2'], ['apply']]) {
    assert.match((await f.run(...command)).stderr, /duplicate monitor outputs: DP-2/);
    assert.equal(await readFile(f.config, 'utf8'), config);
    assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
  }
});

test('hardware reconnection preserves order, settings and off-state; FALLBACK is not adopted', async t => {
  const f = await fixture(t, { disabled: ['DP-2'] });
  const identity = { make: 'Acer', model: 'PE270K', serial: 'unique-serial' };
  f.monitors[1].identity = identity;
  await writeFile(f.config, JSON.stringify(f.monitors));
  f.live[1] = { ...f.live[1], ...identity, name: 'HDMI-A-1', disabled: true, width: 0, height: 0 };
  f.live.push({ name: 'FALLBACK', width: 1920, height: 1080, scale: 1 });
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors.length, 2);
  assert.equal(state.monitors[1].num, 2);
  assert.equal(state.monitors[1].output, 'HDMI-A-1');
  assert.equal(state.monitors[1].alias, 'Side');
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, ['HDMI-A-1']);
  assert.equal((await f.json(f.config))[1].previousOutput, undefined);
});

test('disabled newly discovered monitor gets advertised geometry rather than a zero snapshot', async t => {
  const f = await fixture(t);
  f.live.push({ name: 'HDMI-A-1', disabled: true, width: 0, height: 0, scale: 1,
    availableModes: ['2560x1440@59.95Hz'] });
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors[2].configuredWidth, 2560);
  assert.equal(state.monitors[2].configuredHeight, 1440);
});

test('live scale and configured scale are reported separately', async t => {
  const f = await fixture(t);
  f.live[0].scale = 2;
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors[0].scale, 2);
  assert.equal(state.monitors[0].configuredScale, 1.5);
});

for (const [verb, target, disabled] of [['enable', 'DP-2', []], ['disable', 'DP-2', ['DP-2']]]) {
  test(`failed redundant ${verb} restores exact previous power intent`, async t => {
    const f = await fixture(t, { disabled, control: { failure: 'reload', failGenerated: true } });
    assert.notEqual((await f.run(verb, target)).code, 0);
    assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, disabled);
  });
}

for (const [control, command] of [[{ ignoreScale: true }, ['scale', 'Main', '2']],
  [{ ignorePower: true }, ['disable', 'DP-2']], [{ ignorePosition: true }, ['move', 'DP-2', '2000x0']]]) {
  test(`accepted reload must actually apply ${command[0]}`, async t => {
    const f = await fixture(t, { control });
    assert.match((await f.run(...command)).stderr, /verification failed/);
    assert.deepEqual(await f.json(f.config), f.monitors);
    assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
    assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, []);
  });
}

test('resolution and scale trials use exact advertised modes and the shared rollback watchdog', async t => {
  const f = await fixture(t);
  // Apply once so the generated rules describe every monitor: a footprint
  // reflow moves neighbours, and the rollback restores the full layout.
  await f.ok('apply');
  const appliedConfig = await readFile(f.config, 'utf8');
  const appliedLua = await readFile(f.generated, 'utf8');
  await f.ok('mode', 'Main', '1920x1080@360.00');
  let pending = await f.json(f.pending);
  assert.equal((await f.json(f.config))[0].mode, '1920x1080@360.00');
  await f.ok('revert', pending.token);
  assert.equal(await readFile(f.config, 'utf8'), appliedConfig);
  assert.equal(await readFile(f.generated, 'utf8'), appliedLua);
  await f.ok('scale-trial', 'Main', '1.875');
  pending = await f.json(f.pending);
  assert.equal((await f.json(f.config))[0].scale, 1.875);
  await f.ok('revert', pending.token);
  assert.equal(await readFile(f.config, 'utf8'), appliedConfig);
  assert.equal(await readFile(f.generated, 'utf8'), appliedLua);
  assert.match((await f.run('mode', 'Main', '640x480@999')).stderr, /not an advertised mode/);
});

test('arrangement swaps every active display atomically, verifies positions and can revert byte for byte', async t => {
  const f = await fixture(t);
  const positions = [{ output: 'DP-1', x: 1920, y: 0 }, { output: 'DP-2', x: 0, y: 0 }];
  await f.ok('arrange', JSON.stringify(positions));
  const pending = await f.json(f.pending);
  assert.equal(pending.mode, 'arrangement');
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.refreshPending.kind, 'arrangement');
  assert.equal(state.monitors[0].x, 1920);
  assert.equal(state.monitors[1].x, 0);
  const cfg = await f.json(f.config);
  assert.equal(cfg[0].position, '1920x0');
  assert.equal(cfg[0].scale, f.monitors[0].scale);
  assert.equal(cfg[0].transform, f.monitors[0].transform);
  await f.ok('revert', pending.token);
  await f.unchanged();
});

test('arrangement rejects overlaps, disconnected islands, corner-only contact, stale displays and malformed positions', async t => {
  const f = await fixture(t);
  for (const positions of [[], [{ output: 'DP-1', x: 0, y: 0 }],
    [{ output: 'DP-1', x: 0, y: 0 }, { output: 'DP-1', x: 1440, y: 0 }],
    [{ output: 'DP-1', x: 0, y: 0 }, { output: 'MISSING', x: 1440, y: 0 }],
    [{ output: 'DP-1', x: 0.5, y: 0 }, { output: 'DP-2', x: 1440, y: 0 }],
    [{ output: 'DP-1', x: 0, y: 0 }, { output: 'DP-2', x: 1000, y: 0 }],
    [{ output: 'DP-1', x: 0, y: 0 }, { output: 'DP-2', x: 3000, y: 0 }],
    [{ output: 'DP-1', x: 0, y: 0 }, { output: 'DP-2', x: 1440, y: 2560 }],
  ]) {
    assert.notEqual((await f.run('arrange', JSON.stringify(positions))).code, 0);
    await f.unchanged();
    await f.noPending();
  }
  assert.doesNotMatch(await readFile(path.join(f.home, 'calls'), 'utf8'), /reload/);
});

test('arrangement rejects accepted-but-ineffective compositor positioning and restores the layout', async t => {
  const f = await fixture(t, { control: { ignorePosition: true } });
  const result = await f.run('arrange', JSON.stringify([{ output: 'DP-1', x: 1920, y: 0 }, { output: 'DP-2', x: 0, y: 0 }]));
  assert.match(result.stderr, /verification failed/);
  await f.unchanged();
  await f.noPending();
});

test('pending trials permit focus without changing settings and report conflicts with a distinct status', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  const config = await readFile(f.config, 'utf8');
  const lua = await readFile(f.generated, 'utf8');
  await f.ok('focus', 'DP-2');
  assert.equal((await f.json(path.join(f.home, 'live.json')))[1].focused, true);
  assert.equal(await readFile(f.config, 'utf8'), config);
  assert.equal(await readFile(f.generated, 'utf8'), lua);
  assert.equal((await f.run('disable', 'DP-2')).code, 75);
  assert.equal((await f.json(f.pending)).token, pending.token);
  await f.ok('revert', pending.token);
  assert.equal((await f.run('confirm', pending.token)).code, 77);
  assert.equal((await f.run('revert', pending.token)).code, 77);
  await f.unchanged();
});

test('first-run diagnostics stay on stderr and state stdout remains valid JSON', async t => {
  const f = await fixture(t);
  await rm(f.config);
  const result = await f.ok('state', '--json');
  assert.match(result.stderr, /created/);
  const state = JSON.parse(result.stdout);
  assert.equal(state.monitors.length, 2);
  assert.equal(state.refreshPending, null);
});


test('rollback retains recovery data until the original live mode is restored', async t => {
  const f = await fixture(t)
  await f.ok('refresh', 'DP-1', '240')
  await f.stopWatchdog()
  const pending = await f.json(f.pending)
  await f.control({failure: 'verify'})
  const failed = await f.run('revert', pending.token)
  assert.notEqual(failed.code, 0)
  assert.equal((await f.json(f.pending)).reverting, true)
  assert.equal((await f.json(path.join(f.home, 'live.json')))[0].refreshRate, 240)
  await f.control({})
  await f.ok('state', '--json')
  await f.noPending()
  assert.equal((await f.json(path.join(f.home, 'live.json')))[0].refreshRate, 60)
})

test('first-run adoption preserves existing monitor positions on apply', async t => {
  const f = await fixture(t)
  await rm(f.config)
  await f.ok('state', '--json')
  await f.ok('apply')
  const live = await f.json(path.join(f.home, 'live.json'))
  assert.deepEqual(live.map(m => [m.x, m.y]), f.live.map(m => [m.x, m.y]))
})

test('verified layouts are saved per monitor set and recovery is a reversible trial', async t => {
  const f = await fixture(t)
  await f.ok('apply')
  const saved = path.join(f.stateDir, 'working-layouts.json')
  const history = await f.json(saved)
  assert.equal(history.length, 1)
  await f.ok('refresh', 'DP-1', '240')
  assert.deepEqual(await f.json(saved), history, 'unconfirmed trials cannot replace the recovery point')
  await f.ok('revert', (await f.json(f.pending)).token)
  const changed = f.monitors.map(m => ({...m}))
  changed[0].mode = '3840x2160@120.00'
  await writeFile(f.config, JSON.stringify(changed))
  await f.ok('recover')
  assert.equal((await f.json(f.config))[0].mode, 'preferred')
  await f.ok('revert', (await f.json(f.pending)).token)
  assert.equal((await f.json(f.config))[0].mode, '3840x2160@120.00')
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify([f.live[0]]))
  await f.ok('apply')
  assert.equal((await f.json(saved)).length, 2)
})

for (const control of [{}, {failure: 'reload', failGenerated: true}]) {
  test(`returning middle monitor finds room after its slot was closed; ${control.failure || 'success'}`, async t => {
    const monitors = [
      {output: 'DP-1', mode: '1920x1080@60.00', scale: 1, position: '0x0'},
      {output: 'DP-2', mode: '1920x1080@60.00', scale: 1, position: '1920x0'},
      {output: 'DP-3', mode: '1920x1080@60.00', scale: 1, position: '1920x0'},
    ];
    const live = monitors.map((m, i) => ({name: m.output, width: i === 1 ? 0 : 1920,
      height: i === 1 ? 0 : 1080, scale: 1, transform: 0, x: i ? 1920 : 0, y: 0,
      refreshRate: 60, disabled: i === 1, availableModes: ['1920x1080@60.00Hz']}));
    const f = await fixture(t, {monitors, live, disabled: ['DP-2'], control});
    const result = await f.run('enable', 'DP-2');
    if (control.failure) {
      assert.notEqual(result.code, 0);
      assert.deepEqual(await f.json(f.config), monitors);
      assert.equal(await readFile(f.generated, "utf8"), f.originalLua);
      assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, ['DP-2']);
    } else {
      assert.equal(result.code, 0, result.stderr);
      const actual = await f.json(path.join(f.home, 'live.json'));
      assert.equal(actual[0].x, 0);
      assert.equal(actual[1].x, 1920);
      assert.equal(actual[2].x, 3840);
      assert.equal(actual[1].disabled, false);
      assert.equal(JSON.parse((await f.ok('state', '--json')).stdout).overlaps.length, 0);
    }
  });
}

test('returning monitor in a mixed-scale vertical layout uses a free touching edge', async t => {
  const monitors = [
    {output: 'DP-1', mode: '3840x2160@60.00', scale: 2, transform: 1, position: '-1080x0'},
    {output: 'DP-2', mode: '1920x1080@60.00', scale: 1, position: '-1080x1920'},
    {output: 'DP-3', mode: '1920x1080@60.00', scale: 1, position: '-1080x1920'},
  ];
  const live = monitors.map((m, i) => ({name: m.output, width: i === 0 ? 3840 : i === 1 ? 0 : 1920,
    height: i === 0 ? 2160 : i === 1 ? 0 : 1080, scale: m.scale, transform: m.transform || 0,
    x: -1080, y: i ? 1920 : 0, refreshRate: 60, disabled: i === 1,
    availableModes: [i === 0 ? '3840x2160@60.00Hz' : '1920x1080@60.00Hz']}));
  const f = await fixture(t, {monitors, live, disabled: ['DP-2']});
  await f.ok('enable', 'DP-2');
  const actual = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual([actual[0].x, actual[0].y], [-1080, 0]);
  assert.deepEqual([actual[2].x, actual[2].y], [-1080, 1920]);
  assert.equal(actual[1].disabled, false);
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.deepEqual(state.overlaps, []);
  const m = actual[1], a = actual[2];
  assert.ok(m.x + 1920 === a.x || a.x + 1920 === m.x || m.y + 1080 === a.y || a.y + 1080 === m.y);
});

test('a wedged driver (enabled monitor stuck modeless) is bounced and recovered, not rolled back', async t => {
  const f = await fixture(t, { disabled: ['DP-2'], control: { failure: 'wedge', wedgeTarget: 'DP-2' } });
  const result = await f.ok('enable', 'DP-2');
  assert.match(result.stderr, /GPU rejected the modeset for: DP-2/);
  assert.match(result.stderr, /recovered the wedged display output without a reboot/);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.equal(liveNow[1].disabled, false);
  assert.equal(liveNow[1].width, 1920);
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, []);
});

test('an unrecoverable wedge rolls back cleanly and names the driver as the cause', async t => {
  // A wedge that never heals (persistent modeless state) must roll back.
  const f = await fixture(t, { disabled: ['DP-2'], control: { failure: 'wedge', wedgeTarget: 'DP-2', wedgeForever: true } });
  const result = await f.run('enable', 'DP-2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /driver rejected the layout \(GPU wedge\)/);
  assert.match(result.stderr, /verification failed/);
  // The toggle reverted to the exact pre-attempt state: DP-2 stays off.
  assert.deepEqual((await f.json(f.config)).map(m => m.output), ['DP-1', 'DP-2']);
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, ['DP-2']);
});

test('enabling a monitor bounces it so clients re-layout with fresh scale/origin', async t => {
  const f = await fixture(t, { disabled: ['DP-2'] });
  f.live[1].disabled = true; f.live[1].width = f.live[1].height = 0;
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  await f.ok('enable', 'DP-2');
  const bounces = (await readFile(path.join(f.home, 'bounces'), 'utf8')).trim().split('\n');
  assert.deepEqual(bounces, ['DP-2 off', 'DP-2 on']);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.equal(liveNow[1].disabled, false);
  assert.deepEqual([liveNow[1].x, liveNow[1].y], [0, 0]);
});

test('a scale change bounces exactly the changed monitor, not the untouched one', async t => {
  const f = await fixture(t);
  // Scaling the right-hand monitor reflows nothing to its left, so only it
  // changes position/scale and only it may bounce.
  await f.ok('scale', 'Side', '2');
  const bounces = (await readFile(path.join(f.home, 'bounces'), 'utf8')).trim().split('\n');
  assert.deepEqual(bounces, ['DP-2 off', 'DP-2 on']);
});

test('an unchanged apply performs no bounces', async t => {
  const f = await fixture(t);
  await f.ok('apply');
  await assert.rejects(readFile(path.join(f.home, 'bounces')), { code: 'ENOENT' });
});

test('state polls never rewrite unchanged config or state files', async t => {
  // Regression: [[ a != $b ]] treats the RHS as a glob pattern, so JSON with
  // brackets always "differed" and every poll rewrote both files.
  const f = await fixture(t);
  const stateBefore = await readFile(path.join(f.stateDir, 'state.json'), 'utf8');
  await f.ok('state', '--json');
  await f.ok('state', '--json');
  await f.unchanged();
  assert.equal(await readFile(path.join(f.stateDir, 'state.json'), 'utf8'), stateBefore);
});

test('move pins an explicit position and verifies the applied layout', async t => {
  const f = await fixture(t);
  const result = await f.ok('move', 'DP-2', '1920x0');
  assert.match(result.stdout, /Side \(DP-2\) at 1920x0/);
  const cfg = await f.json(f.config);
  assert.equal(cfg.find(m => m.output === 'DP-2').position, '1920x0');
  const lua = await readFile(f.generated, 'utf8');
  assert.match(lua, /output = "DP-2", mode = "1920x1080@60", position = "1920x0"/);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual([liveNow[1].x, liveNow[1].y], [1920, 0]);
});

test('relative move places a monitor against its reference edge', async t => {
  const f = await fixture(t);
  // DP-1 sits at -1440x100 (1440x2560 logical, rotated); DP-2 is 1920x1080.
  const result = await f.ok('move', 'DP-2', 'above', 'DP-1');
  assert.match(result.stdout, /Side \(DP-2\) at -1440x-980/);
  const cfg = await f.json(f.config);
  assert.equal(cfg.find(m => m.output === 'DP-2').position, '-1440x-980');
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual([liveNow[1].x, liveNow[1].y], [-1440, -980]);
});

test('layout verbs refuse bad targets and leave config and layout untouched', async t => {
  const f = await fixture(t);
  const cases = [
    [['move', 'DP-1', 'above', 'DP-1'], /relative to itself/],
    [['move', 'DP-1', 'above', 'DP-9'], /unknown monitor: DP-9/],
    [['move', 'DP-1', 'next-to', 'DP-2'], /unknown direction: next-to/],
    [['swap', 'DP-1', 'DP-1'], /cannot swap DP-1 with itself/],
    [['toggle', ''], /monitor id must not be empty/],
    [['enable', ''], /monitor id must not be empty/],
    [['focus', ''], /monitor id must not be empty/],
  ];
  for (const [args, pattern] of cases) {
    const result = await f.run(...args);
    assert.equal(result.code, 1, args.join(' '));
    assert.match(result.stderr, pattern, args.join(' '));
  }
  await f.unchanged();
});

test('relative move requires both monitors connected and enabled', async t => {
  const f = await fixture(t, { disabled: ['DP-2'] });
  const result = await f.run('move', 'DP-1', 'below', 'DP-2');
  assert.equal(result.code, 1);
  assert.match(result.stderr, /connected and enabled/);
  await f.unchanged();
});

test('swap exchanges pack order and clears pins on both monitors', async t => {
  const f = await fixture(t);
  const result = await f.ok('swap', 'DP-1', 'DP-2');
  assert.match(result.stdout, /swapped DP-1 and DP-2 in the packing order/);
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => m.output), ['DP-2', 'DP-1']);
  assert.ok(cfg.every(m => !('position' in m)), 'pins cleared');
  const lua = await readFile(f.generated, 'utf8');
  assert.match(lua, /output = "DP-2", mode = "1920x1080@60", position = "0x0"/);
  assert.match(lua, /output = "DP-1", mode = "3840x2160@60\.00", position = "1920x0"/);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual([liveNow[1].x, liveNow[0].x], [0, 1920]);
});

test('pack clears all pins and packs left-to-right in config order', async t => {
  const f = await fixture(t);
  const result = await f.ok('pack');
  assert.match(result.stdout, /positions cleared; monitors pack left-to-right in config order/);
  const cfg = await f.json(f.config);
  assert.ok(cfg.every(m => !('position' in m)), 'pins cleared');
  const lua = await readFile(f.generated, 'utf8');
  assert.match(lua, /output = "DP-1", mode = "3840x2160@60\.00", position = "0x0"/);
  assert.match(lua, /output = "DP-2", mode = "1920x1080@60", position = "1440x0"/);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual([liveNow[0].x, liveNow[1].x], [0, 1440]);
});

// --- Rotation --------------------------------------------------------------
const row = (n, extra = {}) => Array.from({length: n}, (_, i) => ({
  output: `DP-${i + 1}`, mode: '1920x1080@60.00', scale: 1, transform: 0, position: `${i * 1920}x0`, ...extra}));
const liveOf = monitors => monitors.map(m => {
  const [x, y] = m.position.split('x').map(Number);
  return {name: m.output, width: 1920, height: 1080, scale: 1, transform: m.transform || 0, x, y,
    refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz']};
});
// Apply once so the generated rules describe every monitor; revert must
// restore this exact baseline.
async function rotationFixture(t, options) {
  const f = await fixture(t, options);
  await f.ok('apply');
  const config = await readFile(f.config, 'utf8'), lua = await readFile(f.generated, 'utf8');
  f.unchanged = async () => {
    assert.equal(await readFile(f.config, 'utf8'), config);
    assert.equal(await readFile(f.generated, 'utf8'), lua);
  };
  return f;
}
const liveBox = async (f, name) => {
  const m = (await f.json(path.join(f.home, 'live.json'))).find(m => m.name === name);
  return [m.x, m.y, m.transform];
};

test('rotating the middle of a row pivots it and slides right-hand neighbours to stay touching', async t => {
  const monitors = row(3);
  const f = await rotationFixture(t, {monitors, live: liveOf(monitors)});
  const result = await f.ok('rotate', '2', '90');
  assert.match(result.stdout, /DP-2 refresh rotation:1 pending/);
  assert.deepEqual(await liveBox(f, 'DP-1'), [0, 0, 0]);
  assert.deepEqual(await liveBox(f, 'DP-2'), [1920, -420, 1]);
  assert.deepEqual(await liveBox(f, 'DP-3'), [3000, 0, 0]);
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.refreshPending.kind, 'rotation');
  assert.equal(state.refreshPending.output, 'DP-2');
  assert.deepEqual(state.overlaps, []);
  assert.equal(state.monitors[1].transform, 1);
  assert.equal(state.monitors[1].liveTransform, 1);
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => [m.position, m.transform, m.scale, m.mode]), [
    ['0x0', 0, 1, '1920x1080@60.00'], ['1920x-420', 1, 1, '1920x1080@60.00'], ['3000x0', 0, 1, '1920x1080@60.00']]);
  await f.ok('revert', (await f.json(f.pending)).token);
  await f.unchanged();
  await f.noPending();
  assert.deepEqual(await liveBox(f, 'DP-3'), [3840, 0, 0]);
});

test('a kept rotation persists in config and generated rules', async t => {
  const f = await rotationFixture(t);
  // DP-1 is portrait (1440x2560 logical) left of DP-2; landscape is 2560x1440.
  await f.ok('rotate', 'Main', '0');
  const token = (await f.json(f.pending)).token;
  await f.ok('confirm', token);
  await f.noPending();
  const cfg = await f.json(f.config);
  assert.equal(cfg[0].transform, 0);
  assert.equal(cfg[0].position, '-1440x660');
  assert.equal(cfg[1].position, '1120x0');
  const lua = await readFile(f.generated, 'utf8');
  assert.match(lua, /output = "DP-1", mode = "3840x2160@60.00", position = "-1440x660", scale = 1.5, transform = 0/);
  assert.match(lua, /output = "DP-2", mode = "1920x1080@60", position = "1120x0", scale = 1, transform = 0/);
});

test('a vertical stack rotates about the centre and pushes lower desktops down', async t => {
  const monitors = [
    {output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0'},
    {output: 'DP-2', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x1080'}];
  const f = await rotationFixture(t, {monitors, live: liveOf(monitors)});
  await f.ok('rotate', 'DP-1', '270');
  assert.deepEqual(await liveBox(f, 'DP-1'), [420, 0, 3]);
  assert.deepEqual(await liveBox(f, 'DP-2'), [0, 1920, 0]);
});

test('a half turn keeps the footprint and moves nothing', async t => {
  const monitors = row(2);
  const f = await rotationFixture(t, {monitors, live: liveOf(monitors)});
  await f.ok('rotate', 'DP-1', '180');
  assert.deepEqual(await liveBox(f, 'DP-1'), [0, 0, 2]);
  assert.deepEqual(await liveBox(f, 'DP-2'), [1920, 0, 0]);
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => m.position), ['0x0', '1920x0']);
});

test('a stranded pivot in an L layout takes the nearest free touching edge', async t => {
  const monitors = [
    {output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0'},
    {output: 'DP-2', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '1920x0'},
    {output: 'DP-3', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x1080'}];
  const f = await rotationFixture(t, {monitors, live: liveOf(monitors)});
  await f.ok('rotate', 'DP-2', '90');
  assert.deepEqual(await liveBox(f, 'DP-1'), [0, 0, 0]);
  assert.deepEqual(await liveBox(f, 'DP-2'), [1920, -420, 1]);
  assert.deepEqual(await liveBox(f, 'DP-3'), [0, 1080, 0]);
  assert.deepEqual(JSON.parse((await f.ok('state', '--json')).stdout).overlaps, []);
});

test('rotation values: next/prev turn by 90°, degrees keep mirroring, t0–t7 are raw', async t => {
  const monitors = row(2, {});
  monitors[0].transform = 5;
  const live = liveOf(monitors);
  const f = await rotationFixture(t, {monitors, live});
  // Degrees keep the mirror bit: 90° on a flipped panel is transform 5 → already there.
  assert.match((await f.ok('rotate', 'DP-1', '90')).stdout, /already at that rotation/);
  await f.noPending();
  for (const [value, expected] of [['next', 6], ['prev', 4], ['t2', 2], ['270', 7], ['Normal', 4]]) {
    await f.ok('rotate', 'DP-1', value);
    assert.equal((await f.json(f.config))[0].transform, expected, value);
    await f.ok('revert', (await f.json(f.pending)).token);
  }
  await f.unchanged();
});

test('rotation refuses bad values, unknown, disabled and pending targets without writes', async t => {
  const f = await fixture(t, {disabled: ['DP-2']});
  f.live[1] = {...f.live[1], disabled: true, width: 0, height: 0};
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  for (const [args, message] of [[['DP-1', '45'], /rotation must be/], [['DP-1', 't8'], /rotation must be/],
    [['NOPE', '90'], /unknown monitor/], [['DP-2', '90'], /connected and active to rotate/]]) {
    const result = await f.run('rotate', ...args);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, message);
    await f.unchanged();
    await f.noPending();
  }
  assert.equal((await f.run('rotate', 'DP-1')).code, 1);
  await f.ok('rotate', 'DP-1', '0');
  assert.equal((await f.run('rotate', 'DP-1', '180')).code, 75);
  await f.ok('revert', (await f.json(f.pending)).token);
  await f.unchanged();
});

// --- Review fixes: rollback terminal state, safe bounce, Keep window, state integrity

test('pre-existing compositor config errors do not block apply, a trial or its rollback', async t => {
  const f = await fixture(t, { control: { configerrors: ['pre-existing unrelated error'] } });
  await f.ok('apply');
  const appliedLua = await readFile(f.generated, 'utf8');
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  assert.deepEqual(pending.baselineErrors, ['pre-existing unrelated error']);
  assert.equal(JSON.parse((await f.ok('state', '--json')).stdout).refreshPending.token, pending.token);
  await f.ok('revert', pending.token);
  assert.equal(await readFile(f.config, 'utf8'), f.originalConfig);
  assert.equal(await readFile(f.generated, 'utf8'), appliedLua);
  await f.noPending();
});

test('persistent rollback failure stalls after the attempt cap; state polls stop reloading and revert retries', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  await f.control({ failure: 'always-reload' });
  await f.setPending({ ...pending, expiresAt: Math.floor(Date.now() / 1000) - 1 });
  const reloads = async () => (await readFile(path.join(f.home, 'calls'), 'utf8'))
    .split('\n').filter(call => call === 'reload').length;
  const failures = async () => (await readFile(path.join(f.home, 'reload-failures'), 'utf8').catch(() => ''))
    .trim().split('\n').filter(Boolean).length;
  // Wait for the recorded terminal state, not just the reload attempts: the
  // pending file is updated right after each failed reload.
  await waitFor(async () => {
    const value = await f.json(f.pending).catch(() => null);
    return value?.stalled === true;
  }, 15000);
  assert.ok(await failures() >= 3);
  const stalled = await f.json(f.pending);
  assert.equal(stalled.stalled, true);
  assert.equal(stalled.rollbackAttempts, 3);
  assert.equal(stalled.reverting, true);
  const afterStall = await reloads();
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.equal(await reloads(), afterStall, 'the watchdog must stop reloading once stalled');
  for (let attempt = 0; attempt < 2; attempt++) {
    const state = JSON.parse((await f.ok('state', '--json')).stdout);
    assert.equal(state.refreshPending.reverting, true);
  }
  assert.equal(await reloads(), afterStall, 'state polls must not retry a stalled rollback');
  await f.control({});
  await f.ok('revert', pending.token);
  await f.unchanged();
  await f.noPending();
});

test('the Keep window starts after reload, verification and bounce complete', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const returned = Math.floor(Date.now() / 1000);
  const pending = await f.json(f.pending);
  assert.ok(pending.expiresAt >= returned + 19, `expiresAt ${pending.expiresAt} < return ${returned} + 19`);
  assert.ok(pending.expiresAt <= returned + 21, `expiresAt ${pending.expiresAt} > return ${returned} + 21`);
  await f.ok('revert', pending.token);
});

test('Keep finalizes even when the recovery snapshot is corrupt, oversized or unwritable', async t => {
  for (const content of ['not json', ' '.repeat(1048577)]) {
    const f = await fixture(t);
    await f.ok('refresh', 'DP-1', '240');
    const pending = await f.json(f.pending);
    await writeFile(path.join(f.stateDir, 'working-layouts.json'), content);
    const result = await f.ok('confirm', pending.token);
    assert.match(result.stderr, /ignoring invalid .*working-layouts\.json/);
    await f.noPending();
    assert.equal((await f.json(path.join(f.stateDir, 'working-layouts.json'))).length, 1);
    assert.equal((await f.json(f.config))[0].mode, '3840x2160@240.00');
  }
  // A snapshot that cannot be written must not block Keep either.
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  const decoy = path.join(f.home, 'snapshot-decoy');
  await writeFile(decoy, 'do not touch');
  await symlink(decoy, path.join(f.stateDir, 'working-layouts.json'));
  const kept = await f.ok('confirm', pending.token);
  assert.match(kept.stderr, /recovery snapshot could not be saved/);
  await f.noPending();
  assert.equal(await readFile(decoy, 'utf8'), 'do not touch');
  assert.equal((await f.json(f.config))[0].mode, '3840x2160@240.00');
});

test('valid JSON with the wrong state shape is ignored with a warning and defaulted', async t => {
  const f = await fixture(t);
  const stateFile = path.join(f.stateDir, 'state.json');
  for (const content of ['[]', '{"disabled":"DP-1"}', '{"disabled":[1]}', 'null']) {
    await writeFile(stateFile, content);
    const result = await f.ok('state', '--json');
    assert.match(result.stderr, /ignoring invalid .*state\.json/, content);
    assert.equal(JSON.parse(result.stdout).monitors[0].desiredEnabled, true, content);
  }
  await writeFile(stateFile, '{"disabled":"DP-1"}');
  await f.ok('disable', 'DP-2');
  assert.deepEqual((await f.json(stateFile)).disabled, ['DP-2']);
  await f.ok('enable', 'DP-2');
  assert.deepEqual((await f.json(stateFile)).disabled, []);
});

test('a failing backup producer cannot commit an empty state file', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  const stateFile = path.join(f.stateDir, 'state.json');
  const before = await readFile(stateFile, 'utf8');
  await f.setPending({ ...pending, expiresAt: Math.floor(Date.now() / 1000) - 1, state: '' });
  const result = await f.run('revert', pending.token);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /refusing to write empty content/);
  assert.match(result.stderr, /rollback could not restore both files/);
  assert.equal(await readFile(stateFile, 'utf8'), before, 'empty state must not be committed');
  assert.equal(await readFile(f.config, 'utf8'), f.originalConfig);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
  // A repaired record still restores normally.
  await f.setPending({ ...pending, expiresAt: Math.floor(Date.now() / 1000) - 1 });
  await f.ok('revert', pending.token);
  await f.unchanged();
  await f.noPending();
});

test('scale-trial refuses a configured mode without a refresh rate instead of awk division by zero', async t => {
  const monitors = [{ output: 'DP-1', alias: 'Main', mode: '1920x1080', scale: 1, transform: 0, position: '0x0' }];
  const live = [{ name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
    refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] }];
  const f = await fixture(t, { monitors, live });
  const result = await f.run('scale-trial', 'Main', '2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /no refresh rate/);
  assert.doesNotMatch(result.stderr, /division by zero|awk:/);
  await f.unchanged();
  await f.noPending();
});

test('clean scale never exceeds the validator maximum of 5', async t => {
  const monitors = [{ output: 'DP-1', alias: 'Main', mode: '2256x1504@60', scale: 1, transform: 0, position: '0x0' }];
  const live = [{ name: 'DP-1', width: 2256, height: 1504, scale: 1, transform: 0, x: 0, y: 0,
    refreshRate: 60, disabled: false, availableModes: ['2256x1504@60.00Hz'] }];
  const f = await fixture(t, { monitors, live });
  const result = await f.ok('scale', 'Main', '5');
  assert.match(result.stdout, /scale 4\.7/);
  const scale = (await f.json(f.config))[0].scale;
  assert.equal(scale, 4.7);
  assert.ok(scale <= 5, 'a derived scale must stay within the validator range');
  assert.ok(scale >= 0.25);
});

test('confirm refuses a pending change with no recorded verification target', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  assert.ok(Array.isArray(pending.appliedExpected));
  const { appliedExpected, ...withoutTarget } = pending;
  await f.setPending(withoutTarget);
  const result = await f.run('confirm', pending.token);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /no recorded verification target/);
  assert.equal((await f.json(f.config))[0].mode, '3840x2160@240.00');
  // A present-but-malformed target invalidates the whole transaction.
  await f.setPending({ ...pending, appliedExpected: 'nope' });
  const bad = await f.run('state', '--json');
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /invalid pending refresh transaction/);
  await f.setPending(pending);
  await f.ok('revert', pending.token);
  await f.unchanged();
  await f.noPending();
});

test('migrate refuses a layout containing Lua block comments', async t => {
  const f = await fixture(t);
  const blockCommented = '-- previous generated layout\n--[[ old rules\n'
    + 'hl.monitor({ output = "DP-1", mode = "3840x2160@60.00", position = "-1440x100", scale = 1.5, transform = 1 })\n'
    + ']]\n';
  await writeFile(f.generated, blockCommented);
  const result = await f.run('migrate');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /block comments/);
  assert.equal(await readFile(f.generated, 'utf8'), blockCommented);
});

test('usage prints only the usage block, with the current verbs and files', async t => {
  const f = await fixture(t);
  const result = await f.run();
  assert.equal(result.code, 1);
  const lines = result.stdout.split('\n').filter(line => line.trim());
  assert.ok(lines.length > 20 && lines.length < 45, `usage block has ${lines.length} lines`);
  for (const expected of ['state [--json]', 'plan [--json]', 'toggle <id>', 'only <id>...',
    'enable-all', 'scale-trial',
    'rotate <id> <0|90|180|270|next|prev|t0–t7>', 'confirm <token>', 'revert <token>',
    'apply', 'recover', 'migrate', 'config order', 'night-light.json',
    'working-layouts.json', 'refresh-pending.json']) {
    assert.ok(result.stdout.includes(expected), `usage is missing: ${expected}`);
  }
  assert.doesNotMatch(result.stdout, /set -euo pipefail|^die\(\)/m);
});

test('a two-display change bounces one output at a time and never blanks both', async t => {
  const f = await fixture(t);
  // `pack` changes both positions in one ordinary apply.
  await f.ok('pack');
  const bounces = (await readFile(path.join(f.home, 'bounces'), 'utf8')).trim().split('\n');
  assert.deepEqual(bounces, ['DP-1 off', 'DP-1 on', 'DP-2 off', 'DP-2 on']);
  let poweredOff = 0;
  for (const bounce of bounces) {
    poweredOff += bounce.endsWith(' off') ? 1 : -1;
    assert.ok(poweredOff <= 1, `two displays were disabled at once: ${bounces.join(', ')}`);
  }
});

test('a single-display scale change skips the client-refresh bounce', async t => {
  const monitors = [{ output: 'DP-1', alias: 'Main', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0' }];
  const live = [{ name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
    refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] }];
  const f = await fixture(t, { monitors, live });
  await f.ok('scale', 'Main', '2');
  await assert.rejects(readFile(path.join(f.home, 'bounces')), { code: 'ENOENT' });
  assert.equal((await f.json(f.config))[0].scale, 2);
});

test('a failed re-enable after the bounce falls back to a reload and rolls back if that fails', async t => {
  const f = await fixture(t, { control: { failReenable: 'DP-1', failReloadAt: 2 } });
  const result = await f.run('scale', 'Main', '2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /could not re-enable DP-1/);
  assert.match(result.stderr, /scale reverted/);
  assert.deepEqual(await f.json(f.config), f.monitors);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
});

test('a bounce that leaves the wrong layout rolls the change back', async t => {
  const f = await fixture(t, { control: { bounceShift: 40 } });
  const result = await f.run('scale', 'Main', '2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /layout changed during the client-refresh bounce/);
  assert.match(result.stderr, /scale reverted/);
  assert.deepEqual(await f.json(f.config), f.monitors);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
});

test('the watchdog survives an unreadable pending transaction and still rolls back', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  const { pid } = await f.json(path.join(f.stateDir, 'refresh-watchdog.json'));
  await writeFile(f.pending, '{}');
  await new Promise(resolve => setTimeout(resolve, 2500));
  assert.doesNotThrow(() => process.kill(pid, 0), 'the watchdog must stay alive when pending is unreadable');
  await f.setPending({ ...pending, expiresAt: Math.floor(Date.now() / 1000) - 1 });
  await waitFor(() => readFile(f.pending).then(() => false, error => error.code === 'ENOENT'), 15000);
  await f.unchanged();
});

test('the watchdog closes its lock descriptor on a busy-lock retry instead of leaking FDs', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  await f.stopWatchdog();
  const holder = spawn('/usr/bin/flock', ['-x', path.join(f.stateDir, 'lock'), 'sleep', '20'], { stdio: 'ignore' });
  t.after(() => { try { holder.kill('SIGKILL'); } catch {} });
  await new Promise(resolve => setTimeout(resolve, 300));
  const watchdog = f.start('_refresh-watchdog', pending.token);
  t.after(() => { try { watchdog.child.kill('SIGKILL'); } catch {} });
  // The first lock attempt opens the descriptor and blocks on the busy lock.
  await waitFor(async () => (await f.lockFailures(watchdog.child.pid)) >= 1, 8000);
  // After that attempt fails it must close the descriptor, not accumulate one
  // per retry; the next attempt opens a fresh one a second later.
  await waitFor(async () => (await f.lockFailures(watchdog.child.pid)) === 0, 10000);
  watchdog.child.kill('SIGKILL');
  holder.kill('SIGKILL');
  await watchdog.done.catch(() => {});
});

test('a NEW compositor config error still fails apply even when errors pre-existed', async t => {
  const f = await fixture(t, {
    control: { configerrors: ['pre-existing unrelated error'], newConfigerrors: ['introduced by this apply'] },
  });
  const result = await f.run('scale', 'Main', '2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /compositor configerrors: .*introduced by this apply/);
  assert.match(result.stderr, /scale reverted/);
  assert.deepEqual(await f.json(f.config), f.monitors);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
  await f.noPending();
});

test('a NEW compositor error during rollback fails the rollback instead of being accepted', async t => {
  const f = await fixture(t, { control: { configerrors: ['pre-existing unrelated error'] } });
  await f.ok('refresh', 'DP-1', '240');
  const pending = await f.json(f.pending);
  assert.deepEqual(pending.baselineErrors, ['pre-existing unrelated error']);
  await f.control({ configerrors: ['pre-existing unrelated error', 'new error during rollback'] });
  const failed = await f.run('revert', pending.token);
  assert.notEqual(failed.code, 0);
  assert.match(failed.stderr, /previous files restored, but rollback reload failed/);
  assert.equal((await f.json(f.pending)).reverting, true);
  await f.control({ configerrors: ['pre-existing unrelated error'] });
  await f.ok('revert', pending.token);
  await f.unchanged();
  await f.noPending();
});

// --- Review round 2: identity reconciliation, footprint reflow, rotation search, move/swap

test('identity reconciliation rebinds swapped connectors and moves off-state with the monitor', async t => {
  const identityA = { make: 'Dell', model: 'U2720Q', serial: 'AAA' };
  const identityB = { make: 'LG', model: '27GN950', serial: 'BBB' };
  const monitors = [
    { output: 'DP-1', alias: 'Main', mode: 'preferred', mode_w: 3840, mode_h: 2160,
      scale: 1.5, transform: 1, position: '-1440x100', identity: identityA },
    { output: 'DP-2', alias: 'Side', mode: '1920x1080@60', scale: 1, transform: 0,
      position: '0x0', identity: identityB },
  ];
  const live = [
    { name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'], ...identityB },
    { name: 'DP-2', width: 3840, height: 2160, scale: 1.5, transform: 1, x: -1440, y: 100,
      refreshRate: 60, disabled: false, availableModes: advertised, ...identityA },
  ];
  const f = await fixture(t, { monitors, live, disabled: ['DP-1'] });
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors.length, 2);
  assert.equal(state.monitors[0].output, 'DP-2', 'A now lives on DP-2');
  assert.equal(state.monitors[0].alias, 'Main', 'settings follow the monitor');
  assert.equal(state.monitors[0].configuredScale, 1.5);
  assert.equal(state.monitors[0].desiredEnabled, false, 'off-state follows the monitor');
  assert.equal(state.monitors[1].output, 'DP-1');
  assert.equal(state.monitors[1].alias, 'Side');
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => m.output), ['DP-2', 'DP-1']);
  assert.equal(cfg[0].previousOutput, undefined, 'rebind markers are cleaned up');
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, ['DP-2']);
  await f.ok('apply');
  assert.match(await readFile(f.generated, 'utf8'), /output = "DP-2", disabled = true/);
});

test('a different monitor on a known connector is re-keyed instead of erroring', async t => {
  const oldIdentity = { make: 'Dell', model: 'U2720Q', serial: 'AAA' };
  const newIdentity = { make: 'LG', model: '27GN950', serial: 'CCC' };
  const monitors = [{ output: 'DP-1', alias: 'Main', mode: '1920x1080@60', scale: 1,
    transform: 0, position: '0x0', identity: oldIdentity }];
  const live = [{ name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0,
    x: 0, y: 0, refreshRate: 60, disabled: false,
    availableModes: ['1920x1080@60.00Hz'], ...newIdentity }];
  const f = await fixture(t, { monitors, live });
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors[0].output, 'DP-1');
  assert.equal(state.monitors[0].alias, 'Main', 'layout settings are kept');
  assert.deepEqual((await f.json(f.config))[0].identity, newIdentity);
  // The panel stays usable and the replacement monitor is applied.
  await f.ok('apply');
  assert.equal((await f.json(path.join(f.home, 'live.json')))[0].width, 1920);
});

test('identical monitors sharing one identity fall back to connector matching without error', async t => {
  const identity = { make: 'Acer', model: 'PE270K', serial: 'DUPLICATE' };
  const monitors = row(2);
  monitors[0].identity = identity;
  monitors[1].identity = identity;
  const live = liveOf(monitors).map(m => ({ ...m, ...identity }));
  const f = await fixture(t, { monitors, live });
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.equal(state.monitors.length, 2);
  assert.deepEqual(state.monitors.map(m => m.output), ['DP-1', 'DP-2']);
  assert.deepEqual((await f.json(f.config)).map(m => m.identity), [identity, identity]);
  await f.ok('apply');
});

test('a row footprint grow reflows neighbours instead of refusing', async t => {
  const monitors = row(3);
  const f = await fixture(t, { monitors, live: liveOf(monitors) });
  await f.ok('scale', '1', '0.5');
  const cfg = await f.json(f.config);
  assert.equal(cfg[0].scale, 0.5);
  assert.deepEqual(cfg.map(m => m.position), ['0x-540', '3840x0', '5760x0']);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual(liveNow.map(m => m.x), [0, 3840, 5760]);
  assert.deepEqual(JSON.parse((await f.ok('state', '--json')).stdout).overlaps, []);
});

test('a row footprint shrink keeps the edges touching', async t => {
  const monitors = row(3);
  const f = await fixture(t, { monitors, live: liveOf(monitors) });
  await f.ok('scale', '1', '2');
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => m.position), ['0x270', '960x0', '2880x0']);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual(liveNow.map(m => m.x), [0, 960, 2880]);
  assert.deepEqual(JSON.parse((await f.ok('state', '--json')).stdout).overlaps, []);
});

test('a column footprint change keeps the top edge and slides lower desktops', async t => {
  const monitors = [
    { output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0' },
    { output: 'DP-2', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x1080' },
  ];
  const f = await fixture(t, { monitors, live: liveOf(monitors) });
  await f.ok('scale', '2', '2');
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => m.position), ['0x0', '480x1080']);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual([liveNow[1].x, liveNow[1].y], [480, 1080]);
  assert.deepEqual(JSON.parse((await f.ok('state', '--json')).stdout).overlaps, []);
});

test('an L-shaped footprint change falls back to a connected free edge', async t => {
  const monitors = [
    { output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0' },
    { output: 'DP-2', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '1920x0' },
    { output: 'DP-3', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x1080' },
  ];
  const f = await fixture(t, { monitors, live: liveOf(monitors) });
  await f.ok('scale', '3', '0.5');
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.deepEqual(state.overlaps, []);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  const touching = (a, b) => ((a.x + a.width === b.x || b.x + b.width === a.x)
      && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y))
    || ((a.y + a.height === b.y || b.y + b.height === a.y)
      && Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x));
  for (const monitor of liveNow) {
    assert.ok(liveNow.some(other => other !== monitor && touching(monitor, other)),
      `${monitor.name} must touch another display`);
  }
});

test('a footprint change for a monitor with no active geometry is refused without writes', async t => {
  const f = await fixture(t, { disabled: ['DP-2'] });
  const result = await f.run('scale', 'DP-2', '2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /no active geometry/);
  assert.deepEqual(await f.json(f.config), f.monitors);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
});

test('a single-monitor footprint change succeeds without moving anything', async t => {
  const monitors = [{ output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0' }];
  const live = [{ name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
    refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] }];
  const f = await fixture(t, { monitors, live });
  await f.ok('scale', '1', '2');
  assert.deepEqual((await f.json(f.config))[0].position, '0x0');
  assert.deepEqual([(await f.json(path.join(f.home, 'live.json')))[0].x, 0], [0, 0]);
});

test('an unclean hand-edited scale is normalised before apply', async t => {
  const monitors = [{ output: 'DP-1', alias: 'Main', mode: 'preferred', mode_w: 3840, mode_h: 2160,
    scale: 1.333, transform: 0, position: '0x0' }];
  const live = [{ name: 'DP-1', width: 3840, height: 2160, scale: 1.333, transform: 0, x: 0, y: 0,
    refreshRate: 60, disabled: false, availableModes: advertised }];
  const f = await fixture(t, { monitors, live });
  const state = await f.ok('state', '--json');
  assert.match(state.stderr, /not a clean Hyprland value/);
  assert.equal((await f.json(f.config))[0].scale, 1.33333);
  await f.ok('apply');
  assert.equal((await f.json(path.join(f.home, 'live.json')))[0].scale, 1.33333);
});

test('a non-advertised explicit mode falls back to preferred and does not block other outputs', async t => {
  const monitors = [
    { output: 'DP-1', alias: 'Main', mode: 'preferred', mode_w: 3840, mode_h: 2160,
      scale: 1, transform: 0, position: '0x0' },
    { output: 'DP-2', alias: 'Side', mode: '2560x1440@144', scale: 1, transform: 0, position: '3840x0' },
  ];
  const live = [
    { name: 'DP-1', width: 3840, height: 2160, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: advertised },
    { name: 'DP-2', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] },
  ];
  const f = await fixture(t, { monitors, live });
  const result = await f.ok('apply');
  assert.match(result.stderr, /does not advertise 2560x1440/);
  const cfg = await f.json(f.config);
  assert.equal(cfg[0].mode, 'preferred');
  assert.equal(cfg[1].mode, 'preferred');
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.equal(liveNow[0].width, 3840);
  assert.equal(liveNow[1].width, 1920);
});

test('an explicit mode with an unadvertised rate is mapped to the nearest advertised rate', async t => {
  const monitors = [
    { output: 'DP-1', alias: 'Main', mode: 'preferred', mode_w: 3840, mode_h: 2160,
      scale: 1, transform: 0, position: '0x0' },
    { output: 'DP-2', alias: 'Side', mode: '1920x1080@144', scale: 1, transform: 0, position: '3840x0' },
  ];
  const live = [
    { name: 'DP-1', width: 3840, height: 2160, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: advertised },
    { name: 'DP-2', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] },
  ];
  const f = await fixture(t, { monitors, live });
  const result = await f.ok('apply');
  assert.match(result.stderr, /does not advertise mode 1920x1080@144; using advertised mode 1920x1080@60\.00/);
  assert.equal((await f.json(f.config))[1].mode, '1920x1080@60.00');
  assert.equal((await f.json(path.join(f.home, 'live.json')))[1].refreshRate, 60);
});

test('relative move pins every resolved box so followers cannot re-pack away', async t => {
  const monitors = row(3);
  const f = await fixture(t, { monitors, live: liveOf(monitors) });
  const result = await f.ok('move', '1', 'below', '2');
  assert.match(result.stdout, /DP-1\) at 1920x1080/);
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => m.position), ['1920x1080', '1920x0', '3840x0']);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.deepEqual(liveNow.map(m => [m.x, m.y]), [[1920, 1080], [1920, 0], [3840, 0]]);
  assert.deepEqual(JSON.parse((await f.ok('state', '--json')).stdout).overlaps, []);
});

test('a relative move that would disconnect the layout is refused without writes', async t => {
  const monitors = row(3);
  const f = await fixture(t, { monitors, live: liveOf(monitors) });
  const result = await f.run('move', '2', 'left-of', '1');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /edges must touch/);
  assert.deepEqual(await f.json(f.config), f.monitors);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
});

test('swap with pinned neighbours clears every pin and packs a valid row', async t => {
  const monitors = [
    { output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0' },
    { output: 'DP-2', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '1920x0' },
    { output: 'DP-3', mode: '2560x1440@60.00', scale: 1, transform: 0, position: '3840x0' },
  ];
  const live = [
    { name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] },
    { name: 'DP-2', width: 1920, height: 1080, scale: 1, transform: 0, x: 1920, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'] },
    { name: 'DP-3', width: 2560, height: 1440, scale: 1, transform: 0, x: 3840, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['2560x1440@60.00Hz'] },
  ];
  const f = await fixture(t, { monitors, live });
  const result = await f.ok('swap', '1', '3');
  assert.match(result.stdout, /all pins cleared/);
  const cfg = await f.json(f.config);
  assert.deepEqual(cfg.map(m => m.output), ['DP-3', 'DP-2', 'DP-1']);
  assert.ok(cfg.every(m => !('position' in m)), 'every pin is cleared');
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  const x = Object.fromEntries(liveNow.map(m => [m.name, m.x]));
  assert.deepEqual(x, { 'DP-3': 0, 'DP-2': 2560, 'DP-1': 4480 });
  assert.deepEqual(JSON.parse((await f.ok('state', '--json')).stdout).overlaps, []);
});

test('rotation searches all free edges and keeps an L-shaped layout connected', async t => {
  const monitors = [
    { output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0' },
    { output: 'DP-2', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '1920x0' },
    { output: 'DP-3', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x1080' },
  ];
  const f = await rotationFixture(t, { monitors, live: liveOf(monitors) });
  const result = await f.ok('rotate', '1', '90');
  assert.match(result.stdout, /DP-1 refresh rotation:1 pending/);
  assert.deepEqual(JSON.parse((await f.ok('state', '--json')).stdout).overlaps, []);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  const rotated = liveNow.find(m => m.name === 'DP-1');
  assert.equal(rotated.transform, 1);
  // The overlapping centre pivot must have been rejected for a connected spot.
  assert.notDeepEqual([rotated.x, rotated.y], [420, -420]);
  const logical = monitor => {
    const width = (monitor.transform % 2 === 1) ? monitor.height : monitor.width;
    const height = (monitor.transform % 2 === 1) ? monitor.width : monitor.height;
    return { name: monitor.name, x: monitor.x, y: monitor.y,
      width: Math.floor(width / (monitor.scale || 1) + 0.5),
      height: Math.floor(height / (monitor.scale || 1) + 0.5) };
  };
  const boxes = liveNow.map(logical);
  const touching = (a, b) => ((a.x + a.width === b.x || b.x + b.width === a.x)
      && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y))
    || ((a.y + a.height === b.y || b.y + b.height === a.y)
      && Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x));
  for (const monitor of boxes) {
    assert.ok(boxes.some(other => other !== monitor && touching(monitor, other)),
      `${monitor.name} must touch another display`);
  }
  await f.ok('revert', (await f.json(f.pending)).token);
  await f.unchanged();
});

test('an unmatched entry whose connector is taken is parked with unique outputs and power intent', async t => {
  const identityC = { make: 'Old', model: 'C', serial: 'CCC' };
  const identityA = { make: 'Acer', model: 'A', serial: 'AAA' };
  const identityD = { make: 'Other', model: 'D', serial: 'DDD' };
  const monitors = [
    { output: 'DP-1', alias: 'C', mode: '1920x1080@60.00', scale: 1, transform: 0,
      position: '0x0', identity: identityC },
    { output: 'DP-2', alias: 'A', mode: '1920x1080@60.00', scale: 1, transform: 0,
      position: '1920x0', identity: identityA },
  ];
  const live = [
    { name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'], ...identityA },
    { name: 'DP-2', width: 1920, height: 1080, scale: 1, transform: 0, x: 1920, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'], ...identityD },
  ];
  const f = await fixture(t, { monitors, live, disabled: ['DP-1'] });
  const state = JSON.parse((await f.ok('state', '--json')).stdout);
  assert.doesNotMatch((await f.run('state', '--json')).stderr, /duplicate monitor outputs/);
  const outputs = state.monitors.map(m => m.output);
  assert.equal(new Set(outputs).size, outputs.length, `duplicate outputs: ${outputs.join(', ')}`);
  const parked = state.monitors.find(m => m.alias === 'C');
  const moved = state.monitors.find(m => m.alias === 'A');
  assert.match(parked.output, /^PARKED-/, 'the unmatched entry is parked under a synthetic name');
  assert.equal(parked.connected, false);
  assert.equal(parked.desiredEnabled, false, "C's off state follows C");
  assert.equal(moved.output, 'DP-1');
  assert.equal(moved.desiredEnabled, true, 'A on DP-1 must stay enabled');
  assert.equal(state.monitors.find(m => m.output === 'DP-2').connected, true, 'the replacement monitor is appended');
  const cfg = await f.json(f.config);
  assert.equal(cfg.find(m => m.alias === 'C').previousOutput, undefined, 'parking markers are cleaned up');
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled,
    [cfg.find(m => m.alias === 'C').output]);
  await f.ok('apply');
});

test('reconciled configs always have unique output names', async t => {
  const dup = { make: 'Acer', model: 'PE270K', serial: 'DUP' };
  const rowMonitors = row(2);
  const rowLive = liveOf(row(2));
  const scenarios = [
    // two identical monitors sharing one identity on their own connectors
    {
      monitors: rowMonitors.map(m => ({ ...m, identity: dup })),
      live: rowLive.map(m => ({ ...m, ...dup })),
    },
    // swapped identities between connectors
    {
      monitors: [
        { output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '0x0',
          identity: { make: 'A', model: 'A', serial: 'AAA' } },
        { output: 'DP-2', mode: '1920x1080@60.00', scale: 1, transform: 0, position: '1920x0',
          identity: { make: 'B', model: 'B', serial: 'BBB' } },
      ],
      live: [
        { name: 'DP-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
          refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'],
          make: 'B', model: 'B', serial: 'BBB' },
        { name: 'DP-2', width: 1920, height: 1080, scale: 1, transform: 0, x: 1920, y: 0,
          refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'],
          make: 'A', model: 'A', serial: 'AAA' },
      ],
    },
    // unplugged entry plus a new monitor
    {
      monitors: [{ output: 'DP-1', mode: '1920x1080@60.00', scale: 1, transform: 0,
        position: '0x0', identity: { make: 'A', model: 'A', serial: 'AAA' } }],
      live: [{ name: 'DP-9', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
        refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'],
        make: 'N', model: 'N', serial: 'NNN' }],
    },
  ];
  for (const scenario of scenarios) {
    const f = await fixture(t, scenario);
    const result = await f.ok('state', '--json');
    assert.doesNotMatch(result.stderr, /duplicate monitor outputs/);
    const outputs = JSON.parse(result.stdout).monitors.map(m => m.output);
    assert.equal(new Set(outputs).size, outputs.length, `duplicate outputs: ${outputs.join(', ')}`);
  }
});

async function reloadCount(home) {
  const calls = await readFile(path.join(home, 'calls'), 'utf8').catch(() => '');
  return calls.split('\n').filter(call => call === 'reload').length;
}

test('a slow 3600ms DRM modeset reload succeeds instead of timing out and rolling back', async t => {
  const f = await fixture(t, { control: { reloadDelayMs: 3600 } });
  const begin = Date.now();
  const result = await f.run('apply');
  assert.equal(result.code, 0, result.stderr);
  // The reload genuinely held past the old 3s fast-IPC bound.
  assert.ok(Date.now() - begin >= 3500, 'the stub did not exercise a >3s modeset');
  assert.doesNotMatch(result.stderr, /reload failed or timed out|previous generated layout restored/);
  const lua = await readFile(f.generated, 'utf8');
  assert.notEqual(lua, f.originalLua, 'the slow reload must not have rolled the layout back');
  assert.match(lua, /output = "DP-1", mode = "3840x2160@60\.00"/);
  assert.match(lua, /output = "DP-2", mode = "1920x1080@60"/);
});

test('guarded layout emits the panel-persistence opt-out strictly inside if layout_active then ... end', async t => {
  const f = await fixture(t);
  await f.ok('apply');
  const lua = await readFile(f.generated, 'utf8');
  assert.equal((lua.match(/omarchy_monitor_panel_settings/g) || []).length, 1);
  const start = lua.indexOf('if layout_active then');
  const end = lua.indexOf('\nend\n', start);
  assert.ok(start >= 0 && end > start, 'the layout guard block must exist');
  const body = lua.slice(start, end);
  assert.match(body, /^  omarchy_monitor_panel_settings = false$/m);
  assert.doesNotMatch(lua.slice(0, start), /omarchy_monitor_panel_settings/);
  assert.doesNotMatch(lua.slice(end), /omarchy_monitor_panel_settings/);
  // The opt-out shares the guard with every hl.monitor rule.
  assert.equal((lua.match(/hl\.monitor\(/g) || []).length, (body.match(/hl\.monitor\(/g) || []).length);
});

test('toggle <alias> reconciles a renumbered connector by EDID identity before resolving', async t => {
  const identity = { make: 'Side', model: 'S27', serial: 'SIDE0001' };
  const monitors = [
    { output: 'DP-1', alias: 'Main', mode: 'preferred', mode_w: 3840, mode_h: 2160,
      scale: 1.5, transform: 1, position: '-1440x100' },
    { output: 'DP-2', alias: 'Side', mode: '1920x1080@60', scale: 1, transform: 0,
      position: '0x0', identity },
  ];
  const live = [
    { name: 'DP-1', width: 3840, height: 2160, scale: 1.5, transform: 1, x: -1440, y: 100,
      refreshRate: 60, disabled: false, availableModes: advertised },
    { name: 'HDMI-A-1', width: 1920, height: 1080, scale: 1, transform: 0, x: 0, y: 0,
      refreshRate: 60, disabled: false, availableModes: ['1920x1080@60.00Hz'], ...identity },
  ];
  const f = await fixture(t, { monitors, live });
  // Side's saved connector DP-2 is gone; its monitor now answers on HDMI-A-1.
  const result = await f.ok('toggle', 'Side');
  assert.match(result.stdout, /Side \(HDMI-A-1\) off/);
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))).disabled, ['HDMI-A-1']);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.equal(liveNow.find(m => m.name === 'HDMI-A-1').disabled, true);
  // Reconciled before resolve: no retry and exactly one reload.
  assert.equal(await reloadCount(f.home), 1);
});

test('only enables one monitor in one reload and enable-all restores the others in one reload', async t => {
  const f = await fixture(t);
  const stateFile = path.join(f.stateDir, 'state.json');
  const only = await f.ok('only', 'DP-1');
  assert.match(only.stdout, /^Active: Main \(DP-1\)$/m);
  assert.deepEqual((await f.json(stateFile)).disabled, ['DP-2']);
  assert.equal((await f.json(path.join(f.home, 'live.json')))[1].disabled, true);
  let lua = await readFile(f.generated, 'utf8');
  assert.match(lua, /output = "DP-2", disabled = true/);
  assert.doesNotMatch(lua, /output = "DP-2", mode =/);
  assert.equal(await reloadCount(f.home), 1, 'only must switch the scene in a single reload');

  const before = await reloadCount(f.home);
  const all = await f.ok('enable-all');
  assert.match(all.stdout, /Active: Main \(DP-1\), Side \(DP-2\)/);
  assert.deepEqual((await f.json(stateFile)).disabled, []);
  const liveNow = await f.json(path.join(f.home, 'live.json'));
  assert.equal(liveNow[1].disabled, false);
  assert.equal(liveNow[1].width, 1920);
  lua = await readFile(f.generated, 'utf8');
  assert.doesNotMatch(lua, /output = "DP-2", disabled = true/);
  assert.match(lua, /output = "DP-2", mode = "1920x1080@60"/);
  assert.equal(await reloadCount(f.home) - before, 1, 'enable-all must switch the scene in a single reload');
});

test('only refuses a selection with no connected display without changing state.json', async t => {
  const f = await fixture(t);
  const stateFile = path.join(f.stateDir, 'state.json');
  // DP-2 stays configured but is physically absent.
  await writeFile(path.join(f.home, 'live.json'),
    JSON.stringify(f.live.filter(m => m.name !== 'DP-2')));
  const before = await readFile(stateFile, 'utf8');
  const result = await f.run('only', 'DP-2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /none of the requested monitors are connected/);
  assert.equal(await readFile(stateFile, 'utf8'), before);
  assert.equal(await reloadCount(f.home), 0);
});

test('only refuses a sole requested display that is enabled but modeless without changing state.json', async t => {
  const f = await fixture(t);
  const stateFile = path.join(f.stateDir, 'state.json');
  f.live[1].disabled = false;
  f.live[1].width = f.live[1].height = 0;
  await writeFile(path.join(f.home, 'live.json'), JSON.stringify(f.live));
  const before = await readFile(stateFile, 'utf8');
  const result = await f.run('only', 'DP-2');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /requested display has no usable output/);
  assert.equal(await readFile(stateFile, 'utf8'), before);
  assert.equal(await reloadCount(f.home), 0);
});

test('only rolls back state.json and config.json when its apply fails', async t => {
  const f = await fixture(t, { control: { failure: 'reload', failGenerated: true } });
  const result = await f.run('only', 'DP-1');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /scene switch failed; state left unchanged/);
  assert.deepEqual((await f.json(path.join(f.stateDir, 'state.json'))), { disabled: [] });
  assert.deepEqual(await f.json(f.config), f.monitors);
  assert.equal(await readFile(f.generated, 'utf8'), f.originalLua);
  await f.noPending();
});

test('only and enable-all refuse with exit code 75 while a refresh trial is pending', async t => {
  const f = await fixture(t);
  await f.ok('refresh', 'DP-1', '240');
  const token = (await f.json(f.pending)).token;
  for (const args of [['only', 'DP-1'], ['enable-all']]) {
    const result = await f.run(...args);
    assert.equal(result.code, 75, `${args[0]} must refuse a pending trial`);
    assert.match(result.stderr, /display change pending/);
  }
  await f.ok('revert', token);
  await f.unchanged();
});
