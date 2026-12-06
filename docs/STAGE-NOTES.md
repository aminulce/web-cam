# Web CAM — Stage 3b: file I/O + STL 3D models (on the Stage 2 design editor and the Stage 1 geometry core)

Static files only (`index.html` + ES modules, no build step). Chrome / Firefox.

## Run
- App: serve this folder over HTTP (ES modules do not load from `file://`), e.g. `python3 serve.py 8000` (same as `http.server` but sends no-cache headers; with a plain server, hard-reload with Ctrl+Shift+R after updating files, or the browser may mix old and new modules), then open `http://localhost:8000/`.
- Tests in Node (v18+): `node tests/run-node.js`  — or in a browser: open `tests/index.html` through the same server.
- Browser end-to-end checks (need Playwright and Chrome, with the app being served; env `BASE_URL`, `CHROME_PATH`, `PLAYWRIGHT_MODULE`):
  - `node tests/e2e.mjs` — unit tests inside Chrome plus the job / tools / operations / save-load flow.
  - `node tests/e2e-editor.mjs` — the design editor with real mouse and keyboard input (pan, zoom, rotate view, move, draw, nodes, panels, text, theme, responsive layout, listener cleanup).
  - `node tests/e2e-io.mjs` — Import / Trace / Export dialogs, the web worker, big-file responsiveness, malformed files, drag and drop, downloads and a download → re-import round trip.
  - `node tests/e2e-stl.mjs` — the 3D model dialog: relief / slice / silhouette, malformed STL files, a 1.6-million-triangle model (responsiveness, Stop, rebuild), models panel, undo/redo, save/load and autosave, drag and drop, `?noworker`.
  - Example: `python3 -m http.server 8765 --directory . &` then `PLAYWRIGHT_MODULE=/path/to/playwright/index.js node tests/e2e-io.mjs`.
- `?noworker` on the app URL forces the main-thread fallback (useful for comparing).

## File I/O (Stage 3)
Header buttons **Import…**, **Trace…**, **Export…**; you can also drop an `.svg`, `.dxf` or image file on the page. Importing is one undo step and selects the new shapes.

**Import SVG** (no DOM; own XML reader): `path` (M L H V C S Q T A Z, relative and absolute, arcs with packed flags), `line`, `polyline`, `polygon`, `rect` (with rx/ry), `circle`, `ellipse`, nested `g` with `transform` (matrix, translate, scale, rotate, skewX, skewY), `fill-rule`, `display:none`. Units come from `width`/`height` + `viewBox`; with no units it assumes 96 px per inch and says so. Files written by this program carry `data-cam-origin`, so they re-import in the same place.

**Import DXF** (ASCII, any AutoCAD version): `LINE`, `CIRCLE`, `ARC`, `ELLIPSE`, `LWPOLYLINE` and 2D `POLYLINE` (bulge arcs), `SPLINE` (clamped cubic and quadratic splines become exact Beziers; fit-point splines use a Catmull-Rom curve through the points), `INSERT` of blocks (scale, rotation, rows/columns, nesting up to 8 deep, cycle-safe), mirrored extrusion. Units come from `$INSUNITS`; with none it assumes the job units. Unsupported entities (TEXT, MTEXT, HATCH, DIMENSION, POINT, …) are counted in a warning. Binary DXF is rejected with instructions.

**Options:** source units (auto / mm / cm / m / in / ft / px / pt), scale %, placement (keep / lower-left at origin / centre on material), join touching paths (with tolerance), grouping (per object, per layer, or one shape). More than 5,000 objects are merged per layer/group so the editor stays responsive; more than 10,000 subpaths in one shape are split into parts.

**Trace bitmap:** PNG, JPEG, GIF, WebP, BMP. Threshold slider (darker than the threshold is traced) with Auto (Otsu), invert, speckle size, smoothing and output width, with a live preview over the image. The boundary of the pixels is followed exactly and then simplified (Douglas-Peucker), giving closed polylines with holes (even-odd). Images are reduced to at most 2048 px on the long side; a picture with more than 3 million boundary edges is refused with advice.

