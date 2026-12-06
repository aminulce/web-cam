# Web CAM

A browser-based CAM program in the spirit of VCarve / Aspire: draw or import 2D vectors and 3D models, set up a job, generate toolpaths, preview and simulate them, and post G-code. Static files only: `index.html`, ES modules, no build step, no runtime dependencies.

## Run it

```
python3 serve.py 8765        # then open http://localhost:8765/
```

Any static file server works (`python3 -m http.server`), but it must serve `.js` as `text/javascript` (modules are used) and the page must come from `http://localhost` or `https://`, not `file://` (browsers block module workers on `file://`). `?noworker` runs all background work on the main thread.

**Tests**

```
npm test                     # Node: 801 tests, ~20 s
python3 serve.py 8765        # in another terminal, then:
PLAYWRIGHT_MODULE=/path/to/playwright/index.js npm run e2e     # browser suites (needs Chrome; CHROME_PATH sets its location)
```
or open `http://localhost:8765/tests/index.html` for the unit tests in the browser. Results and what they do and do not prove are in `TEST_REPORT.md`.

First steps: **Load sample project** in the *G-code* panel (drilling, V-carve, a pocket with an island, a profile with tabs), choose a post, press **Preview**.

## Features

**Design**
- Shapes are cubic-Bezier paths. Tools: select, move, rotate, scale, mirror, node edit, line, polyline, rectangle, circle, ellipse, arc, Bezier, polygon, text. Align, distribute, grid and circular arrays, group, boolean union / subtract / intersect, offset, undo / redo (500 steps).
- Snapping to grid, nodes, midpoints, centres; angle constraint; rotatable view.
- **Typed dimensions while drawing**: type a number while a draw tool is active. Lines take length and angle, rectangles width and height, circles radius or diameter, polygons radius and angle. Enter accepts.
- **Dimensions on the canvas** (toggle with `K`) for the selection and for the gesture in progress.
- Fonts: 55 bundled TrueType fonts in six groups (sans, condensed and signage, serif, monospace, display, script and pixel; all SIL OFL except DejaVu, licences in `fonts/files/`), text to outlines with legacy kerning. Fonts load on demand.

**Import / export**
- SVG, DXF, **PDF vector paths** (own parser: xref tables and streams, object streams, Flate / LZW / ASCII85 / ASCIIHex / RunLength, predictors, form XObjects, optional-content layers, page selector). Bitmap trace (PNG, JPEG, GIF, WebP, BMP). STL as a height map or outlines.
- Export SVG and DXF; project files (`.json`, versioned, validated on load); autosave to `localStorage`.
- All parsing runs in a worker. Large files show progress and can be cancelled.

