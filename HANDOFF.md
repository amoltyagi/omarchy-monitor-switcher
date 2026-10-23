# Monitor Desk handoff — historical engineering log

> **Historical engineering log.** This file records how the plugin was built; it
> is not current documentation. The current release is manifest `3.3.0`, public
> name **Monitor Desk** (renamed in 3.2.1 — earlier entries still say "Monitor
> Switcher"). Statements below describe the tree as it was when written and may be
> stale. See [README.md](README.md), [CHANGELOG.md](CHANGELOG.md) and
> [UPSTREAM.md](UPSTREAM.md) for current behavior.

## Entry point and working-tree state

Repository (local checkout): `~/Work/omarchy-monitor-switcher`.
Installed plugin symlink: `~/.config/omarchy/plugins/case.monitor-switcher`.
Project mirror: `~/.codex/.chatgpt-projects/<project-id>` (local-only; not part
of the repository).
The mirror's `sources/` is read-only. No synced source was changed.

The repository already had substantial uncommitted work when this task began
(per-output night light, detached actions, recovery and UI work). Preserve it.
The user subsequently authorized committing all changes and pushing to GitHub.
At the time of this entry the release was 3.1.0 and the public name was Monitor
Switcher (later renamed to Monitor Desk; current release 3.3.0). Existing
release/history claims in RECOVERY-NOTES.md (a local-only, git-ignored file)
refer to prior work.

## User requests handled

- Night Light choices should open at their own toggle, not inside the monitor illustration.
- Fix crowded/overlapping controls on LG and adapt to available display space/scaling.
- Inspect screenshots on every physical monitor.
- Re-enable the middle monitor after the user closes its gap by arranging 1 and 3 together.
- Add subtle macOS-like depth, gradients, and readable borders/text.
- Leave a portable explanation for another harness.

## Implementation

### UI

`DisplayGallery.qml`: separate `editing` (mode/refresh/scale inside the screen)
from `nightEditing`. A Qt Quick Controls Popup is parented to each Night Light
chip and opens below it, or above when there is insufficient space. Positive
window-edge margins keep it onscreen; opening recalculates available space. It shares the existing choice model, cursor, keyboard
selection and per-output apply signal. Outside press/Escape close it. Monitor
specifications remain visible. The chip exposes its popup for QML tests.

The resolution/status group has its own top-anchored row instead of being
vertically centered over the bottom refresh/scale row. `Model.galleryLayout`
now accepts optional `minimumHeight`; gallery requests 160 styled units and
wraps columns when controls would be crowded. Width/height use logical Qt
coordinates and Omarchy Style spacing; do not multiply by physical monitor scale.
`Panel.qml` requests 1160 styled units, fitted by KeyboardPanel to available
screen width. Its existing vertical ScrollView accommodates wrapped rows.

Monitor casings use a light-to-shaded gradient. Screens have a stronger but
subtle cool/warm gradient, diagonal reflected-light band, inner edge highlight,
and existing offset shadow. Fonts remain theme foreground; focus borders remain
accent. No raster assets, global theme settings or packaged Omarchy code changed.

### Returning monitor placement

`bin/monitor-switcher`: new `place_returning_display(output, live)` runs only
when enabling a currently disabled monitor, after removing its disabled flag,
inside the existing rollback-protected subshell.

It calculates logical boxes with the existing mode/scale/rotation helper.
If the returning box does not collide, positions are unchanged.
For a horizontal row (all boxes share a vertical interval), it reopens the old
slot, shifting boxes at/right of the insertion position by the returning width.
Thus 1–3 at x=0,1920 becomes 1–2–3 at x=0,1920,3840 when 2 returns.
If a box extends from the left into the saved slot, insertion begins after it.
Every proposed row is rechecked for overlap before writing.

For non-row layouts, it enumerates touching edge placements around active
boxes, rejects collisions, and chooses the one nearest the saved position.
It moves only the returning display in this fallback. Resolved active positions
are pinned so unpinned successors cannot accidentally follow the moved output.
Explicit Arrange/move/scale overlap validation remains strict. Ordinary apply
still verifies live geometry and power. Failure restores state/config and the
previous generated layout using existing rollback behavior.

Disabling a monitor does not automatically compact your arrangement; you retain
control of that operation. These changes concern explicit enable/toggle, not
automatic cable-hotplug restoration. On extremely small logical desktops, the
existing panel fitting/scrolling still applies; every advertised hardware mode
was not cycled during testing.

## Verification and screenshots

Actual screenshots were captured with `grim`, then cropped (no image generation).
Screenshots in the project mirror's `verification/`:

- `lg-before.png`: original LG crowding, most visible in disabled monitor cards.
- `lg-125-percent.png`: LG DP-2, 3840×1600, ~74.98 Hz, scale 1.25.
- `msi-187-5-percent.png`: MSI DP-3, 3840×2160, 240 Hz, scale 1.875.
- `acer-200-percent.png`: Acer HDMI-A-1, 3840×2160, ~60 Hz, scale 2.
- `acer-1080p-200-percent.png`: physical Acer temporarily at 1920×1080, scale 2
  (960×540 logical desktop), confirming wrapping/scrolling and the upward popup.

All three final screenshots were visually inspected, including an open Night
Light popup. A popup may target a different card than the physical screen hosting
the panel; that is intentional, and per-output targeting has an interaction test.
The screenshots reflect the user's active theme at capture time.

The additional 1080p check found a bottom-edge popup clipping bug. The final
implementation opens above the toggle and constrains to screen margins; its
actual screenshot and a dedicated QML interaction test both pass. The Acer was
then restored to its saved 4K mode.

Tests added/extended:
- QML: popup belongs to its chip, monitor specifications remain visible, per-output
  night-light signal is correct; actual row geometry does not overlap at panel
  widths 480, 760 and 1060 with MSI/LG/Acer physical proportions; upward opening
  near the window bottom keeps every option within the viewport.
- Model: minimum-height wrapping at available widths 456, 736 and 1036.
- Backend: returning middle monitor reopens its slot; failed reload restores the
  saved geometry/state; mixed-scale rotated vertical setup finds a free edge.

Commands (from real repository):

```sh
node --test --test-isolation=none tests/*.test.js
node --test --test-isolation=none --test-name-pattern='returning' tests/backend.test.js
QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software QT_QPA_PLATFORMTHEME= /usr/lib/qt6/bin/qmltestrunner -input tests/ui -import tests/ui/imports
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'
for f in bin/monitor-switcher bin/monitor-action; do bash -n "$f"; done
git diff --check
```

Node 26's default subprocess test isolation reported only file-level failures in
this environment. `--test-isolation=none` exposes useful individual assertions.
The first new rollback assertion incorrectly required preservation of an extra
trailing newline. It was corrected to compare JSON values and the exact generated
Lua. The implementation already restored the correct values.

## Runtime/reload notes

QML changes through the installed symlink did not visibly apply with
`omarchy-shell shell rescanPlugins`; `omarchy restart shell` loaded them.
Read IPC with `omarchy-shell case.monitor-switcher state`; open/close with
`omarchy-shell case.monitor-switcher open` / `close`.

Hyprland here uses Lua APIs, e.g. `hyprctl eval 'hl.dispatch(hl.dsp.focus({monitor="DP-2"}))'`.
Temporary runtime monitor enabling needs `disabled=false` explicitly; merely
supplying mode/scale does not clear a previous disabled flag. These temporary
rules were removed with `hyprctl reload`, followed by `hyprctl configerrors`.

At task start LG alone was enabled. During the task the saved selection changed
to Acer alone (`state.json.disabled` contains DP-2 and DP-3). Final cleanup
restored that latest saved configuration, not the earlier LG-only selection.
No saved monitor preference files or night-light preferences were edited for
visual QA. Secondary monitor activation/deactivation can relocate workspaces.

## Relevant pre-existing architecture

`Panel.qml` is instantiated per physical screen. `PanelRegistry.js` selects the
IPC owner, shares snapshots and fences stale/in-flight actions. Do not bypass
that ownership when adding actions. `bin/monitor-action` detaches an action so
disabling its originating screen cannot terminate it. `bin/monitor-nightlight.py`
owns per-output gamma state and persistence. `Model.js` owns shared layout and
selection calculations. `ArrangementEditor.qml` is a preview; backend validation
and verification are authoritative. Recovery and trial/watchdog behavior were
already present and remain intact.

Persistent paths: `~/.config/monitor-switcher/config.json`,
`~/.config/monitor-switcher/night-light.json`, `~/.local/state/monitor-switcher/`,
`~/.local/state/omarchy/toggles/hypr/monitor-switcher.lua` (generated).
Do not edit `/usr/share/omarchy` or reset the dirty repository.

## Final validation record

- QML: 11 passing results (9 interaction cases plus setup/cleanup), including
  responsive row geometry and upward popup containment.
- Model/registry/action: 24 tests passed.
- Python per-output night-light tests: 9 passed.
- New returning-display backend cases: all 3 passed, including rollback.
- Bash syntax, Git whitespace checks and Hyprland configuration checks passed.

An earlier full backend run reported 70/71 because a comment-only edit changed
the shell file while a long-lived recovery process was still reading it. Its
error was a transient syntax error at a moved line, not a failed geometry or
rollback assertion. The same case passed immediately against the unchanged file.
Final full-suite verification therefore used a frozen copy under
`$TMPDIR/monitor-fix/frozen/` to prevent mid-execution edits.

No live middle-monitor failure was deliberately induced; placement and failure
rollback were exercised through the fail-closed compositor fixture. All physical
UI checks and the temporary low-resolution check were done on the actual displays.

Final frozen backend run: **71/71 passed**, including the recovery case above
and all three new returning-monitor scenarios (270 seconds). The frozen backend
was byte-for-byte identical to the installed file (`cmp` verified). Together with
24 model/registry/action tests, all **95 Node tests passed** in final verification.
Python: **9/9 passed**. QML: **11 passing results**, no failures. There are no
outstanding failures from this task. The raw backend log is saved alongside the
screenshots in the project mirror as `verification/backend-results.txt`.

## GitHub publication preparation

The user authorized committing all accumulated changes and pushing to GitHub,
updating documentation, and replacing the previous screenshots. Public artwork
now gives almost the entire canvas to the plugin with one short caption. Fresh
real captures replace `assets/screenshots/displays.png` and `arrangement.png`;
`night-light.png` adds the open toggle menu. `preview.png` highlights MSI 4000 K,
LG 5000 K, Acer Off. These were actual independent gamma states, verified through
IPC. Original Night Light preferences were restored afterward, and the temporary
Acer activation was undone. MSI and LG were active before and after capture.

README, manifest, release notes, changelog, attribution/component documentation
and screenshot provenance have been updated for 3.1.0. At that release, branding
was “Monitor Switcher” without a version suffix; the manifest/tag retain semantic
versions. No external marketplace messages were sent as part of this publication
task.

## Publication complete

All accumulated implementation, tests, documentation and replacement screenshot
assets were committed and pushed to `origin/main` on September 16, 2026.
Implementation/release commit: `37d19d1428d13c45b2e8480de7ee8bda155284cf`.
Tag: `v3.1.0`.
Release: https://github.com/amoltyagi/omarchy-monitor-switcher/releases/tag/v3.1.0
Public title: **Monitor Switcher — Independent Night Light**.

The release was published (not a draft) and all five screenshot/preview attachments
were verified: preview.png, preview-detail.png, displays.png, night-light.png,
arrangement.png. Release-body images use immutable URLs at the implementation
commit. Main README embeds the replacement previews at their existing paths.
Original Night Light preference bytes were verified restored. The user continued
changing their active monitor selection during publication; no later selection
was overridden by cleanup.

Final release checks: plugin manifest validation, Bash/Python syntax, whitespace,
24 model/registry/action tests, 9 Python tests and 11 QML results all passed.
The installed backend is identical to the earlier frozen 71/71 passing backend
run. Artwork was rendered and visually inspected before committing. This
publication record is a documentation follow-up; it does not change released code.

## Artwork correction — management hero, three MSI captures

The user clarified that monitor management is the main story and Night Light
should be shown as one feature in a secondary image. All three screenshots were
recaptured on MSI DP-3 at 3840×2160, 240 Hz, scale 1.875. Native panel captures
are 1993 pixels wide. Reviewed artwork preserves their native resolution with
small margins and one short caption. Order is:

1. `preview.png`: main monitor management panel (settings, power, brightness,
   Arrange), no open Night Light picker and all Night Light settings off.
2. `preview-night-light.png`: independent Night Light at MSI 4000 K, LG 5000 K,
   Acer Off, with MSI's toggle menu open.
3. `preview-detail.png`: visual arrangement and Apply controls.

The README and release body use exactly three screenshot images. The initial
README logo image was removed so these are the complete image sequence.
Raw captures replace the three existing files under `assets/screenshots/`.
Editable SVG sources now include `assets/night-light.svg`. README/release copy,
manifest descriptions and the screenshot provenance emphasize management first.
The release title becomes “Monitor Switcher — Your displays. One place.”

Acer was temporarily activated at its saved mode/scale for the examples, then
returned to its original disabled state. Night Light preferences were backed up
and restored. Neither the theme nor saved monitor configuration was changed.
This was an artwork/documentation correction; the version remained 3.1.0. Its tag
still identifies the released implementation, while updated artwork is committed
on main and referenced by immutable commit URLs in the edited release body.
The GitHub release attachments are replaced by just the three reviewed previews.

## 3.2.0 — Monitor rotation (September 25, 2026)

### Design
- Chin button (bottom-right of each monitor casing) → popup with four
  orientations and glyphs; `O` opens it. It is a popup editor like Night Light
  (`DisplayGallery.popupEditor`), so specifications stay visible. Scrolling
  closes it.
- `monitor-switcher rotate <id> <0|90|180|270|next|prev|t0–t7>` is always a
  Keep/Revert trial (`start_trial … "rotation:<t>"`; `state` reports
  `refreshPending.kind == "rotation"`). Degrees preserve the mirror bit.
- `reflow_rotated` (pivot stand): row → keep left edge, centre vertically,
  shift right-hand boxes by Δw; column → keep top edge, centre horizontally,
  shift lower boxes by Δh; otherwise pivot about the centre. If that
  overlaps or disconnects, take `nearest_free_edge`; if that fails too,
  refuse before any write. Same-footprint turns move nothing.
- `boxes_connected` / `nearest_free_edge` are now shared by Arrange,
  returning-display placement and rotation.
- `Model.galleryLayout` gives each card a slot ≥ minimumWidth (`slotX`,
  `slotWidth`); portrait art keeps true proportions centred in its slot
  (min 0.62 × minimum width) and its specification row stacks. Galleries with only
  landscape monitors are unchanged.
- `Model.ROTATION_90_TURNS = "right"`: verified on the user's Acer, where
  transform 1 is upright with the monitor turned clockwise.

### Verification
- Frozen full run: 117/117 Node (incl. 7 rotation backend cases), 15/15 QML,
  Python OK, qmllint, `bash -n`, `git diff --check`, plugin validate.
- Live: panel keyboard path (`l l o`, `j`, Enter) started a 90° trial on the
  Acer that timed out and reverted; CLI 270° trial kept; exact files and live
  layout restored. A pure rotation triggers the existing relayout bounce
  (position changed); acceptable, possible future optimisation.

### Artwork
- Captured with `grim -o DP-3` on MSI (3840×2160, 187.5%) of the user's live
  desk (Acer portrait, LG Night Light 4000 K); crops masked outside the panel.
- README/release images: `preview.png`, `preview-rotation.png`,
  `preview-detail.png`; `night-light.png` linked. `preview-night-light.png`
  was retired (old releases use immutable commit URLs).

## 3.2.1 — Monitor Desk rename and full-height artwork (September 25, 2026)

- Display name only: `manifest.name`, `barWidget.displayName`, bar tooltip,
  `logo.svg` title, README/release/artwork. ID `case.monitor-switcher`, CLI,
  config/state paths and IPC target are unchanged: marketplace IDs are
  permanent, and the ID is also the install directory, `shell.json` entry and
  keybind path.
- `Panel.qml` no longer caps content height at 600/820 styled units;
  `KeyboardPanel.fittedContentHeight` still caps it to the available screen
  height and the ScrollView scrolls beyond that. On MSI the panel is now 607
  logical px and shows Text size and the shortcut row.
- Artwork: each state is one `grim -o DP-3` frame. The panel crop is
  `(popup.x, popup.y, popup.height) × 1.875` (card origin 1837,54 at
  x=980,y=29). The desktop crop starts at x=700. SVGs draw the shadow from a
  blurred rect, so panel pixels stay identical to the capture. Wait for
  `actionRunning == false` before capture (after a focus action the panel is
  briefly dimmed). The capture helpers were `$TMPDIR/monitor-fix/cap2.sh`.

## 3.2.2 — Boot guard for unplugged selections (October 11, 2026)

- Bug: `toggles/hypr/monitor-switcher.lua` is re-sourced on every boot and
  reload, and its `disabled = true` rules were unconditional. With only one
  monitor selected and that monitor unplugged at boot, every connected
  display was disabled. Nothing could recover it: the last-display check only
  runs on toggle, the panel needs a visible screen, and
  `omarchy-hyprland-monitor-watch` only reloads the same rules.
- Fix: `guarded_layout()` wraps every `hl.monitor` rule in
  `if layout_active then … end`. `layout_active` is true when any enabled
  output's `/sys/class/drm/card<N>-<name>/status` (N = 0..15) reads
  `connected`. Sysfs is used because at the initial config parse
  `hl.get_monitors()` is not yet populated and never lists disabled outputs.
  Unknown names fail open (nothing disabled).
- `hl.on("monitor.added"/"monitor.removed")` calls `hyprctl reload` only when
  the sysfs answer differs from the load-time one, so it cannot loop. Lua
  state is reset on reload (verified: a global set via eval is `nil` after
  reload), so the hooks never stack.
- The `wanted` table holds bare quoted names (no `output =`), so the test
  stub's line parser still sees only the real rules. Output names must match
  `^[A-Za-z0-9_.-]+$`.
- Not yet reproduced end-to-end with a physical unplug and reboot.

## 3.2.3 — Automatic boot-guard migration (October 11, 2026)

- Gap in 3.2.2: the guard lives in the generated file, not the plugin code, so
  updating the plugin left existing unguarded files in place until the next
  regeneration.
- `cmd_migrate` (`monitor-switcher migrate`): no file or a file already
  containing `local layout_active = wanted_connected()` → exit 0 with no
  write. Otherwise each non-blank, non-`--` line must fully match the
  disabled rule or the enabled rule (mode `WxH[@Hz]` or `preferred`, numeric
  position/scale, transform 0–7, name `^[A-Za-z0-9_.-]+$`). Any other line, or
  no enabled output, → refuse (exit 1) and leave the file untouched. Matched
  lines are re-emitted through `guarded_layout`. No `hyprctl` call: the
  layout is identical, and the guard and hotplug hooks take effect at the next
  boot or reload.
- Goes through the normal backend lock; while a refresh trial is pending it
  exits 75 like other layout verbs, and the next panel load retries.
- `Panel.qml`: `migrateProc` (bounded `timeout -k 1 15`, output discarded) is
  started from `Component.onCompleted` before the first state refresh. Each
  panel instance may run it; the lock and idempotence make that harmless.
- For marketplace review: the only new startup behaviour is this one-time,
  idempotent rewrite of the plugin's own generated file, using the plugin's
  existing atomic, symlink-refusing `write_file`.

## Unreleased — global "open panel" key (October 13, 2026)

- The user's machine binds `SUPER + CTRL + M` → `omarchy-shell shell toggle
  case.monitor-switcher` in `~/.config/hypr/bindings.lua` (modelled on
  Omarchy's `SUPER + CTRL + A` → `omarchy-shell shell toggle omarchy.audio` in
  `$OMARCHY_PATH/default/hypr/bindings/utilities.lua`). Verified with
  `hyprctl configerrors` and `omarchy menu keybindings --print`.
- `SUPER + CTRL + M` was free on stock Omarchy 4.x. `SUPER + CTRL + D`
  ("Display") opens the built-in `omarchy.monitor` panel, which is not
  used here; README documents rebinding D as the alternative.
- Plugins cannot ship keybindings: the manifest schema
  (`services/PluginRegistry.qml`, `omarchy plugin validate`) has no binding
  field. Writing to the user's Hyprland config from the plugin was rejected
  as intrusive and likely to fail marketplace security review. So the change
  is docs/hint only: README "Open the panel from anywhere", one row in the
  panel's More shortcuts list, and a CHANGELOG `Unreleased` entry.
- Marketplace: listing (omacom/omarchy-plugin-marketplace) was at
  `c7535ff` = 3.2.3 with no pending request. Decision: do not request a
  verification for this alone; ship it with the next functional release.
  Update procedure: push, then the "Plugin verification" issue form → "Verify
  and publish a newer upstream commit" with plugin ID, repo URL and full
  40-char HEAD SHA; needs maintainer approval.
- Validation: model 18/18, registry 7/7, action 1/1, qml.test.js 1/1,
  qmltestrunner 15/15, Python 11/11, backend 93/93, `omarchy plugin validate`
  clean.
  `tests/backend.test.js` runs for minutes; if killed by a timeout it leaves
  stub processes (`_refresh-watchdog`, `verify_layout` loops) with
  `HOME=$TMPDIR/monitor-switcher-test-*`. They use a stub `hyprctl`, not the live
  compositor; kill them and remove those temp dirs.

## 3.3.0 — Hardening release (October 23, 2026)

- A full read-only code review of the plugin (five scoped passes over the Bash
  backend, QML/UI, Night Light Python, docs/claims and tests) produced four P1
  and a set of P2/P3 findings. The local findings report and raw pass output are
  kept under `.review-artifacts/` and are not committed.
- A scoped implementation team fixed the P1s and the selected P2s:
  - **Transactions:** pre-existing `hyprctl configerrors` are baselined; a
    rollback that cannot verify stops after three attempts in a `stalled` state
    (state polls and the watchdog stop reloading; `revert <token>` resets and
    retries); the Keep deadline now starts after reload/verify/wedge/bounce;
    Keep finalizes before the best-effort recovery snapshot; state files are
    schema-checked; writes reject empty input and are fsynced before rename;
    `appliedExpected` is validated; the watchdog survives a malformed pending
    file and does not leak lock descriptors.
  - **Client refresh:** the post-verify bounce now runs one output at a time,
    never disables the last usable display, falls back to a checked reload when
    a re-enable fails, re-verifies after each bounce, and saves the recovery
    snapshot only afterwards.
  - **Identity and layout:** unique EDID identities are matched across
    connectors; a replacement monitor on a known connector is re-keyed instead
    of aborting; unmatched entries park as `PARKED-<old output>` with identity,
    settings and off-state preserved (rebinding when the monitor returns);
    `PARKED-*` names keep outputs unique. Scale/mode changes reflow neighbours
    and pin all resolved boxes; rotation tries every touching edge that keeps
    the desktop connected; relative `move` pins all boxes; `swap` resets to a
    packed row. Config normalization rounds unclean scales and maps
    non-advertised explicit modes to the nearest advertised rate or
    `preferred` with a warning.
  - **Panel:** recovery trials started in Arrange show Keep/Revert; the safe
    Revert default is preserved on vertical navigation; only the open panel
    polls and reads brightness; Night Light retries from any screen; popups can
    close from their own chip; brightness reads are time-limited and IPC
    brightness is validated; specific Night Light errors survive; migrate
    refusals are surfaced and retried; the shortcut footer says "suggested".
  - **Night Light:** an output disappearing mid-reconcile no longer kills the
    service; gamma conflicts retry with backoff; preferences/config caps are
    aligned and fresh "off" clicks no longer grow the file; Wayland send/parse
    and stdin failure paths are hardened; the range is standardized to
    2500–5000 K.
  - **Docs:** README/CHANGELOG/UPSTREAM/HANDOFF were brought in line with the
    final behavior, `__pycache__/` and `*.pyc` are ignored, and local paths were
    removed from the public handoff.
- Validation: `node --test --test-isolation=none tests/*.test.js` **165/165**
  (130 backend + 23 model + 10 registry + 1 action + 1 qmllint gate), Python
  **29/29**, offscreen qmltestrunner **16/16**, `omarchy plugin validate`
  clean, `bash -n`/`git diff --check` clean. An independent verifier reviewed
  the full diff and reran the suite: PASS.
- Release notes: no new artwork or visual redesign; version 3.3.0.
- Release state: commit `1b6ce94` (`3.3.0 - hardening release after full code
  review`), annotated tag `v3.3.0`, pushed to `origin/main` on 2026-10-23. Later
  docs-only commits are follow-ups to the same version; use the current `main`
  HEAD SHA when requesting marketplace verification.
- Marketplace: the listing keeps serving the previously verified 3.2.3 snapshot
  (`c7535ff`) until a **Verify and publish a newer upstream commit** request for
  the new HEAD is submitted and approved. Pushing a commit or tag does not
  update the marketplace entry by itself; its daily refresh only picks up
  metadata and previews.
- Not addressed in this release (recorded for later): settings for outputs
  absent at the last apply / hotplug re-apply, symlinked `$HOME`/`.config`,
  panel action timeout vs backend worst case, extreme size-ratio gallery
  layout, hover-scroll popup closing, rotation morph animation, some P3 edge
  cases, and the historical RELEASE-NOTES headline.