**Export:** SVG (page = bounding box in job units, y-up → y-down handled, exact cubic Beziers, `data-name`, `fill-rule`), DXF (AC1015: one layer per shape; straight runs as LINE / LWPOLYLINE, curved runs as one clamped cubic SPLINE, 4-node Bezier circles as CIRCLE; `$INSUNITS` set) and project JSON (the same file as Save). Optionally only the selected shapes. **Groups are flattened on export**, text is exported as outlines.

**Threads:** parsing, tracing and writing run in a module web worker (`io/worker/io-worker.js`, client in `io/worker-client.js`). Geometry crosses the thread boundary as transferable typed arrays (`io/pack.js`), because posting hundreds of thousands of node objects cost more main-thread time than parsing. *Stop* cancels by terminating the worker; a fresh one is started for the next task. If workers are unavailable (blocked, unsupported) the same code runs on the main thread (`client.mode === 'main'`).

**Errors:** every parser is wrapped; users see a readable message (with a line number for malformed XML/DXF), never a stack trace. Unexpected exceptions become one generic message and are logged to the console. Limits: 150 MB per drawing file, 60 MB per image, coordinates within ±8388 mm / ±330 in (a clear message suggests a unit fix when exceeded).

## 3D models: STL (Stage 3b)
Header button **3D model…** (or drop / choose an `.stl` file in Import…). The model is read in the worker and stays there; every option change asks the worker for a new result, and nothing touches the project until **Import**, which is one undo step.

**Reading:** binary and ASCII STL (binary is recognised by `84 + 50 × triangles = file size`, even when the header starts with "solid"; CRLF, upper case, exponents, indentation are fine). Damaged files give a clear message: empty, too short, truncated (says how many triangles are missing), NaN/infinite coordinates (names the triangle), bad ASCII numbers (with the line). Zero-area triangles are dropped with a count, and a mesh that is not closed (edges used once) is reported as a warning. Limits: 400 MB, 6 million triangles.

**Options:** model units (STL has none: mm / cm / m / in / ft), scale %, orientation (Z up, Y up, X up, upside down: brings the chosen axis to the cutter), depth scale %, placement (lower-left at origin / centre on the material / keep). The dialog shows the size in job units, a cell-size suggestion (about 800 cells on the long side) and a shaded preview.

**Results** (choose in the dialog):
- **Height map ("relief")**: the model seen from above, as a z-buffer. The model's highest point is **Z = 0** and everything below is negative, like the job's Z-zero on top of the material. It is stored in the project (`reliefs`, schema v4) as 16-bit heights (error ≤ depth ÷ 65,534; code 0 = no model there), base64 coded; limit 16.7 M cells and 8192 per side. It is drawn under the shapes on the canvas.
- **Outline at a depth**: slices the mesh at a depth below the top and imports closed outlines as one shape (even-odd, so holes work). Open chains (mesh holes) are left out with a warning.
- **Outline seen from above**: silhouette of everything the model covers, as one shape.

**Models panel** (appears when a model exists): rename, X / Y position (undoable, coalesced), **Outline at depth** and **Silhouette** (make vector shapes from a stored model, one undo step), Delete. Changing the job units converts the models.

**Toolpath foundation** (`design/relief.js`, tested but not yet used by a UI): `toolSurface(relief, tool, {floor})` is the drop-cutter surface: the lowest Z the tool tip can reach at each cell without gouging, for flat, ball and V-bit tools (tip diameter supported). `sampleRelief` interpolates heights and `reliefContours` gives contour loops at any Z.

**Autosave:** if the browser's storage is too small for the models, the drawing is still autosaved without them, with the message "3D models are too large for browser storage… Use Save". **Save** always keeps them.

