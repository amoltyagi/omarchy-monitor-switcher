# Monitor Desk 3.3.1 — Omarchy 4.6 reliability and desk polish

*2026-11-28 · Formerly Monitor Switcher. Same plugin ID, commands and settings.*

Monitor Desk 3.3.1 keeps the 3.3 hardening work and adds Omarchy 4.6
compatibility, first-class scene switching, a debounced keybind wrapper, and the
stock Display panel's layout and readability refinements. Existing settings and
keybinds keep working; no configuration migration is required.

## Reliability and Omarchy 4.6 compatibility

- **Modeset-safe command timeouts.** `reload` and `hl.monitor` power changes now
  get a 10-second bound, because a 4K DRM modeset can take over three seconds;
  the old 3-second bound could kill `hyprctl` and roll back a power change. Fast
  IPC queries (`configerrors`, `focus`) keep the 3-second bound, and the outer
  lock and panel timeouts are widened in step.
- **Guarded layouts own their monitor settings.** Generated layouts now set
  `omarchy_monitor_panel_settings = false` inside the existing
  `if layout_active then` block. Omarchy 4.6's `default/hypr/monitor-settings.lua`
  can no longer override Monitor Desk rules on reload or after
  `omarchy refresh hyprland`, while the guard still fails open when it is
  inactive.
- **Identity reconciliation comes first.** `cmd_toggle` reconciles EDID
  identities before resolving a monitor, so alias-based keybinds keep working on
  the first press after DRM connector renumbering.

## Scene switching and debounced keybinds

- **`only <id>...` and `enable-all` are first-class verbs.** Each scene switch
  uses a single reload under the backend lock, with blackout protection,
  returning-display slot placement, pending-trial gating, and full
  `state.json`/`config.json` rollback.
- **`bin/monitor-keybind` is the recommended keybind target.** It adds a
  non-blocking `flock` debounce, so pressing a key twice during a slow modeset
  cannot queue a reversal. Progress, success and failure are reported through
  `omarchy-notification-send`, with the progress toast replaced in place.
  `bin/monitor-switcher` remains the direct backend for scripts.

## Stock Display panel best practices

- Resolution choices show native-aspect modes of at least 1080p (up to five),
  labelled `4K`, `1440p` or `1080p`, and always keep the current mode selectable.
- Refresh choices collapse near-duplicate fractional timings and sub-60 Hz noise
  into the whole-Hz choices people actually pick, while preserving the running
  rate.
- A display with only one resolution or refresh rate gets a calm informational
  chip instead of a one-item dropdown.
- The panel adapts its width: `460` px for one display, `760` px for two, and
  `1040` px for three or more, with extra room in Arrange.
- Scrolling the bar icon adjusts the focused display's brightness and reports it
  through Omarchy's native OSD. A closed panel probes brightness once per focused
  display rather than polling.
- `Ctrl + h/j/k/l` (`Ctrl + Arrows`) arranges displays inline; from the gallery
  it opens Arrange with the highlighted display already selected.

## Upgrade notes

- The plugin ID is still `case.monitor-switcher`; commands, config/state paths,
  settings and shortcuts are unchanged. `manifest.json` is **3.3.1**.
- Update with:

```bash
omarchy plugin update case.monitor-switcher
```

[Full changelog](CHANGELOG.md) · [README](README.md)
