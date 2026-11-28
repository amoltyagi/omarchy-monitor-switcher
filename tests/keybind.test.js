const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')

// bin/monitor-keybind is a bash wrapper: it takes a non-blocking flock, shows a
// transient progress toast, runs monitor-switcher with that lock fd closed and
// replaces the toast in place with either the backend summary or the root-cause
// stderr line. These tests copy the real script into a temp tree with stub
// neighbours, so the flock path, the notification argv and the exit-code pass
// through are exercised as shipped.
const FIELD = '\x1e'

// Records every call as one \n-terminated line of \x1e-separated argv. Only
// answers with an id when asked for one (-p), the way a notify daemon does.
const NOTIFY_STUB = `#!/usr/bin/env bash
line=''
for arg in "$@"; do line="\${line}\${arg}"$'\\x1e'; done
printf '%s\\n' "\${line}" >> "\${NOTIFY_LOG:?}"
for arg in "$@"; do
  if [ "\${arg}" = '-p' ]; then printf '%s\\n' "\${NOTIFY_ID:-4242}"; break; fi
done
`

const SUCCESS_BACKEND = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$BACKEND_LOG"
printf 'Switched to eDP-1\\n'
`

// First non-empty stderr line is the prefixed root cause; the second is detail.
const FAILING_BACKEND = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$BACKEND_LOG"
printf 'partial progress line\\n'
printf '\\nmonitor-switcher: failed to apply mode\\n  detail: connector busy\\n' >&2
exit 3
`