**Known STL limits:** a top-down height map cannot represent undercuts or overhangs (only the highest surface per cell is kept); resolution is the cell size, so thin vertical walls become steep slopes; `toolSurface` costs about (cells × tool footprint cells), so fine cells with a big tool are slow; "Outline at depth" / "Silhouette" in the panel run on the main thread (about a second for a 16 M-cell map); the mesh is held in worker memory while the dialog is open (about 36 bytes per triangle plus a transformed copy during a build).

## The design editor
- **View:** Hi-DPI canvas (follows `devicePixelRatio`). Pan with middle or right drag, Space + drag, or the Pan tool (H). Wheel zooms at the cursor; Alt + wheel, `[` `]` or the toolbar rotate the view; `0` resets, `F` fits, Shift+F zooms to the selection; two-finger pinch zooms, pans and rotates on touch screens. Left drag on empty space is a box select (left-to-right = must be inside, right-to-left = touching).
- **Snapping:** grid (spacing is editable), nodes, segment midpoints, object centres; Shift constrains to 45° while drawing; snap marker shows what was hit.
- **Tools:** Select (click, Shift-toggle, box, drag to move, 8 scale handles + rotate handle, arrow nudge), Move, Rotate, Scale, Mirror (Alt keeps a copy), Node edit, Line, Polyline, Rectangle, Circle, Ellipse, 3-point Arc, Bezier pen, Polygon / Star, Text.
- **Node edit:** move nodes and handles, add nodes (double-click a segment), toggle smooth/corner (double-click a node), delete, line/curve per segment, smooth / corner / symmetric, close, break, join ends, reverse. Alt while dragging a handle breaks symmetry.
- **Arrange:** group / ungroup (groups behave as one object for select, move, align, distribute and arrays), align (to selection or material), distribute (equal gaps or centres), duplicate, grid arrays and circular arrays (optional canvas preview), numeric X / Y / width / height / move / rotate / scale / flip with an optional copy.
- **Text:** bundled DejaVu Sans, Sans Bold, Serif and Sans Mono. Text becomes closed outlines, stays editable (double-click it) and converts to plain curves if you node-edit it.
- **Theme and layout:** light / dark / follow system (button in the header, remembered). Below 900 px the side panels collapse behind a **Panels** button and the tool palette becomes a bottom strip.
- **Shortcuts:** press `?` in the app for the full list (generated from the same table the tests check).
- **Undo / redo:** every edit is a single store action, so one gesture = one undo step (nudges and panel edits coalesce sensibly); view changes, selection and tool changes are never in the history.
- **Cleanup:** every window / document / observer registration uses one AbortController; `window.camApp.destroy()` removes them all (verified by the e2e check).

## Fonts: opentype.js was not used
The brief asked for opentype.js. It could not be installed here (no package access), and the app has no build step to bundle it anyway, so `fonts/ttf.js` is a small TrueType reader written for this project instead: glyf outlines (simple and composite), cmap formats 4 and 12, hmtx advances, `kern` format 0. It does **not** read CFF/OpenType-PostScript (`.otf`) fonts or GPOS kerning. To switch to opentype.js later, only `fonts/index.js` (`loadFont`) and `design/text.js` (`layoutText`) need to change. The font files and their licence are in `fonts/files/`.

## Known limits
- Only Chrome was available for the browser checks; Firefox was not run.
- Text uses legacy `kern` tables only (no GPOS kerning, no ligatures, no right-to-left or complex scripts).
- Curves are stored as cubic Beziers and flattened at 5 µm (0.0002 in) for display, offsets and toolpaths.
- SVG `<use>`, `<text>`, `<image>`, clip paths, masks, gradients and CSS classes are not imported (text/use/image are reported as warnings). Convert text to paths first.
- DXF: unclamped, periodic, rational or degree ≥ 4 splines are approximated by line segments (warned). Tilted extrusions are flattened onto the drawing plane. HATCH, TEXT and dimensions are skipped.
- Trace output is simplified polylines (not fitted curves); a 0.75 px default smoothing keeps nodes down.
- Inserting a very large import into the project runs on the main thread (about 0.2 s per 60,000 nodes); parsing does not.
- Export flattens groups. The DXF writer was checked against this program's own reader and for structural validity; no third-party CAD program was available here to open it.
- Only Chrome was available for the STL checks too. 22 tests (fonts, text outlines) need Node's file system and run only in Node; the browser test page runs the rest.
- Operations need closed outlines; edits that would leave an operation pointing at an open path are refused with a message.

