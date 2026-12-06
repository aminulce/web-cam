# toolpaths/

Toolpath generation (Stage 2): profile and pocket operations. Pure functions of
`(state, operation) -> moves`; no DOM, no state mutation.

| File | Contents |
|---|---|
| `tool.js` | tool model (end mill / ball nose / V-bit), limits per unit system, validation |
| `params.js` | operation parameters, defaults, validation, unit conversion |
| `emit.js` | move builder, ring cutting, ramp entry, statistics |
| `profile.js` | outside / inside / on-line profile with depth passes |
| `pocket.js` | concentric-offset pocket with islands |
| `index.js` | `computeOperation(state, op)` -> `{ok, moves, warnings, passes, stats}` |

## Move format
`{type: 'rapid' | 'cut' | 'plunge', x, y, z}` meaning "go to". `plunge` is a Z-only feed move.
Z is absolute: surface 0 when Z zero is the material top, otherwise the material thickness. Every
toolpath starts and ends at safe Z, and XY rapids only happen at safe Z.

## Conventions
- Climb milling assumes a clockwise spindle: material stays on the left of travel. That is counter-clockwise
  for an outside profile, clockwise for inside profiles and pockets. `conventional` reverses it.
- Depth passes are equal: `ceil(depth / stepdown)` passes, the last exactly at the final depth.
- Outside profiles cut holes before the outer boundary. `Contour by contour` finishes each loop to full depth;
  `Level by level` cuts every loop at each depth before going deeper.
- Ramp entry walks the contour at the ramp angle, then makes a full flat lap. If the contour is too short for
  the angle (more than 40 laps), it plunges and warns.
- Pocket: the cutter centre stays one radius (plus allowance) inside the shape, and islands (holes) are
  never cut. Rings are `stepover x diameter` apart; the spacing is reduced locally where sharp corners would
  leave a scallop thicker than 2 % of the diameter (only possible above 50 % stepover). A tool exactly as wide as a
  slot (within 2 microns) still cuts it.

## Not included yet
Tabs, lead-in/lead-out arcs, V-carving, drilling, rest machining, G-code output (Stage 3, `post/`).
