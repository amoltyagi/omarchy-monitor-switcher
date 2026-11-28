# Monitor Desk

## Your displays. One place.

Resolution, refresh rate, scale, **rotation**, power and layout for every
monitor, in one panel for [Omarchy](https://omarchy.org). Resolution, refresh,
scale, rotation, arrangement and recovery changes are trials: verified before
you keep them, and reverted by themselves if you don't. Power toggles and CLI
position edits apply immediately.

*Formerly **Monitor Switcher**. Same plugin ID (`case.monitor-switcher`),
commands, settings and shortcuts, so updating is seamless.*

**[Install](#install)** · **[Rotate a display](#rotate-a-display)** · [Use the panel](#use-the-panel) · [Keyboard](#keyboard-controls) · [Command line](#command-line) · [What's new in 3.3.1](RELEASE-NOTES.md)

<a href="preview.png"><img src="preview.png" alt="Monitor Desk open on an Omarchy desktop: MSI and LG in landscape, the Acer in portrait, with resolution, refresh rate, scale, rotation, power, Night Light, brightness and text size." width="1000"></a>

- **Click to edit.** Resolution, refresh and scale sit right on each display.
- **Turn it portrait.** *New in 3.2:* rotate from the button on each monitor's chin.
- **Drag to arrange.** Snap screens together to match your desk.
- **Try it first.** Resolution, refresh, scale, rotation, arrangement and
  recovery changes are verified and revert in 20 seconds unless you keep them.
  Power toggles and CLI position edits apply immediately.
- **Night Light per monitor.** Warm one screen and leave another in daylight.
- **Switch it on.** A power toggle under every monitor; the last one is protected.
- **Recover your desk.** Restore the last verified layout for the monitors you have plugged in.

Settings persist across reloads and reboots. Colors follow your theme.

## Portrait, in one click.

Click the small monitor button on a display's chin (or press `O`), pick an
orientation, and watch the card turn. Screens next to it slide over so your
pointer still crosses cleanly. Keep it, or do nothing and it reverts in 20 seconds.

<a href="preview-rotation.png"><img src="preview-rotation.png" alt="Rotation menu opened from the Acer's chin button on an Omarchy desktop: Landscape standard, Portrait turned right (checked), Landscape upside down and Portrait turned left." width="1000"></a>

[How rotation works →](#rotate-a-display)

## A place for every display.

Drag portrait and landscape screens into position, or choose left, right,
above or below. Preview the layout, apply it, and keep it if it feels right.

<a href="preview-detail.png"><img src="preview-detail.png" alt="Arrangement view on an Omarchy desktop: MSI, LG and the portrait Acer as tiles in desktop space, with placement buttons and Apply arrangement." width="1000"></a>

## Night Light for each monitor.

Each monitor keeps its own saved temperature. Its menu opens directly from its
toggle, while the monitor details stay visible.
[See the Night Light menu →](assets/screenshots/night-light.png)

Full-size captures: [Main panel](assets/screenshots/displays.png) · [Rotation](assets/screenshots/rotation.png) · [Arrangement](assets/screenshots/arrangement.png) · [Night Light](assets/screenshots/night-light.png)

This is an **unofficial fork** of Omarchy's `omarchy.monitor` widget, originally
vendored from Omarchy 4.0.0 under MIT. It is not affiliated with or supported by
Omarchy. Please report plugin issues to
[this repository](https://github.com/amoltyagi/omarchy-monitor-switcher/issues).
See [UPSTREAM.md](UPSTREAM.md) for attribution and maintenance notes.

## Install

Requires Omarchy 4.x with its Lua-based Hyprland configuration and Quickshell.
The backend uses Bash, jq, coreutils and util-linux tools supplied by Omarchy.
Per-monitor Night Light also needs Python 3 and compositor support for
`wlr-gamma-control-v1` and `wl_output` version 4. No Python packages are required.

```bash
omarchy plugin add https://github.com/amoltyagi/omarchy-monitor-switcher --enable
omarchy plugin disable omarchy.monitor
```

The second command avoids duplicate display widgets; it only changes your bar
layout. Restore the built-in widget with `omarchy plugin enable omarchy.monitor`.
The two plugins have separate IPC targets, but the built-in widget's runtime-only
changes can conflict with this plugin's persisted settings.

On first use, the plugin adopts connected monitors and their current geometry
and scale. Preferred-mode entries resolve to an advertised mode matching that
geometry, preserving the running refresh rate when possible. Use the Hz chip to
choose a different advertised rate.

## Use the panel

Click the monitor icon in the bar to open the panel.

| Control | Behavior |
|---|---|
| Monitor screen | Focus that desktop; editing a setting never changes its target |
| On/Off switch | Persistently toggle that monitor (applied immediately); the last usable screen is protected |
| Rotation button (chin) | Choose landscape, portrait (either way) or upside down, then Keep within 20 seconds |
| Resolution / Hz / scale chip | Click, choose a supported value, then Keep within 20 seconds |
| Arrange… | Preview positions by dragging or using placement buttons, then Apply (a 20-second trial) |
| Night Light | Open a menu anchored to its toggle (above when space is tight); choose Off or 2500–5000 K while monitor details remain visible |
| Restore working layout… | Under More shortcuts; preview the last verified layout for this connected monitor combination |
| Brightness | Adjust the focused monitor when brightness control is available |
| Bar icon wheel | Scroll the monitor icon to adjust the focused monitor's brightness, confirmed by Omarchy's native OSD |
| Text size | Adjust shell/GTK text size through Omarchy's text-size command |
| More shortcuts | Expand optional keyboard guidance and the suggested toggle shortcut; `?` also toggles it |
| Wheel/touchpad scroll | Scroll the panel without changing values |

The gallery fits the host screen in logical coordinates and wraps to fewer columns
when its controls would otherwise be crowded. Subtle casing and screen gradients
provide depth while preserving readable labels and focus borders.

The panel adapts to the desk it describes: `460` px for a single display, `760` px
for two, and `1040` px for three or more, with extra room while arranging.
Resolution choices focus on native-aspect modes of at least 1080p (up to five,
labelled `4K`, `1440p` or `1080p`), and refresh choices collapse fractional and
sub-60 Hz near-duplicates. When a display offers only one resolution or refresh
rate, its chip is a calm informational pill rather than a one-item menu.

When a disabled monitor returns to an occupied saved position in a horizontal
row, the switcher reopens its slot and shifts monitors to its right. For example,
after joining 1 and 3, enabling 2 restores the 1–2–3 row. For other arrangements,
it uses the nearest free adjoining edge. Failed changes restore the previous
configuration; explicit overlapping arrangement edits are still rejected.
Changing a monitor's scale or resolution reflows its row or column so
neighbouring edges stay touching; if no valid layout exists, the change is
refused before anything is written.

Each chip targets its own monitor, even when another desktop has focus.
Brightness targets the focused monitor. Hz describes the compositor's display
mode, **not measured application FPS**. Off/modeless screens identify saved
settings explicitly instead of presenting them as live values.

Resolution, refresh, scale, rotation, arrangement and recovery are 20-second
Keep/Revert trials; other layout changes are blocked while one is pending. The
20-second window starts once the change has fully applied and verified, not when
you click. **Keep** saves the choice and still finalizes if the recovery
snapshot cannot be written (it warns instead of refusing). **Revert** restores
the previous configuration immediately. Power toggles and Night Light changes
apply immediately without a trial. Failed rollback reloads are retried a bounded
number of times; if they still cannot be verified, the change reports an error
instead of retrying forever, and selecting Revert again retries the restore. If
a watchdog is interrupted, the next backend invocation recovers its expired
trial.

Confirmation state stays in sync across panels. Selecting the current value
does not start a trial, and focusing another monitor remains available. A normal
timeout or an already-finished preview is not shown as a red error.

### Keyboard Controls

| Key | Action |
|---|---|
| Up/Down or `k`/`j` | Select displays, controls or picker options |
| Left/Right or `h`/`l` | Walk selections or adjust brightness/text size |
| Enter/Space | Focus the selected display, choose an option, or activate Keep/Revert |
| `m` / `r` / `s` | Open resolution / refresh / scale for the selected display |
| `t` | Open Night Light for the selected display |
| `o` | Open rotation for the selected display |
| `p` | Toggle the selected display |
| `a` | Open/close Arrange |
| `Ctrl + h/j/k/l` (`Ctrl + Arrows`) | Move the highlighted display in the spatial layout; from the gallery, opens Arrange with that display selected |
| `?` | Expand/collapse More shortcuts |
| Escape | Close the picker, return from Arrange, then close the panel |
| Tab/Shift+Tab | Move between shell panels |

In Arrange, arrows place the selected display relative to the reference display;
`n` selects the next display and Enter applies the preview. `Ctrl + h/j/k/l` (or
`Ctrl + Arrows`) arranges inline: from the gallery it opens the layout editor
with the highlighted display selected, then moves it in one chord. All monitor
numbers match config order, regardless of their current physical position.

### Open the panel from anywhere

Plugins cannot register Hyprland keybindings, so add one yourself to
`~/.config/hypr/bindings.lua`, the same way Omarchy binds `SUPER+CTRL+A` to
Audio:

```lua
o.bind("SUPER + CTRL + M", "Monitor Desk", "omarchy-shell shell toggle case.monitor-switcher")
```

`SUPER+CTRL+M` is unbound on a stock Omarchy install; check
`omarchy menu keybindings --print` first if you have custom bindings. To reuse
Omarchy's own Display key instead (it opens the built-in monitor panel), unbind
it first:

```lua
hl.unbind("SUPER + CTRL + D")
o.bind("SUPER + CTRL + D", "Monitor Desk", "omarchy-shell shell toggle case.monitor-switcher")
```

### Toggle displays without the panel

To toggle displays without opening the panel, add bindings to
`~/.config/hypr/bindings.lua`. Numbers follow **config order**, not connector names.
Nothing is bound by default: the panel lists `SUPER + SHIFT + CTRL + 1…N` only as
a suggested convention, so add whichever bindings you want.

Use `bin/monitor-keybind` as the recommended target for these bindings. It wraps
the same verbs, debounces repeated presses with a non-blocking `flock` (so a
double-tap during a slow modeset cannot queue a reversal), and reports progress
and the result through `omarchy-notification-send`. `bin/monitor-switcher` remains
available for scripts that want the backend's direct output.

```lua
o.bind("SUPER + SHIFT + CTRL + 1", "Toggle display 1",
  os.getenv("HOME") .. "/.config/omarchy/plugins/case.monitor-switcher/bin/monitor-keybind toggle 1")
o.bind("SUPER + SHIFT + CTRL + 2", "Toggle display 2",
  os.getenv("HOME") .. "/.config/omarchy/plugins/case.monitor-switcher/bin/monitor-keybind toggle 2")
o.bind("SUPER + SHIFT + CTRL + 3", "Toggle display 3",
  os.getenv("HOME") .. "/.config/omarchy/plugins/case.monitor-switcher/bin/monitor-keybind toggle 3")

-- Scenes: one display only, or every connected display, in a single reload.
o.bind("SUPER + SHIFT + CTRL + 0", "Only display 1",
  os.getenv("HOME") .. "/.config/omarchy/plugins/case.monitor-switcher/bin/monitor-keybind only 1")
o.bind("SUPER + SHIFT + CTRL + 9", "Enable all displays",
  os.getenv("HOME") .. "/.config/omarchy/plugins/case.monitor-switcher/bin/monitor-keybind enable-all")
```

`only` accepts one or more ids, so `only MSI LG` keeps exactly those two displays
active. Both scene verbs apply immediately under the backend lock. Descriptions
also appear in Omarchy's `SUPER+K` keybindings sheet; adjust the plugin path if
you installed it under a different ID.

## Command line

The plugin ID and command keep their original `monitor-switcher` names, so
existing keybinds, scripts and configs continue to work.

The executable lives inside the plugin; installation does not add it to `PATH`.
Use its full path, or enable the short command for the current shell:

```bash
export PATH="$HOME/.config/omarchy/plugins/case.monitor-switcher/bin:$PATH"
```

Commands accept an output name (`DP-3`), case-insensitive alias (`MSI`), or
1-based config-order number (`1`):

```bash
monitor-switcher state                   # monitor table and overlap warnings
monitor-switcher state --json            # metadata, modes and pending trial
monitor-switcher toggle 1
monitor-switcher enable MSI
monitor-switcher disable DP-2
monitor-switcher only MSI LG              # enable only these; disable the rest
monitor-switcher enable-all               # enable every connected monitor
monitor-switcher scale MSI 1.875          # round to a Hyprland-compatible scale
monitor-switcher scale-trial MSI 1.875    # same setting with Keep/Revert
monitor-switcher focus LG                # focus without changing monitor power
monitor-switcher mode MSI 2560x1440@239.85 # try an exact advertised mode
monitor-switcher refresh MSI 240         # begin trial; prints confirmation token
monitor-switcher rotate Acer 90          # rotation trial: 0, 90, 180, 270, next, prev or t0–t7
monitor-switcher confirm <token>         # keep the trial mode
monitor-switcher revert <token>          # restore previous settings
monitor-switcher apply                   # apply the saved layout
monitor-switcher recover                 # try the last verified layout for this monitor set
monitor-switcher migrate                 # add the boot guard to a pre-3.2.2 layout (the panel does this)
```

Only the trial verbs wait for **Keep**/**Revert**. The rest apply immediately;
layout changes among them restore the previous configuration if the result cannot
be verified.

| Commands | Confirmation |
|---|---|
| `refresh`, `mode`, `scale-trial`, `rotate`, `arrange`, `recover` | 20-second Keep/Revert trial; prints a token |
| `toggle`, `enable`, `disable`, `only`, `enable-all`, `move`, `swap`, `pack`, `scale`, `apply`, `focus`, `migrate` | Applies immediately (no token) |

Refresh requests must match an advertised rate, e.g. `74.98` rather than `75`
when the monitor advertises `74.98`. Only connected, active monitors can start
a refresh trial. The panel's scale control and `scale-trial` round the new scale
against the configured mode, so they need a mode with a refresh rate (`WxH@Hz`);
a rate-less mode is refused with a clear error. The direct `scale` verb only
needs the mode's width and height.

### Rotate a display

Click the small monitor button on a display's chin (or press `o`) and choose an
orientation. The card reshapes, the screen turns, and **Keep** saves it. If a
sideways pointer makes that awkward, do nothing: it reverts after 20 seconds.
Labels describe which way you physically turn the monitor, so choose
**Portrait · turned right** after turning it clockwise.

A turned screen changes its desktop footprint, so the switcher treats it like a
pivot stand: in a row the screen keeps its left edge and centres vertically, and
displays to its right slide over to stay touching (columns work the same way,
downward). In other layouts it pivots about its centre, or takes the nearest
free edge that keeps every screen connected. If no valid layout exists, rotation
is refused before anything changes; use Arrange first. Half turns (0°↔180°) move
nothing.

```bash
monitor-switcher rotate Acer 90      # 0, 90, 180, 270; next/prev turn by 90°
monitor-switcher rotate 3 t5         # raw Hyprland transform 0–7 (4–7 mirror)
```

| Value | Result |
|---|---|
| `t0` | Landscape |
| `t1` | 90° |
| `t2` | 180° |
| `t3` | 270° |
| `t4` | Landscape, mirrored |
| `t5` | 90°, mirrored |
| `t6` | 180°, mirrored |
| `t7` | 270°, mirrored |

Degrees keep any mirroring configured in `transform`; the panel offers only
the four unmirrored rotations. Touchscreen and tablet input mapping is not
rotated by this plugin.

### Arrange displays

Click **Arrange…**, turn on at least two displays, and drag their rectangles to
match your desk. Edges snap together. Alternatively select a display, choose a
reference, and use Left/Right/Above/Below. **Align in a row** previews the saved
config order. **Apply arrangement** starts a verified 20-second trial.

The map shows **logical desktop space** (resolution divided by scaling), so its
proportions can differ from the physical-size illustrations in the overview.
Overlaps and disconnected islands are rejected to keep pointer travel usable.
Changing a scale or resolution reflows the affected row or column so
neighbouring edges stay touching; if no valid layout exists, the change is
refused before anything is written.

```bash
monitor-switcher plan                    # compute layout without applying it
monitor-switcher move LG 2048x0          # pin an origin in logical pixels
monitor-switcher move LG above MSI       # left-of, right-of, above or below
monitor-switcher swap MSI LG             # swap config order; re-pack as a row (all pins cleared)
monitor-switcher pack                    # clear all pins; pack left-to-right
monitor-switcher arrange '[{"output":"DP-3","x":0,"y":0},{"output":"DP-2","x":2048,"y":0}]'
```

A relative `move` (`left-of`, `right-of`, `above`, `below`) pins every screen's
resolved position so the rest of the desk cannot drift; `move <id> XxY` keeps
exactly that origin. `swap` exchanges config order and resets the arrangement to
a packed row, clearing all pins. Geometry comes from configured resolution,
scale and rotation, not a temporary live fallback. `plan` does not apply a
layout, but may update config metadata (adopted monitors, normalized settings
and geometry snapshots). Use this plugin or another monitor-layout manager, not
both: tools writing rules for the same output can overwrite each other.

### Night Light and recovery

Night Light is independent for each active monitor. Click its toggle to open
the temperature menu; the other displays keep their own settings. The menu opens
above the toggle when there is not enough room below. Off restores that output's
original gamma; the cool illustration means no plugin warming, not an additional
blue filter. Preferences follow the monitor identity when available and reapply
on reconnect or shell restart. A conflicting gamma controller (for example
another app holding this output's gamma) is retried with backoff; if it stays
unavailable, a visible error is reported. A separate global Night Light, such
as hyprsunset, still affects every monitor and can compound this plugin's
warming.

Successful applies and confirmed trials save the latest verified layout for
up to eight connected monitor combinations. **Restore working layout…** starts
a normal Keep/Revert trial; plugging in monitors does not automatically switch
profiles. A failed trial never replaces the verified snapshot. Rollback keeps
its backup until the surviving monitors match the previous working state.
Power changes continue even if disabling a monitor destroys its panel.

## Configuration

Edit `~/.config/monitor-switcher/config.json`, then run `monitor-switcher apply`.
Array order is **config order**: it determines packing, numbered ids and shortcut
numbers (`1` is the first entry). It does not track the monitors' current
left-to-right screen position.

```json
[
  { "output": "DP-3", "alias": "MSI", "scale": 1.875, "mode": "3840x2160@240" },
  { "output": "DP-2", "alias": "LG", "scale": 1.25, "mode": "3840x1600@74.98" },
  { "output": "DP-1", "alias": "Acer", "scale": 1.875, "transform": 0 }
]
```

| Field | Meaning | If omitted | Adopted on first run |
|---|---|---|---|
| `output` | Connector name from `hyprctl monitors all` | Required | Every connected non-FALLBACK connector, left-to-right |
| `alias` | Display name and optional CLI identifier | Output name | Monitor model from EDID |
| `scale` | Per-monitor scale factor | `1` | Current running scale |
| `mode` | Hyprland mode, such as `3840x2160@240` | `preferred` | `preferred` |
| `transform` | Rotation/reflection; `1` is 90°, `2` is 180°, `3` is 270°; 4–7 add mirroring. Set with `rotate` or the panel | `0` | Current running transform |
| `position` | Optional pinned origin, such as `2048x0` | Automatic packing | Current origin, so the first run preserves the desk |
| `mode_w`, `mode_h` | Managed geometry snapshot of the preferred mode; do not edit manually | Filled from the live mode on the next run | Current mode geometry |
| `identity` | Managed EDID make/model/serial used to match a monitor across connector changes; do not edit manually | Added from EDID on the next run while connected; without it only connector matching is possible | Captured from EDID |

Newly connected monitors are appended with the same adoption defaults. The
backend can add transient bookkeeping fields while rebinding a monitor (for
example `previousOutput`); these are removed automatically and are not settings.

Monitor identity is used to keep settings with the right physical monitor.
Unique identities are matched across connectors, so swapping two cables rebinds
each entry and its on/off state instead of failing. A different monitor plugged
into a known connector is adopted in that entry rather than reported as an
error. An entry whose monitor is absent while its connector is now used by
another entry is parked as `PARKED-<old output>` (for example `PARKED-DP-1`):
it shows as disconnected, keeps its identity, settings and off-state, and
rebinds automatically when the monitor returns. Parked entries stay in config
order, so one can occupy a number; commands that need that monitor report it as
disconnected. Monitors that report identical identities fall back to connector
matching.

`state`, `plan` and `apply` also persist small metadata repairs while they run
(a pending trial keeps `state` read-only): unclean scales are rounded to
Hyprland's clean steps, an explicit mode the monitor no longer advertises is
mapped to an advertised rate (or `preferred`), and missing geometry snapshots
are filled in. These repairs do not change the live layout by themselves; a
layout change applies on the next command or trial.

Each connector must appear only once. The backend reports duplicate entries
instead of generating competing rules. Temporary FALLBACK outputs are not
adopted. A modeless output remains visible with a recovery status; it does not
hide the other monitors.

Keep a wildcard fallback in `~/.config/hypr/monitors.lua` for unmanaged outputs,
rather than competing explicit rules:

```lua
hl.monitor({ output = "", mode = "preferred", position = "auto", scale = 1 })
```

| File | Purpose |
|---|---|
| `~/.config/monitor-switcher/config.json` | Monitor order and settings |
| `~/.config/monitor-switcher/night-light.json` | Per-monitor Night Light preferences |
| `~/.local/state/monitor-switcher/state.json` | Disabled outputs (validated; invalid content falls back to the default shape) |
| `~/.local/state/monitor-switcher/working-layouts.json` | Last verified layout for up to eight monitor combinations |
| `~/.local/state/monitor-switcher/refresh-pending.json` | Temporary trial and rollback backup |
| `~/.local/state/monitor-switcher/refresh-watchdog.json` | Startup record of the detached trial watchdog (temporary) |
| `~/.local/state/monitor-switcher/lock` | Held while a backend command runs; serializes layout changes |
| `~/.local/state/omarchy/toggles/hypr/monitor-switcher.lua` | Generated, guarded rules sourced on reload; its directory is created if missing |
| `$TMPDIR/monitor-switcher-action.*` | Temporary log for a detached panel action; removed when it finishes |

Night Light also reads `config.json` to identify monitors by output and EDID,
but keeps its preferences in `night-light.json`.

File access is guarded and bounded: reads reject symlinks, special files and
oversized input. Writes are staged as hidden `.<name>.XXXXXX` files in the
target directory and atomically renamed. Layout commands are serialized.
Refresh trials back up both config and generated rules, validate reload results,
and verify the active mode before confirmation. An unreadable, malformed or
wrong-shaped `state.json` is ignored with a warning and treated as the default;
a corrupt recovery history is replaced with a fresh one instead of blocking
Keep.

`monitor-switcher migrate` only rewrites a generated file whose lines exactly
match the generator. It refuses hand-edited files and files containing Lua block
comments (`--[[ … --]]`) and leaves them untouched; run
`monitor-switcher apply` to regenerate such a file instead.

### Boot guard

The generated rules are applied only while at least one monitor your config
leaves enabled is physically present, according to the kernel's DRM connector
status (`/sys/class/drm/card<N>-<name>/status`, <N> = 0–15; available before
Hyprland lists its outputs). If none of those connectors reports `connected`, no
layout rules apply and every plugged-in display lights up, so an unplugged
monitor cannot leave the session black. Unplugging the last enabled monitor
brings the other displays back; plugging it in again restores the saved layout.

The guard checks connector presence, not power. A monitor that is connected but
switched off, on a different KVM input, or emulating EDID still counts as
connected, so the configured layout (including other displays staying off) still
applies. Connectors exposed on a DRM card above 15 fail open: the layout is not
applied, but the session stays visible.

## Update

For a regular Git-managed installation:

```bash
omarchy plugin update case.monitor-switcher
```

The updater shows the diff, fast-forwards after confirmation, and validates
locally. Marketplace verification is a separate exact-commit snapshot; it does
not pin an installed plugin to that commit.

Maintainers: bump `manifest.json`, update [CHANGELOG.md](CHANGELOG.md), update
root `preview.png` when artwork changes, tag the release, then push. The
marketplace's daily refresh can pick up new metadata and previews, but it does
not move the listing to the new code on its own: the entry keeps serving the
last verified commit until a verification request for the new HEAD is approved.
To verify the new snapshot, submit the
[Verify or update a listed plugin form](https://github.com/omacom/omarchy-plugin-marketplace/issues/new?template=verify-plugin.yml)
with the full new HEAD SHA and action **Verify and publish a newer upstream
commit**. Passing automation still requires marketplace-maintainer approval.
See the [marketplace update guide](https://github.com/omacom/omarchy-plugin-marketplace/blob/main/SUBMISSION.md#update-an-existing-listing).

## Development

For live development, link the repository into the user plugin directory:

```bash
ln -s ~/Work/omarchy-monitor-switcher ~/.config/omarchy/plugins/case.monitor-switcher
omarchy plugin validate ~/Work/omarchy-monitor-switcher
omarchy restart shell
```

Validate using the real repository path, not the installed symlink. Backend edits
apply on the next invocation. Restart the shell if QML changes do not appear.
Never modify packaged Omarchy files.

```bash
node --test --test-isolation=none tests/*.test.js
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
for f in bin/monitor-switcher bin/monitor-action bin/monitor-keybind; do bash -n "$f"; done
QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software QT_QPA_PLATFORMTHEME= \
  /usr/lib/qt6/bin/qmltestrunner -input tests/ui -import tests/ui/imports
```

`--test-isolation=none` exposes individual assertions on Node 26; the default
subprocess isolation reported only file-level failures in this environment. The
backend suite takes several minutes. If a run is killed by a timeout it can leave
stub `_refresh-watchdog` and verification processes behind, using a temporary
`monitor-switcher-test-*` HOME; stop those processes and remove those temporary
directories. They use a fake `hyprctl` and never touch the live compositor. Run
the syntax check as a loop: a single `bash -n` with two file arguments checks
only the first file.

Backend tests use temporary HOME directories and a fail-closed compositor stub,
not live displays. They cover mode selection, fractional rates, pending trials,
watchdog recovery, rollback, concurrency, unsafe paths and layout guards. Model
tests cover refresh matching, gallery proportions, exact scale stops and
arrangement snapping/connectivity. Offscreen QML tests exercise the actual
interactive components with isolated theme tokens: dragging, per-card targeting,
wheel behavior and pending power switches. They never call a live monitor backend.

Before shipping, inspect the live gallery and keyboard navigation, confirm that
scrolling cannot edit values, and check that toggles survive a reload. IPC state:
`omarchy-shell case.monitor-switcher state`. See [UPSTREAM.md](UPSTREAM.md) before
syncing changes from Omarchy's widget.

## Uninstall

Confirm or revert any pending refresh trial before removing the plugin.

```bash
omarchy plugin enable omarchy.monitor
omarchy plugin remove case.monitor-switcher
rm -f ~/.local/state/omarchy/toggles/hypr/monitor-switcher.lua
hyprctl reload
```

Restore any explicit monitor rules you need in `~/.config/hypr/monitors.lua`.

## License

MIT. See [LICENSE](LICENSE) for plugin code and
[LICENSE.upstream](LICENSE.upstream) for the Omarchy-derived widget code.