## Layout
| Folder | Contents |
|---|---|
| `geometry/` | integer-grid boolean engine (`engine.js`), offsetting (`offset.js`), path join/close utilities (`path.js`), explicit tolerances (`tolerance.js`), public API (`index.js`) |
| `design/` | pure editor maths: matrices, view transform, curve flattening, shape builders, node-edit operations, hit-testing, snapping, align / distribute / arrays, text layout; `mesh.js` (3D transforms, slicing) and `relief.js` (height map, tool surface, contours) |
| `fonts/` | TrueType reader, font registry, bundled DejaVu fonts |
| `state/` | job model + validation (`job.js`), project schema v4 (shapes are node paths, `reliefs` hold 3D models; v1–v3 files are migrated) (`schema.js`, `shape.js`, `relief-record.js`, `migrate.js`), pure reducers (`reducers.js`), store with undo/redo (`store.js`) |
| `io/` | project JSON (`project-file.js`), autosave, browser file helpers; `import/` (SVG `svg.js`, DXF `dxf.js`, shared normalisation `common.js`, entry `index.js`), `trace.js`, `export/` (`svg.js`, `dxf.js`, `index.js`), `tasks.js` + `worker/io-worker.js` + `worker-client.js` (threading), `pack.js` (transfer format), `bitmap.js` (image decode); `import/stl.js` (STL reader) and `stl-task.js` (worker side of the 3D model dialog) |
| `toolpaths/` | tool model, operation parameters, profile and pocket generators (see `toolpaths/README.md`) |
| `ui/` | import / trace / export dialogs (`io-dialogs.js`), 3D model dialog (`stl-dialog.js`), models panel (`models-panel.js`), relief drawing (`relief-layer.js`), editor canvas (`editor-canvas.js`), editor assembly and shortcuts (`editor-ui.js`), editor panels (`editor-panels.js`), DOM-free tool state machines (`ui/editor/`), theme, job form, shapes, tool library and operations panels, app wiring |
| `tests/` | harness + test modules (shared by Node and browser runners) |
| `post/` | intentionally empty (README only): the G-code stage |

## Geometry notes
- Coordinates are snapped to an integer grid (1 micron: `mm*1000`, `in*25400`), so all predicates are exact. Intersection points are rounded to that grid; expect up to ~0.7 micron boundary movement per operation.
- Outputs: outer rings counter-clockwise, holes clockwise, no self-intersections, no collinear vertices.
- Fill rule defaults to `evenodd` (nested closed vectors become holes, like VCarve); pass `fillRule: 'nonzero'` for SVG-style.
- Offsets: `offset(rings, +d | -d, {join:'round'|'miter'|'square', miterLimit, arcTolerance})`. Round joins are inscribed (never overshoot by more than `arcTolerance`).
- Supported range: |coordinate| <= 8388 mm (330 in); |offset| <= 4194 mm.
- Known cost: insetting a densely sampled curve by nearly its full radius is O(n^2) (400-segment circle, 99.8% of its radius: ~7 s). Normal tool-radius insets take milliseconds.


## Stage 3c: 3D view

Click **3D view** in the header to look at the job in 3D; click it again to go back to the 2D editor. Nothing is copied: it draws the same project.

**Navigation**
- Left-drag: orbit. Right-drag, middle-drag or Shift + left-drag: pan. Wheel: zoom toward the cursor. Double-click or **Fit**: show everything.
- Two fingers: pinch to zoom and drag to pan.
- Buttons: Top, Front, Back, Right, Left, Iso. Keys (canvas focused): arrows orbit, Shift + arrows pan, + / - zoom, F fit, 1 top, 2 front, 3 right, 4 iso.