const SLOW_BACKEND = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$BACKEND_LOG"
sleep 1.5
printf 'Switched to eDP-1\\n'
`

async function fixture (t, backend) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'monitor-keybind-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const script = path.join(dir, 'monitor-keybind')
  await fs.copyFile(path.join(__dirname, '../bin/monitor-keybind'), script)
  await fs.chmod(script, 0o755)
  const bin = path.join(dir, 'bin')
  const runtime = path.join(dir, 'runtime')
  const tmp = path.join(dir, 'tmp')
  const notifyLog = path.join(dir, 'notifications.log')
  const backendLog = path.join(dir, 'backend.log')
  await fs.mkdir(bin, { recursive: true })
  await fs.mkdir(runtime, { recursive: true })
  await fs.mkdir(tmp, { recursive: true })
  await fs.writeFile(notifyLog, '')
  await fs.writeFile(backendLog, '')
  await fs.writeFile(path.join(bin, 'omarchy-notification-send'), NOTIFY_STUB, { mode: 0o755 })
  await fs.writeFile(path.join(dir, 'monitor-switcher'), backend, { mode: 0o755 })
  return {
    dir,
    script,
    notifyLog,
    backendLog,
    runtime,
    env: {
      ...process.env,
      // Stub first so the real send is never reached; keep the basics the
      // wrapper needs (bash via env, flock, mktemp, awk, tr, head, cat).
      PATH: [bin, '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
      XDG_RUNTIME_DIR: runtime,
      TMPDIR: tmp,
      NOTIFY_LOG: notifyLog,
      NOTIFY_ID: '4242',
      BACKEND_LOG: backendLog
    }
  }
}

function run (fx, args) {
  const child = spawn('bash', [fx.script, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: fx.env })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const done = new Promise(resolve => child.on('close', code => resolve({ code, stdout, stderr })))
  return { child, done }
}

async function waitFor (check, label) {
  for (let i = 0; i < 250; i++) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(`timed out waiting for ${label}`)
}

async function backendCalls (fx) {
  const text = await fs.readFile(fx.backendLog, 'utf8')
  return text.split('\n').filter(Boolean)
}

async function notifications (fx) {
  const text = await fs.readFile(fx.notifyLog, 'utf8')
  return text.split('\n').filter(Boolean).map(line => line.split(FIELD).filter(Boolean))
}

function flagValue (args, flag) {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}

test('successful switch replaces the progress toast in place and prints the backend summary', async t => {
  const fx = await fixture(t, SUCCESS_BACKEND)
  const { child, done } = run(fx, ['toggle', 'eDP-1'])
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  const { code, stdout, stderr } = await done

  assert.equal(code, 0)
  assert.equal(stderr, '')
  assert.equal(stdout, 'Switched to eDP-1\n')
  assert.deepEqual(await backendCalls(fx), ['toggle eDP-1'])
  assert.ok(await fs.stat(path.join(fx.runtime, 'monitor-switcher-keybind.lock')).then(() => true, () => false),
    'keybind lock lives in the temp XDG_RUNTIME_DIR')

  const [progress, result, ...extra] = await notifications(fx)
  assert.deepEqual(extra, [])
  assert.equal(progress[0], '-p', 'progress toast is created (-p) to get an id')
  assert.ok(progress.includes('--transient'), 'progress toast is transient')
  assert.equal(flagValue(progress, '-u'), 'low')
  assert.equal(progress[progress.length - 1], 'Switching eDP-1…')

  assert.equal(result[0], '-r', 'result replaces the toast in place')
  assert.equal(result[1], '4242')
  assert.ok(result.includes('--transient'), 'success toast stays transient')
  assert.equal(flagValue(result, '-u'), 'low')
  assert.equal(result[result.length - 1], 'Switched to eDP-1')
  assert.ok(!result.includes('-p'), 'no second toast is created')
})

test('failed switch replaces the toast in place with the cleaned root-cause stderr line', async t => {
  const fx = await fixture(t, FAILING_BACKEND)
  const { child, done } = run(fx, ['toggle', 'DP-3'])
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
  const { code, stdout, stderr } = await done

  assert.equal(code, 3, 'backend non-zero status is propagated')
  assert.equal(stdout, '')
  assert.equal(stderr, '\nmonitor-switcher: failed to apply mode\n  detail: connector busy\n')
  assert.deepEqual(await backendCalls(fx), ['toggle DP-3'])

  const [progress, result, ...extra] = await notifications(fx)
  assert.deepEqual(extra, [])
  assert.equal(progress[0], '-p')
  assert.ok(progress.includes('--transient'))
  assert.equal(flagValue(progress, '-u'), 'low')
  assert.equal(progress[progress.length - 1], 'Switching DP-3…')

  assert.equal(result[0], '-r', 'failure replaces the progress toast in place')
  assert.equal(result[1], '4242')
  assert.ok(!result.includes('--transient'), 'failure toast is persistent')
  assert.equal(flagValue(result, '-u'), 'normal')
  assert.ok(result.includes('Display switch failed'))
  assert.equal(result[result.length - 1], 'failed to apply mode',
    'first non-empty stderr line, monitor-switcher: prefix stripped')
})

test('a second keypress during a slow switch is debounced and never runs the backend', async t => {
  const fx = await fixture(t, SLOW_BACKEND)
  const first = run(fx, ['toggle', 'eDP-1'])
  t.after(() => { if (first.child.exitCode === null) first.child.kill('SIGKILL') })
  await waitFor(async () => (await backendCalls(fx)).length === 1, 'the backend to start')

  const started = Date.now()
  const second = run(fx, ['toggle', 'eDP-1'])
  const secondResult = await second.done
  const elapsed = Date.now() - started

  assert.equal(secondResult.code, 0)
  assert.equal(secondResult.stdout, '')
  assert.ok(elapsed < 1200, `second press returned immediately (took ${elapsed}ms)`)
  assert.equal(first.child.exitCode, null, 'the first switch is still running')

  const busy = (await notifications(fx)).find(args => args[args.length - 1] === 'Switch already in progress…')
  assert.ok(busy, 'second press sends the busy notification')
  assert.ok(busy.includes('--transient'))
  assert.ok(!busy.includes('-p'))
  assert.equal(flagValue(busy, '-u'), 'low')

  const firstResult = await first.done
  assert.equal(firstResult.code, 0)
  assert.equal(firstResult.stdout, 'Switched to eDP-1\n')
  assert.deepEqual(await backendCalls(fx), ['toggle eDP-1'], 'backend ran exactly once')
})
