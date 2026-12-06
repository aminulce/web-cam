# post/

G-code post-processors (Stage 5).

- `posts.js`: the four posts (GRBL 1.1, Mach3, LinuxCNC, generic) as data: header / tool change / operation start / footer templates with `{{placeholders}}`, default options.
- `generate.js`: `generateGcode({ state, jobs, post, options, templates })` turns computed toolpaths into text. It re-validates every toolpath and refuses unsafe, empty or feed-less jobs (`PostError`).
- `arcs.js`: fits G2/G3 arcs to runs of short same-Z cuts (XY arcs only; ramps stay linear).

The independent reader that checks the output lives in `tests/gcode-parser.js` and imports nothing from this folder.