**What is drawn**: the material block (wireframe, with a top face when there is nothing else to see), the imported models as a lit, height-coloured surface sitting on the material, the 2D shapes, and the toolpaths (cuts and rapids). Checkboxes switch Model / Stock / Shapes / Toolpaths. **Depth x** exaggerates Z (1-20) about the material surface, for shallow reliefs.

**Outline tracing in 3D** (shown when a model exists): a live line on the model at the chosen depth (slider or number, in job units below the model top), **Make outline shape** (one undo step) and **Make silhouette**. A selector appears when there are several models. The dialog modes (slice / silhouette) and the Models panel buttons are unchanged.

**Renderer**: WebGL when available, otherwise a software 2D renderer (coarser mesh, about 70 cells a side). `?nowebgl` in the address forces the software one. A lost WebGL context falls back automatically. The corner label shows which is in use. Models above 700 cells a side are reduced for display only (max of each block, so peaks stay); toolpath calculation uses the full data.

**Limits**: the surface is a top-down height map (undercuts are not shown); the software renderer is slow for large models; Firefox has not been tested; with toolpaths present the stock top face is left out so cuts below the surface stay visible.

Run: `python3 serve.py 8765`, open http://localhost:8765/. Tests: `node tests/run-node.js` (570), the browser test page, and `PLAYWRIGHT_MODULE=... node tests/e2e-view3d.mjs`.


## Stage 4: toolpath engine

All toolpaths are calculated in web workers (a pool of two), with a progress bar and a **Cancel** button on each operation. Cancelling stops the worker at once; editing the operation, or **Recalculate**, starts again. `?noworker` runs the same code on the main thread.

**Tools** (Tool library): flat end mill, ball nose, V-bit (angle and optional flat tip width) and drill, each with diameter, feeds, spindle speed, stepdown and stepover. "Saved tools" keeps your own library in this browser's localStorage (`cam.toolLibrary.v1`), starting from 11 built-in tools; add to project, save, remove, export and import as a JSON file.

**Operations** (select shapes, then click the button):

| Operation | What it does |
|---|---|
| Profile | Inside / outside / on the line, climb or conventional, multi-pass, tabs (count, width, height), arc or line lead-in and lead-out, ramp or plunge entry |
| Pocket | Offset (concentric) or raster (parallel lines at any angle) clearing, islands left standing, ramp or plunge entry, finishing pass |
| Drill | One hole at the centre of each shape; equal pecks, full retract or short chip-break lift |
| Engrave | Follows outlines and open lines at constant depth (V-bit, ball nose or end mill) |
| V-carve | The V-bit follows the medial axis; depth = (distance to the edge − tip/2) / tan(angle/2), limited by the maximum depth, the bit's own reach and an optional flat depth. The flat floor beyond that is cleared with rings (switchable) |

**Safety checks** run on every result, independently of the generators: nothing goes below the material bottom plus 1 mm (error, the toolpath is refused); anything below the bottom is a warning (spoilboard); a rapid never passes through uncut material (it may only go up, or straight down into a hole already cut); plunges are vertical; coordinates are finite; the path ends at safe height. Errors are listed in red under the operation; warnings below them.

**STL → V-carve.** An imported model can now be selected: click it in the 2D view (dashed frame; drag to move with grid snap, arrow keys nudge, Delete removes, all undoable), click it in the 3D view, or use *Select this model* in the 3D models panel. In that panel, **V-carve silhouette** and **V-carve outline at depth** trace the model, add a V-bit if the project has none, and add a V-carve operation, all as one undo step.

Tests: `tests/toolpaths4.test.js` (validator, tool library, profile incl. tabs/leads/islands, pocket offset and raster with islands, drilling, engraving, V-carve incl. islands, 0.2 mm squares, 0.05 mm slivers, 0.3 mm strips and bits with a flat tip, Delaunay), `tests/toolpath-service.test.js`, and `tests/e2e-toolpaths.mjs` in Chrome.

