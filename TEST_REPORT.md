# Test report: final audit

Date: 2026-11-26. Environment: Node 22, Chrome (Chromium, headless, via Playwright), Linux. No Firefox, Safari, GPU or real CNC controller was available.

## Result

| Suite | Checks | Result |
|---|---|---|
| Node unit suites (`npm test`, 126 suites in 29 files, includes new `tests/audit.test.js`) | 808 | all pass (about 20 s) |
| e2e: app shell | 46 | all pass |
| e2e: editor | 74 | all pass |
| e2e: import / export | 62 | all pass |
| e2e: STL | 60 | all pass |
| e2e: 3D view | 66 | all pass |
| e2e: toolpaths | 44 | all pass |
| e2e: post / preview | 72 | all pass |
| e2e: PDF | 12 | all pass |
| e2e: drawing / dimensions | 28 | all pass |
| e2e: travel | 8 | all pass |
| **e2e: audit (new)** | 47 | all pass |
| **Total** | **1,327** | **0 failures** |

Before the audit the Node suite had 794 tests; the audit added 7 Node tests and 47 browser checks, and fixed defects listed below. The only run of the audit script against the unfixed code was during development (see "Failures seen before fixing").

## What the audit covered

**Memory leaks and listener cleanup.** Static scan of every `addEventListener`, timer, `requestAnimationFrame`, observer, object URL, worker and store subscription, then a browser test that patches `addEventListener` before the app loads, runs `camApp.destroy()`, and requires that no window, document or media-query listener added by app code is left, and that the store has no subscribers (`store.subscriberCount`). Canvas-level listeners use one `AbortController` per component and were already correct.

**Hi-DPI.** At device pixel ratios 1, 1.25, 1.5, 2 and 3 (page created at that ratio): backing store equals the CSS size times the ratio (rounded), the editor reports the same ratio, screen to world to screen is exact, and the pointer is reported in CSS pixels. A ratio change while the page is open (CDP override, as with browser zoom) resizes the canvas. No defect found.

**Unit conversion.** mm to in to mm returns job size, safe Z, tool diameter and feeds, operation depths and shape nodes to within 1e-3 mm. The same project posted in G21 and G20 is parsed back with the independent G-code parser: bounds agree within 0.02 mm, cutting length within 1 %, and every mm/min feed has an inch/min counterpart within 2 %. Move counts differ slightly (for example 345 vs 329 moves in one operation) because arc flattening uses a unit-specific tolerance; that is expected. No defect found. Import units (SVG, DXF `$INSUNITS`, PDF user units) are covered by existing import tests.

**Worker error handling.** Reviewed `io/worker-client.js` and `ui/toolpath-service.js` and the existing fake-worker tests: worker never starts, crashes mid-task, hangs and is cancelled, cancel while queued, soft cancel, data that cannot be cloned, dispose with queued jobs, fallback to the main thread. All present and passing. Not found: any timeout for a task that never finishes (documented as a limitation; the user can cancel).

**Performance with 10,000+ nodes** (Node, one 12,000-node outline unless noted):

| Operation | Before | After |
|---|---|---|
| Profile, smooth outline | 1.06 s | 0.29 s |
| Pocket, smooth outline | 25.1 s, then error "Boolean noding did not converge" | 0.74 s, 47k moves |
| Profile, pathological (60 waves, radius of curvature 0.3 mm) | 11.7 s | 4.6 s |
| Pocket, pathological | 53 s | 3.1 s |
| Add shape, 100 snaps, 100 hit tests, save + load, undo + redo | 37 ms, 80 ms, 14 ms, 10 ms, 2 ms | unchanged (no hot spot) |
| 3,000 shapes: add, 100 hit tests, 100 snaps | 44 ms, 21 ms, 18 ms | unchanged |
| 3,000-shape profile | 2.8 s (2.8 M moves) | unchanged |

In the browser: redraw of a 12,000-node outline 3.4 ms (read-back forced, so GPU time is included), undo + redo 1.5 ms, longest main-thread stall while the worker computed the profile 44 ms. Profile of the cause: 90 % of the time was in `findSplits`, fed by 444,000 segments produced from 12,000 offset vertices.

**Accessibility** (scripted; no screen reader, axe or Lighthouse): every visible button, input, select and focusable canvas has an accessible name; page has `lang`, title and a `main` landmark; no positive `tabindex`; dialogs are named; the import dialog moves focus in, Tab stays inside after 25 presses, Escape closes it and focus returns to the opener; the status line is a live region; text contrast at least 4.5 : 1 for every text element in both themes.

**Crash recovery.** An uncaught error and an unhandled rejection both flush the autosave and show a message; reload restores the project; a corrupt autosave is moved aside (`:corrupt` key) with a message and a clean project; blocked `localStorage` (getter throws) starts the app and says autosave is off. Existing tests cover quota errors, project-file validation and fuzzed project files.

## Failures seen before fixing

1. Listener leak: after `destroy()`, 12 store subscribers were left; 1 remained (autosave) after the four panels were fixed; 0 after the autosave fix.
2. Escape did not close the import dialog (a global shortcut handler cancelled the default); other shortcuts also reached the drawing behind a modal.
3. Dark theme: pressed tool button text contrast 2.77 : 1.
4. 12,000-node pocket: 25 s and failure (above).

## Mutation checks

Not run systematically. Evidence that the new tests detect the faults comes from the failures above, which occurred with the unfixed code, not from reverting each fix afterwards.

## What this does not prove

- Firefox, Safari, mobile browsers: untested.
- Real GPUs and WebGL context loss: not tested; software or default headless rendering only.
- G-code was checked with an independent parser written for these tests, not by a physical machine or a third-party simulator.
- Accessibility with assistive technology: not tested. Scripted checks cannot find every barrier.
- Timing numbers are from one container (shared CPU); expect other machines to differ. Test thresholds are deliberately loose (for example 8 s for a 12,000-node pocket) so they flag order-of-magnitude regressions, not noise.
- Load tests stop at 12,000 nodes in one shape and 3,000 shapes; nothing larger was tried.

## Addendum: fonts and 3D removal

Node: +7 tests (55 fonts load and set every printable ASCII character with finite, em-sized outlines; unique ids and files; licences present; tool model geometry; coarse and full mesh levels). All 11 browser suites re-run and pass. In Chrome the sample project's simulation runs at 0.068 mm cells (2191 x 1461); the full mesh takes about 450 ms to build and the coarse mesh used during playback about 50 ms. Visual checks were by screenshots at 2x pixel ratio; there is no automated image comparison, and software-renderer output was not re-inspected.
