# Monitor Desk 3.3 — Hardening release

*Formerly Monitor Switcher. Same plugin ID, commands and settings.*

Monitor Desk 3.3 has **no new features**. It is a reliability pass over the
whole plugin after a full code review: display changes are safer to apply and
recover from, hardware identity survives cable and dock changes, and the panel
and Night Light are more resilient. The layout and panel visuals are unchanged
(only footer/help wording was corrected), so the existing screenshots still
apply.

## Safer display changes

- **Rollback can't loop forever.** Pre-existing compositor configuration errors
  no longer block a trial or its rollback. A rollback that cannot be verified
  stops after a few attempts with a clear error instead of reloading forever;
  `monitor-switcher revert <token>` resets and retries.
- **The Keep window is really 20 seconds.** It starts once the change has been
  fully applied and verified — including reload, verification, GPU-wedge
  recovery and the client-refresh bounce — not while those are still running.
- **Keep still works if the recovery snapshot fails.** The confirmed change is
  saved first; a failed snapshot only warns. A corrupt snapshot is repaired.
- **Safer client refresh.** After a verified change, monitors are bounced one at
  a time, the last usable display is never switched off, a failed re-enable
  falls back to a checked reload, and the layout is verified again before the
  change counts as kept.
- **Scale and resolution changes reflow the desk.** Neighbouring screens slide
  to keep edges touching; if no valid layout exists the change is refused before
  anything is written. `swap` clears all pins and re-packs a row.

## Hardware identity and layout

- Unique EDID identities are matched across connectors, so swapping or renaming
  cables rebinds each config entry and its on/off state instead of disabling the
  panel. A different monitor on a known connector is adopted and re-keyed rather
  than reported as an error; identical identities fall back to connector
  matching. Entries whose monitor is absent while another uses their connector
  are parked as `PARKED-<old output>` — shown disconnected, settings and
  off-state retained, and rebound when the monitor returns. Night Light follows
  the rebind.
- Rotation now tries every touching edge that keeps the desktop connected
  instead of giving up on the nearest island. Relative `move` pins every
  resolved screen so the rest of the desk cannot drift.
- Unclean scales are rounded to a Hyprland-clean value, and a hand-written
  explicit mode that the monitor no longer advertises is mapped to the nearest
  advertised rate (or its preferred mode) with a warning instead of blocking
  every other output.

## Night Light

- The range is consistently **2500–5000 K**.
- An output disappearing during another output's apply no longer stops the
  service.
- A gamma control conflict (for example during a service handover) retries with
  backoff instead of staying latched.
- Malformed Wayland events now fail with one clean error line instead of a
  traceback; oversized stdin requests are dropped and late control events are
  ignored. The preference/config caps are aligned and turning a fresh output off
  no longer grows the preference file.

## Panel

- A recovery trial started from Arrange now shows its Keep/Revert controls, and
  confirmation keeps the safe Revert default.
- Only the open panel polls and reads brightness; the countdown is idle when the
  panel is closed.
- "Reopen the panel to retry" restarts Night Light from any screen.
- Rotation and Night Light popups close from their own chip. Brightness IPC
  input is validated, brightness reads are time-limited, and a specific Night
  Light failure is preserved.
- Boot-guard migration refusals are surfaced and retried; the footer calls the
  `Super + Shift + Ctrl + 1…N` convention a suggested shortcut, and the help
  uses lowercase `j`/`k`/`h`/`l`.

## Upgrade notes

- Plugin ID `case.monitor-switcher`, commands, config/state paths, settings and
  shortcuts are unchanged; manifest is **3.3.0**.
- The 3.2.2/3.2.3 boot guard is unchanged and still protects against a selected
  monitor being unplugged at boot.
- No new screenshots or artwork: the layout and panel visuals are unchanged
  apart from corrected footer/help wording.
- Update with:

```bash
omarchy plugin update case.monitor-switcher
```

[Full changelog](CHANGELOG.md) · [README](README.md)