Limits: no G-code export yet; V-carve is a single pass, and clearing a flat floor with the V-bit tip is slow and can leave ridges (use a pocket with an end mill first for a smooth floor); the 3D click picks by the model's bounding box; Firefox has not been tried.

## Stage 5: G-code, preview and simulation

**Run it:** `python3 serve.py 8765`, open http://localhost:8765/. Click **Load sample project** in the *G-code* panel (drilling, V-carve, pocket with an island, profile with tabs), pick a post, then **Preview** (2D path + 3D material removal, Play / slider) or **Download .nc**.

- **Posts** (`post/`): GRBL 1.1 (no M6: tool change pauses with M0; ends M2), Mach3 (T M6, ends M30), LinuxCNC (wrapped in `%`, ends M2), generic (T M6, ends M30). Units G20/G21 (project units or forced), absolute G90, arcs as incremental I,J (G91.1) with sweep ≤ 180°, optional line numbers, decimals, spindle wait, return to X0 Y0. Work zero = project origin.
- **Editable templates**: header, tool change, operation start and footer per post, with `{{project}}`, `{{unitsCode}}`, `{{toolNumber}}`, `{{minX}}` … (listed in the panel). Unknown placeholders are refused with the name; edits are stored per post in localStorage (`cam.post.v1`) with a Reset button.
- **Safety**: the generator re-runs the toolpath validator and refuses to write a program that cuts below the material, rapids through material, or has no feed / speed.
- **Preview** (`ui/gcode-preview.js`): the *generated text* is read back with the independent parser, so the preview shows what the controller will see. 2D: rapids dashed, cuts solid, tool circle. 3D: a height-field simulation (`sim/removal.js`: exact swept cuts for flat / ball / V / drill tools) turned into a crisp mesh by `sim/cutmesh.js` (vertical walls for end-mill cuts, true slopes for V-bits, smooth curves for ball nose, merged flat areas), drawn with the app's own renderer (WebGL, or the software fallback with `?nowebgl`). Scrubbing backwards replays from the full block.
- **3D models**: select an imported STL, then drag it on the plane (2D editor or the 3D view), drag a corner handle in 2D to scale about the opposite corner, or type Width / Scale % / Model height in the Models panel (Z scales the depth, top stays at the surface). All are undoable.

**Substitution:** Three.js could not be installed (no network in the build environment), so the 3D simulation uses the project's own WebGL / software renderer instead.

**Verification:** `tests/gcode-parser.js` was written independently of `post/` (RS-274 / GRBL / LinuxCNC rules: syntax, modal groups, units before motion, feed rates, spindle, arc radius, program end, bounds incl. arc extremes). `tests/post.test.js` runs every post × mm/in × arcs on/off over the sample project and checks parser errors = 0, bounds, units, feeds and spindle speeds, that the G-code path stays within tolerance of the toolpath (max 3D deviation both ways, cut-length ratio, rapid targets), failure injection on the parser, template and refusal cases, and the simulation (volumes, V-groove profile, hole, pocket depth, island). `tests/e2e-post.mjs` repeats this through the real UI in Chrome.

**Limits:** arcs are XY only; GRBL tool change is an M0 pause; the simulation is a height field (no undercuts) with about 1000 cells along the long side (0.15 mm on a 150 mm part); Firefox was not tested.

## Stage 6: PDF import, typed dimensions, dimension display, editable tabs

