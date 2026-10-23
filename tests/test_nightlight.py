import array
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('nightlight', Path(__file__).resolve().parents[1] / 'bin/monitor-nightlight.py')
nl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nl)


class FakeClock:
    def __init__(self, value=1000.0):
        self.value = float(value)

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += seconds


class FakeDisplay:
    manager = 3
    def __init__(self):
        self.outputs = {4: {'name': 'DP-1', 'temperature': None, 'error': ''},
                        5: {'name': 'DP-2', 'temperature': None, 'error': ''}}
        self.calls = []
        self.attempts = []
        self.fail = False
    def apply(self, output, temperature):
        self.attempts.append((output, temperature))
        if self.fail:
            raise RuntimeError('Gamma control denied')
        self.calls.append((output, temperature))
        self.outputs[output]['temperature'] = temperature


class FakeSocket:
    """In-memory stand-in for the Wayland socket: no real file descriptor."""
    def __init__(self, data=b''):
        self.data = data
        self.sent = []
    def recv(self, count):
        data, self.data = self.data[:count], self.data[count:]
        if not data:
            raise ConnectionError('Display connection closed')
        return data
    def sendall(self, packet):
        self.sent.append(packet)


def event(obj, opcode, payload=b''):
    return nl.U(obj, ((8 + len(payload)) << 16) | opcode) + payload


def fake_wayland(data=b''):
    wayland = object.__new__(nl.Wayland)
    wayland.socket = FakeSocket(data)
    wayland.dead = False
    wayland.buffer = b''
    wayland.objects = {1: ('display', None), 2: ('registry', None)}
    wayland.serial = 2
    wayland.finished = set()
    wayland.outputs = {}
    wayland.manager = None
    return wayland


class NightLightTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='monitor-nightlight-test-')
        self.addCleanup(self.directory.cleanup)
        self.home = Path(self.directory.name)
        self.config = self.home / '.config/monitor-switcher/config.json'
        self.config.parent.mkdir(parents=True)
        self.monitors = [{'output': 'DP-1', 'identity': {'make': 'Test', 'model': 'Main', 'serial': '123'}}, {'output': 'DP-2'}]
        self.config.write_text(json.dumps(self.monitors))
        self.display = FakeDisplay()
        self.clock = FakeClock()
        self.service = nl.NightLight(self.home, self.display, clock=self.clock)
        self.service.load_monitors()

    def test_changes_only_selected_output_and_off_restores_it(self):
        self.service.command({'output': 'DP-2', 'value': '4000'})
        self.assertEqual(self.display.calls, [(5, 4000)])
        self.assertIsNone(self.display.outputs[4]['temperature'])
        self.service.command({'output': 'DP-2', 'value': 'off'})
        self.assertEqual(self.display.calls[-1], (5, None))
        self.assertFalse(json.loads(self.service.path.read_text())['output:DP-2']['enabled'])

    def test_identical_monitor_identities_still_have_independent_preferences(self):
        self.monitors[1]['identity'] = self.monitors[0]['identity']
        self.config.write_text(json.dumps(self.monitors))
        self.service.load_monitors()
        self.service.command({'output': 'DP-1', 'value': '3500'})
        self.service.reconcile()
        self.assertEqual(self.display.calls, [(4, 3500)])
        self.assertIsNone(self.display.outputs[5]['temperature'])
        self.assertEqual(self.service.preference('DP-1')[0], 'output:DP-1')

    def test_temperature_survives_restart_and_connector_change(self):
        self.service.command({'output': 'DP-1', 'value': '3500'})
        self.monitors[0]['output'] = 'DP-4'
        self.config.write_text(json.dumps(self.monitors))
        self.display.outputs[4].update(name='DP-4', temperature=None)
        restored = nl.NightLight(self.home, self.display)
        restored.reconcile()
        self.assertEqual(self.display.calls[-1], (4, 3500))
        self.assertIsNone(self.display.outputs[5]['temperature'])

    def test_new_hotplug_output_reapplies_only_its_saved_warmth(self):
        self.service.command({'output': 'DP-2', 'value': '2500'})
        del self.display.outputs[5]
        self.service.reconcile()
        self.display.outputs[6] = {'name': 'DP-2', 'temperature': None, 'error': ''}
        self.service.reconcile()
        self.assertEqual(self.display.calls[-1], (6, 2500))

    def test_rejected_gamma_does_not_persist_success(self):
        self.display.fail = True
        with self.assertRaises(RuntimeError):
            self.service.command({'output': 'DP-1', 'value': '4000'})
        self.assertFalse(self.service.path.exists())
        self.assertEqual(self.service.preferences, {})

    def test_failed_save_restores_previous_color(self):
        with patch.object(nl, 'write_json', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.service.command({'output': 'DP-1', 'value': '4000'})
        self.assertEqual(self.display.calls, [(4, 4000), (4, None)])
        self.assertEqual(self.service.preferences, {})

    def test_invalid_requests_do_not_change_displays(self):
        for request in [{'output': 'MISSING', 'value': '4000'}, {'output': 'DP-1', 'value': '100'},
                        {'output': 'DP-1', 'value': '2499'}, {'output': 'DP-1', 'value': '5001'},
                        {'output': 'DP-1', 'value': '7000'}, {'output': 'DP-1', 'value': '4000;bad'}]:
            with self.assertRaises((ValueError, TypeError)):
                self.service.command(request)
        self.assertEqual(self.display.calls, [])

    def test_transient_compositor_stall_latches_error_without_killing_reconcile(self):
        # socket.timeout is an OSError: a stalled compositor reply must latch a
        # per-display error, not propagate out of reconcile and kill the service.
        import io, contextlib
        self.service.command({'output': 'DP-1', 'value': '4000'})
        def stall(output, temperature):
            raise TimeoutError('timed out')
        self.display.apply = stall
        self.display.outputs[4]['temperature'] = None  # force a re-apply attempt
        self.service.reconcile()  # must not raise
        self.assertIn('timed out', self.display.outputs[4]['error'])
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.service.publish(force=True)
        self.assertIn('timed out', out.getvalue())

    def test_corrupt_monitor_config_is_reported_without_killing_the_service(self):
        self.service.command({'output': 'DP-1', 'value': '4000'})
        calls = list(self.display.calls)
        self.config.write_text('{ not json')
        self.service.reconcile()  # must not raise
        self.assertIn('Night Light:', self.service.config_error)
        # The last-good monitor list keeps existing gamma targets untouched.
        self.assertEqual(self.display.calls, calls)
        self.assertEqual(self.display.outputs[4]['temperature'], 4000)
        self.config.write_text(json.dumps(self.monitors))
        self.service.reconcile()
        self.assertEqual(self.service.config_error, '')

    def test_gamma_ramps_are_monotonic_and_warmer_reduces_blue(self):
        warm = array.array('H'); warm.frombytes(nl.gamma_ramps(1024, 2500))
        mild = array.array('H'); mild.frombytes(nl.gamma_ramps(1024, 5000))
        self.assertEqual(len(warm), 3072)
        for start in (0, 1024, 2048):
            self.assertEqual(warm[start], 0)
            self.assertEqual(list(warm[start:start+1024]), sorted(warm[start:start+1024]))
        self.assertEqual(warm[1023], 65535)
        self.assertLess(warm[-1], mild[-1])

    def test_unsafe_and_oversized_settings_are_rejected(self):
        victim = self.home / 'victim'; victim.write_text('{}')
        self.service.path.symlink_to(victim)
        with self.assertRaises(ValueError): nl.read_json(self.service.path, {})
        with self.assertRaises(ValueError): nl.write_json(self.service.path, {})
        self.service.path.unlink()
        self.service.path.write_text(' ' * (nl.LIMIT + 1))
        with self.assertRaises(ValueError): nl.read_json(self.service.path, {})
        with self.assertRaises(ValueError): nl.validate_preferences({'output:DP-1': {'enabled': 'yes', 'temperature': 4000}})

    # [D2] An output disappearing mid-reconcile must not kill the service.

    def test_reconcile_survives_an_output_removed_by_another_apply(self):
        self.service.command({'output': 'DP-1', 'value': '4000'})
        self.service.command({'output': 'DP-2', 'value': '3500'})
        # Both outputs need a re-apply this cycle, so the second one used to be
        # reached with a stale snapshot after the first apply's sync removed it.
        self.display.outputs[4]['temperature'] = None
        self.display.outputs[5]['temperature'] = None

        def apply(output, temperature):
            self.display.calls.append((output, temperature))
            self.display.outputs[output]['temperature'] = temperature
            if output == 4:
                del self.display.outputs[5]  # a hot-unplug processed during apply's sync

        self.display.apply = apply
        self.service.reconcile()  # must not raise KeyError
        self.assertEqual(self.display.outputs[4]['temperature'], 4000)
        self.assertNotIn(5, self.display.outputs)

    def test_reconcile_ignores_an_output_removed_during_its_own_apply(self):
        self.service.command({'output': 'DP-1', 'value': '4000'})
        self.display.outputs[4]['temperature'] = None

        def apply(output, temperature):
            del self.display.outputs[output]
            raise RuntimeError('The display disconnected before Night Light could be applied')

        self.display.apply = apply
        self.service.reconcile()  # must not raise, and has no meta left to stamp

    def test_wayland_apply_and_release_raise_runtime_error_for_a_removed_output(self):
        wayland = object.__new__(nl.Wayland)
        wayland.outputs = {}
        with self.assertRaises(RuntimeError):
            wayland.apply(4, 4000)
        with self.assertRaises(RuntimeError):
            wayland.apply(4, None)
        with self.assertRaises(RuntimeError):
            wayland.release(4)

    # [D4] A gamma conflict must be retried with backoff, not latched forever.

    def test_failed_gamma_is_retried_after_backoff_and_recovers(self):
        self.service.command({'output': 'DP-1', 'value': '4000'})
        self.display.outputs[4]['temperature'] = None
        self.display.fail = True
        attempts = len(self.display.attempts)
        self.service.reconcile()
        self.assertEqual(len(self.display.attempts), attempts + 1)
        self.assertTrue(self.display.outputs[4]['error'])
        self.display.fail = False
        self.clock.advance(nl.RETRY_INITIAL - 0.5)
        self.service.reconcile()  # not due yet
        self.assertEqual(len(self.display.attempts), attempts + 1)
        self.clock.advance(1.0)
        self.service.reconcile()  # retry succeeds
        self.assertEqual(len(self.display.attempts), attempts + 2)
        self.assertEqual(self.display.outputs[4]['temperature'], 4000)
        self.assertEqual(self.display.outputs[4]['error'], '')
        self.assertNotIn('retry_at', self.display.outputs[4])

    def test_gamma_failed_event_is_retried_after_the_window(self):
        # A gamma-control `failed` event (e.g. service handover conflict) used to
        # latch the error forever because reconcile skipped errored outputs.
        self.service.command({'output': 'DP-1', 'value': '4000'})
        self.display.outputs[4].update(temperature=None,
                                       error='This display cannot accept Night Light, or another app controls its gamma.')
        attempts = len(self.display.attempts)
        self.service.reconcile()  # schedules the retry, does not apply immediately
        self.assertEqual(len(self.display.attempts), attempts)
        self.clock.advance(nl.RETRY_INITIAL - 0.1)
        self.service.reconcile()
        self.assertEqual(len(self.display.attempts), attempts)
        self.clock.advance(0.2)
        self.service.reconcile()
        self.assertEqual(len(self.display.attempts), attempts + 1)
        self.assertEqual(self.display.outputs[4]['error'], '')
        self.assertEqual(self.display.outputs[4]['temperature'], 4000)

    def test_successful_command_clears_the_retry_backoff(self):
        self.service.command({'output': 'DP-1', 'value': '4000'})
        meta = self.display.outputs[4]
        meta.update(temperature=None, error='another app controls its gamma',
                    retry_at=self.clock.value + 60, retry_attempts=3)
        self.service.command({'output': 'DP-1', 'value': '3500'})
        self.assertEqual(meta['temperature'], 3500)
        self.assertEqual(meta['error'], '')
        self.assertNotIn('retry_at', meta)
        self.assertNotIn('retry_attempts', meta)

    def test_failed_gamma_backs_off_instead_of_busy_looping(self):
        self.service.command({'output': 'DP-1', 'value': '4000'})
        self.display.outputs[4]['temperature'] = None
        self.display.fail = True
        self.service.reconcile()
        before = len(self.display.attempts)
        for _ in range(40):
            self.clock.advance(1.0)
            self.service.reconcile()
        # 40 s of retries: attempts at +5 s, +15 s and +35 s, not one per second.
        self.assertEqual(len(self.display.attempts) - before, 3)

    # [D8] Entry caps align with the backend and "off" no longer grows the file.

    def test_preferences_grow_to_256_entries_and_then_reject_overflow(self):
        entries = {'output:DP-%d' % i: {'enabled': True, 'temperature': 4000} for i in range(100)}
        self.assertEqual(nl.validate_preferences(entries), entries)
        full = {'output:DP-%d' % i: {'enabled': True, 'temperature': 4000} for i in range(nl.MAX_ENTRIES)}
        nl.validate_preferences(full)
        full['output:OVERFLOW'] = {'enabled': True, 'temperature': 4000}
        with self.assertRaises(ValueError) as caught:
            nl.validate_preferences(full)
        self.assertIn('limit 256', str(caught.exception))

    def test_turning_off_a_fresh_output_does_not_grow_the_settings_file(self):
        self.assertFalse(self.service.path.exists())
        self.service.command({'output': 'DP-2', 'value': 'off'})
        self.assertFalse(self.service.path.exists())
        self.assertEqual(self.service.preferences, {})
        self.assertIsNone(self.display.outputs[5]['temperature'])
        self.service.command({'output': 'DP-1', 'value': '4000'})
        raw = self.service.path.read_text()
        self.service.command({'output': 'DP-2', 'value': 'off'})
        self.assertEqual(self.service.path.read_text(), raw)

    def test_preference_cap_overflow_is_rejected_without_applying_gamma(self):
        self.service.preferences = {'output:DP-%d' % i: {'enabled': True, 'temperature': 4000}
                                    for i in range(nl.MAX_ENTRIES)}
        with self.assertRaises(ValueError) as caught:
            self.service.command({'output': 'DP-1', 'value': '4000'})
        self.assertIn('limit 256', str(caught.exception))
        self.assertEqual(self.display.calls, [])

    def test_service_start_accepts_more_than_64_saved_preferences(self):
        entries = {'output:OUT-%d' % i: {'enabled': False, 'temperature': 4000} for i in range(100)}
        entries['output:DP-2'] = {'enabled': True, 'temperature': 3500}
        self.service.path.write_text(json.dumps(entries))
        restored = nl.NightLight(self.home, self.display, clock=self.clock)
        restored.reconcile()
        self.assertEqual(self.display.calls[-1], (5, 3500))
        self.assertTrue(restored.preferences['output:DP-2']['enabled'])

    def test_monitor_config_cap_allows_256_entries(self):
        monitors = [{'output': 'DP-%d' % i} for i in range(nl.MAX_ENTRIES)]
        self.config.write_text(json.dumps(monitors))
        self.service.load_monitors()
        monitors.append({'output': 'DP-extra'})
        self.config.write_text(json.dumps(monitors))
        with self.assertRaises(ValueError) as caught:
            self.service.load_monitors()
        self.assertIn('limit 256', str(caught.exception))

    # [D13] Wayland/stdin failure paths must degrade into protocol messages.

    def test_take_requests_frames_requests_and_drops_oversized_lines(self):
        lines, rest, discarding, overflow = nl.take_requests(b'', b'{"a":1}\n{"b":2}\n{"c"')
        self.assertEqual(lines, [b'{"a":1}', b'{"b":2}'])
        self.assertEqual(rest, b'{"c"')
        self.assertFalse(discarding)
        self.assertFalse(overflow)
        lines, rest, discarding, overflow = nl.take_requests(rest, b':3}\n')
        self.assertEqual(lines, [b'{"c":3}'])
        self.assertFalse(overflow)
        oversized = b'x' * (nl.MAX_REQUEST + 1) + b'\n{"ok":1}\n'
        lines, rest, discarding, overflow = nl.take_requests(b'', oversized)
        self.assertEqual(lines, [b'{"ok":1}'])
        self.assertEqual(rest, b'')
        self.assertFalse(discarding)
        self.assertTrue(overflow)
        lines, rest, discarding, overflow = nl.take_requests(b'', b'x' * (nl.MAX_REQUEST + 1))
        self.assertEqual(lines, [])
        self.assertEqual(rest, b'')
        self.assertTrue(discarding)
        self.assertTrue(overflow)
        lines, rest, discarding, overflow = nl.take_requests(b'', b'still-dropping\n{"ok":2}\n', discarding)
        self.assertEqual(lines, [b'{"ok":2}'])
        self.assertFalse(discarding)
        self.assertFalse(overflow)
        exact = b'x' * nl.MAX_REQUEST + b'\n'
        lines, _, discarding, overflow = nl.take_requests(b'', exact)
        self.assertEqual(lines, [b'x' * nl.MAX_REQUEST])
        self.assertFalse(overflow)

    def test_send_failure_marks_the_connection_dead(self):
        class FailingSocket:
            def __init__(self):
                self.calls = 0
            def sendall(self, packet):
                self.calls += 1
                raise BrokenPipeError('broken pipe')

        wayland = object.__new__(nl.Wayland)
        wayland.socket = FailingSocket()
        wayland.dead = False
        with self.assertRaises(RuntimeError) as caught:
            wayland.send(1, 1, nl.U(2))
        self.assertIn('display connection', str(caught.exception))
        self.assertTrue(wayland.dead)
        with self.assertRaises(RuntimeError):
            wayland.send(1, 1, nl.U(2))
        self.assertEqual(wayland.socket.calls, 1)  # the desynchronized socket is never reused

    def test_late_failed_event_does_not_clear_a_replacement_control(self):
        wayland = fake_wayland()
        wayland.objects.update({4: ('output', None), 10: ('control', 4)})
        wayland.outputs[4] = {'global': 7, 'name': 'DP-1', 'control': 10, 'size': 256,
                              'error': '', 'temperature': None}
        wayland.socket.data = event(10, 1)
        wayland.receive()
        # The first failed event releases the stale control ...
        self.assertIsNone(wayland.outputs[4]['control'])
        self.assertIn('another app', wayland.outputs[4]['error'])
        self.assertEqual([struct.unpack_from('=I', packet)[0] for packet in wayland.socket.sent], [10])
        self.assertNotIn(10, wayland.objects)
        # ... and the output later acquires a replacement control.
        wayland.socket.sent.clear()
        replacement = wayland.new('control', 4)
        wayland.outputs[4].update(control=replacement, size=256, error='')
        # A late event addressed to the old control must not touch the new one,
        # even if the stale object mapping is still racing in the object table.
        wayland.objects[10] = ('control', 4)
        wayland.socket.data = event(10, 1) + event(10, 0, nl.U(512))
        wayland.receive()
        self.assertEqual(wayland.outputs[4]['control'], replacement)
        self.assertEqual(wayland.outputs[4]['error'], '')
        self.assertEqual(wayland.outputs[4]['size'], 256)
        self.assertEqual(wayland.socket.sent, [])
        self.assertNotIn(10, wayland.objects)

    def test_short_wayland_event_raises_struct_error(self):
        wayland = fake_wayland(event(2, 0, b''))  # registry event with no payload
        with self.assertRaises(nl.struct.error):
            wayland.receive()

    def test_main_reports_a_short_wayland_event_as_ready_false(self):
        class BrokenWayland:
            def __init__(self):
                raise nl.struct.error('unpack requires a buffer of 8 bytes')

        output = io.StringIO()
        old_umask = os.umask(0o077)
        try:
            with patch.object(nl, 'Wayland', BrokenWayland), contextlib.redirect_stdout(output):
                nl.main()
        finally:
            os.umask(old_umask)
        states = [json.loads(line) for line in output.getvalue().splitlines() if line]
        self.assertEqual(len(states), 1)
        self.assertFalse(states[0]['ready'])
        self.assertIn('Night Light:', states[0]['error'])

    # [E6] The service range matches the UI/docs: 2500-5000 K.

    def test_temperature_range_is_2500_to_5000_everywhere(self):
        self.service.command({'output': 'DP-1', 'value': '2500'})
        self.service.command({'output': 'DP-1', 'value': '5000'})
        self.assertEqual(self.display.calls[-2:], [(4, 2500), (4, 5000)])
        for value in ('2499', '5001'):
            with self.assertRaises(ValueError) as caught:
                self.service.command({'output': 'DP-1', 'value': value})
            self.assertIn('2500 and 5000', str(caught.exception))
        self.assertEqual(len(nl.gamma_ramps(1024, 5000)), 6144)
        for temperature in (2499, 5001):
            with self.assertRaises(ValueError):
                nl.gamma_ramps(1024, temperature)
            with self.assertRaises(ValueError):
                nl.validate_preferences({'output:DP-1': {'enabled': True, 'temperature': temperature}})


if __name__ == '__main__':
    unittest.main()