**Toolpaths** (all computed in a worker pool, cancellable, validated by an independent checker)
- Profile (inside / outside / on line, climb / conventional, multi-pass, **editable tabs** with width and thickness and on-canvas markers, lead-in / out, ramp), Pocket (offset or raster, islands, finishing pass), Drill (peck), Engrave, V-carve (medial axis), **3D carve** of an imported 2.5D model (relief): a V-bit, ball nose or end mill follows the model's surface in parallel raster passes (exact drop-cutter with the cutter's real shape, so steep sides are not gouged), optionally in depth passes, with the area around the model left or cut down. Use **3D roughing** (the biggest end mill, coarse stepover, leaves stock) and then **3D finishing** (a V-bit or ball nose that knows what the roughing left, so it only steps down where a lot is left before one pass over the whole surface). No toolpath is calculated until you ask: press **Calculate toolpath** on an operation, or **Calculate all** (Toolpaths ribbon / Operations window); generating G-code calculates anything still waiting. Editing an operation puts it back to waiting.
- **V-carve options**: *Level depth* (flat bottom; 0 = a pointed V to the maximum depth). *Clear the level area with* the V-bit itself, **a separate clearing bit** (adds a linked "Clearing for …" pocket that runs first with an end mill; the V-bit then only cuts the sloped walls and the corners the end mill cannot reach), or not at all. *Start depth* lowers the whole carve (used for inlay plugs).
- **Inlay** (Toolpaths ribbon, like VCarve / Aspire): from the selected artwork, an *Inlay pocket* (V-carve to the pocket depth) and an *Inlay plug* (the artwork mirrored inside a frame, V-carved from the outside with a start depth of pocket depth minus the glue gap). Turned over, the plug's walls match the pocket's; it stops the glue gap above the floor and the boards stay the plug height apart, to be cut or sanded flush. Optional clearing bit for both.
- **Ready-made** projects (Home ribbon): finger-jointed box (open or closed), toy car, slot-together airplane, phone / tablet stand, serving tray, coaster set, tic-tac-toe, stacking rings toy, jigsaw puzzle. Sizes are editable; joints and slots use the job's material thickness and get dog-bone corners so they fit with a round bit. The parts are laid out below whatever is already there, grouped per part, with their operations (recesses, holes, then the cut-out with tabs).
- **Layers and picking**: shapes are stacked in drawing order (the last on top). *Modify → Order and layers* (and the right-click menu) brings a selection to the front / back or one step forward / backward, hides it (hidden shapes are still cut) or locks it (locked shapes cannot be picked on the drawing). The *Shapes* window is a layer list, top first, with show / lock / up / down per shape. **Alt+click** picks the shape under the one on top (again for the next one down); the right-click menu also lists every shape under the cursor.
- **Right-click menu** on the drawing: edit text / nodes, duplicate, delete, group, break apart, order, hide, lock, add a toolpath, nest, zoom; on empty space: select all, fit, show all hidden, unlock all. A right-*drag* still pans. While drawing, right-click offers *Finish* (polyline, Bezier), *Undo last point*, *Cancel drawing* and *Back to Select*; the options bar has a *✕ Cancel* button for every drawing tool.
- **Nesting** (*Modify → Nest*): packs the selected parts (or all visible ones) from the bottom-left of the material, biggest first, using their real outlines on a fine grid, so small parts can go into holes of big ones. Spacing (default: the biggest end mill the project uses plus 1 mm), edge margin, rotation (none, 180°, 90° or 45° steps) and *copies of each* (copies are added to the operations that cut the originals). Groups move as one part; other shapes are kept clear of. One undo step.
- **Rest machining** (2D): select a pocket in Operations and press *Rest machining* (or *Toolpaths → Rest*). A pocket with a smaller end mill is added that only cuts what the first tool could not reach: inside corners and narrow parts. The area is worked out from the first pocket's tool radius and stock to leave; the field *Rest machining after* links any pocket to an earlier one. Posting keeps it after the first pocket.
- **Stock check** (*Toolpaths → Check stock*, or *Check stock* in the G-code window): simulates the ticked operations on a height map of the material and compares it with the design. Red: material the design needs cut that is still there (pocket corners, a profile that is not through; tabs are allowed for). Violet: cut deeper or wider than the design allows, credited to the operation that did it. Blue: cut. A list of spots with how much is left / too deep; click one to zoom to it. Edges within about one grid cell of an outline are not judged; V-carve, engrave and drill are only checked for cutting too deep, 3D carving not at all.
- **Your own fonts**: *Add font…* in the Text panel reads TrueType (.ttf), OpenType with CFF outlines (.otf) and WOFF (.woff) files (several at once). They are listed under *My fonts*, kept in this browser (IndexedDB) for next time, and can be removed again. Placed text stores its outlines in the project, so it opens and cuts anywhere; only editing the text needs the font. Not read: WOFF2, font collections (.ttc), variable CFF2 fonts, bitmap / colour fonts.
- **Feeds per operation**: every operation has its own *Cutting feed*, *Plunge feed* and *Spindle speed* (0 = the tool's, shown in the label). They go into the time estimate and the G-code (a new `M3 S…` when the speed changes between operations of one tool). Changing only these keeps the calculated toolpath.
- **Show G-code**: the text of the G-code, with line numbers, *Find*, *Copy all* and *Download*: for the ticked operations (G-code window, or *Show G-code* on the Toolpaths ribbon) or for one operation (*Show G-code* in its editor).
- **Least travel order** (G-code window): reorders the operations for the fewest tool changes and the shortest moves between them, keeping roughing / clearing before what needs them and cut-out profiles last. Within each operation the cutting order is already the shortest found (exact for up to 10 features, improved nearest-neighbour beyond).
- **Shortest-travel ordering** with low hops: exact for up to 10 items, nearest-neighbour + 2-opt + Or-opt beyond that, so the tool lifts less and lower. Measured 8 % to 65 % less rapid travel depending on the job (`TEST_REPORT.md`).
- V-carve depth: $$ z = \frac{d - w/2}{\tan(\alpha/2)} $$ where $d$ is the distance to the edge, $w$ the tip width and $\alpha$ the included angle, limited by the maximum depth and the bit's reach.

**Output**
- Posts: GRBL 1.1, Mach3, LinuxCNC, generic. G20 / G21, arcs, editable templates, safety re-validation before writing.
- Preview: 2D path and a 3D height-field material-removal simulation, read back from the generated text. The simulation runs at up to about 3 million cells (0.07 mm on the sample), shows a lit wood surface and the actual tool (end mill, ball, V-bit or drill) at its position, and uses a coarser mesh while playing or dragging, then the full mesh a moment later.

## Final audit (Stage 6): what was checked and changed

See `TEST_REPORT.md` for evidence. Defects found and fixed:

| Area | Finding | Fix |
|---|---|---|
| Performance | A 12,000-node outline took 25 s to pocket (and then failed with "noding did not converge") and 1 s to profile: offset joins at every vertex crossed dozens of neighbours | `thinRing` (Douglas-Peucker, tolerance = half the arc tolerance) before every offset: pocket 0.7 s, profile 0.3 s |
| Input | A modal dialog (import, preview) did not stop editor shortcuts: Delete, tool letters, `+`/`-` and Escape acted on the drawing behind it, and Escape's default close was cancelled | the global key handler ignores keys while any modal dialog is open |
| Listener / leak | Four side panels (job, shapes, tools, operations), the autosave and the toolpath-service subscription were never unsubscribed by `destroy()`; the 3D view kept a `MutationObserver` and a pending rebuild timer alive | every subscriber now unsubscribes; leak test counts store subscribers (12 → 0) and window / document listeners |
| Crash recovery | An uncaught error or rejected promise did nothing | `error` and `unhandledrejection` handlers flush the autosave immediately and tell the user |
| Accessibility | In the dark theme the pressed tool button was white on light blue (2.77 : 1) | new `--on-accent` colour per theme; automated 4.5 : 1 check in both themes |
| Hi-DPI | none found | tested at 1, 1.25, 1.5, 2, 3 and a change at run time |
| Units | none found | mm to in to mm round trip and G20 / G21 equivalence now tested |

## Known limitations (honest list)

- **Browsers**: only Chrome (Chromium) was available for testing. Firefox has never been run. Safari is untested.
- **Large geometry**: a 12,000-node outline is fast, but pathological input is not. A shape whose curvature radius is far below the tool radius (for example 60 tight waves of 0.3 mm radius with a 6 mm tool) still takes seconds (profile 4.6 s, pocket 3 s in Node) and may legitimately produce no pocket. Inward offsets of rings with very many self-intersections can still hit the "did not converge" guard, which reports an error instead of hanging.
- **Cancel on the main thread**: with `?noworker`, or where module workers are blocked, a long toolpath cannot be interrupted and the page is unresponsive meanwhile.
- **No timeout on worker tasks**: a toolpath that never finishes runs until you press Cancel. A crashed worker is detected and replaced.
- **Thinning tolerance**: outlines are thinned by up to half the arc tolerance (2.5 µm in either unit system) before offsetting. This is below machine accuracy but it is a change from exact vertices.
- **Not verified on real machines**: G-code is checked by an independent parser written for the tests, never run on a physical CNC or in third-party simulators. Treat first cuts with care: air-cut first, feeds and speeds are your responsibility.
- **Accessibility** was audited by script (names, labels, keyboard flow in dialogs, contrast, tab order) and not with a screen reader. The drawing canvas itself is pointer-driven: drawing needs a mouse or touch, although typed dimensions, tool shortcuts, nudging and node operations work from the keyboard. No axe or Lighthouse run (not installable offline).
- **WebGL context loss** in the 3D view falls back to a fresh canvas / software renderer; this path has no automated test and was not tried on varied GPUs.
- **Memory**: the whole project, with history (500 steps), is held in memory; autosave stores one JSON copy in `localStorage` (about 5 MB limit in most browsers). When the quota is exceeded autosave reports an error and the in-memory project stays authoritative, so use *Save*.
- **Arcs** in G-code are XY only. The simulation is a height field (no undercuts, about 1000 cells on the long side).
- **Import**: SVG `<use>`, `<text>`, `<image>`, clip paths, masks and gradients are not imported. PDF text, images and shadings are not vectors and are reported, not converted (use outlines in the source). Encrypted PDFs need an empty user password. DXF HATCH, TEXT and dimensions are skipped. Trace output is polylines.
- **Text**: no GPOS kerning, ligatures or complex scripts.
- **Operations** need closed outlines (except Engrave); edits that would break that are refused.
- Three.js could not be installed (no network), so the 3D view and simulation use this project's own WebGL / software renderer.

## Layout

```
index.html  serve.py  package.json
geometry/   integer-grid boolean + offset engine, Delaunay, tolerances
design/     view, snap, hit-testing, path editing, text, dimensions, dynamic input, meshes, camera
state/      immutable store with undo / redo, reducers, schema validation, job model
io/         import (svg, dxf, pdf, bitmap), export, project file, autosave, worker client + worker, STL
toolpaths/  profile, pocket, drill, engrave, vcarve, ordering, tabs, validator, worker task
post/       G-code generator, posts, arc fitting
sim/        height-field removal and meshing
ui/         app, editor, panels, dialogs, 2D canvas, 3D view, previews, styles
tests/      unit suites (run in Node and in the browser), independent G-code parser, Playwright e2e scripts
```

## Earlier stage notes

Stage-by-stage notes written during development are in `docs/STAGE-NOTES.md` (geometry notes, STL, toolpath engine, G-code, PDF import, travel optimisation).

## License

MIT, see `LICENSE`. The bundled fonts in `fonts/files` keep their own licenses (SIL Open Font License, DejaVu), in `fonts/files/licenses`.