### PDF vector import
Import… now accepts `.pdf` (also by drag and drop). A page's vector paths (lines, curves, rectangles, closed shapes, nested form XObjects) become shapes in millimetres (1 PDF point = 1/72 inch, times the page's UserUnit). Choose the page in the import dialog; layers (optional content) that are switched off in the file are skipped and layer names are kept for "one shape per layer". Files made of many loose line segments (typical CAD export) are grouped per layer and joined into closed contours automatically; the Grouping option overrides that. White-filled shapes and page-sized background rectangles are skipped.
The parser is our own (no libraries): classic and stream cross-reference tables, object streams, damaged files recovered by scanning, Flate / LZW / ASCII85 / ASCIIHex / RunLength with PNG and TIFF predictors.
**Not imported:** text (export the PDF with text as outlines, or use the Text tool), pictures (use Trace…), shadings. **Refused with a clear message:** password-protected/encrypted PDFs, and streams in image-only filters (DCT, JPX, CCITT) when they carry page content.

### Typing exact values while drawing
After the first click, a small box next to the cursor shows the live measurements. Type a digit to start entering the first value, Tab moves to the next box, Enter commits, Esc cancels. Values can be expressions (`2*25.4`, `(10+5)/3`). A typed value stays fixed while the pointer moves; boxes you leave alone keep following the pointer.
- Line: length, angle (degrees counter-clockwise from +X) · Polyline: length and angle for each segment (Enter with typed values adds the point; Enter with none finishes)
- Rectangle / ellipse: width, height (Alt = from centre; Shift is ignored once you type) · Circle: radius or diameter · Polygon / star: radius and angle
- Arc, Bezier and Text have no typed entry yet. The start point is still placed by clicking (snaps apply).

### Dimensions on the CAD window
Toolbar option **Dimensions** (key K) shows dimensions of the selection: rectangle width/height, circle diameter, line length and angle, every side of a polygon (up to 16 sides), otherwise the overall width and height. While drawing, the live length/angle, width/height or radius are drawn on the canvas. Selection dimensions are display-only; change a shape's size with the Transform panel.

### Profile tabs
Profile operations with **Hold the part with tabs** draw an orange bar at every tab on the 2D window, with the label "Tab W wide × T thick" on the selected operation. Click a bar or the label to open the tab editor: width, thickness (the height of the bridge left standing) and tabs per contour; edits apply immediately, are undoable, and the toolpath and markers update. Tabs are spaced evenly on each outer contour; contours too short for the requested number get fewer (with a warning). Tabs cannot be dragged to custom positions yet.

### Tests added
`tests/pdf.test.js` (fixtures from reportlab, cairo, matplotlib, qpdf object/xref streams, QDF, damaged and encrypted files, hand-written layer/form files, all filters, 120 random corruptions, 20 000-path page), `tests/dimensions.test.js`, typed-input tests in `tests/editor-tools.test.js`, and the browser suites `tests/e2e-pdf.mjs` and `tests/e2e-draw.mjs`.

## Stage 6b: less travel, fewer and lower lifts

Every operation has two new settings (on by default for **new** operations; operations saved earlier keep their old behaviour until you switch them on):
- **Shortest-travel cutting order.** Features are visited in an order chosen to minimise rapid travel: exact for up to 10 features (dynamic programming), above that a nearest-neighbour start improved by 2-opt and Or-opt moves within a 150 ms budget, so the result is never longer than the old nearest-first order. Closed outlines can be entered at their nearest point, open lines at either end. Holes are still cut before the outline of the same shape; in "level by level" profiles the direction of visiting alternates each depth so the tool is already near the next start. Applies to drilling, profiles, pockets (order of shapes), engraving (all lines) and V-carving (order of shapes).
- **Travel between cuts: just above the material / retract to safe Z.** The low option climbs only to the operation's clearance height (default 2 mm above the surface) between features instead of the full safe Z. Use full retracts if clamps or fixtures stand above the material.

The operation's stats line now shows the number of lifts. Measured in the tests (same material removed in every case, checked by simulating both toolpaths): 12 scattered profile parts 28% less rapid travel (contour order) and 34% (level order); 8 pockets 58–65% less; 25 engraved lines 44% less; 70 scattered holes only 8% (nearest-first was already close) but with the low hops the total height lifted drops by 41%.
Not changed: the order inside one V-carve shape (it already follows the cut channels), and the order of operations in the program.
