/**
 * Editor tools registry.
 *
 * ctx (supplied by the UI, or by tests):
 *   store                         state store
 *   getSelection() / setSelection(ids)
 *   wpp()                         world units per screen pixel
 *   gridSize()                    grid spacing in world units, or null when the grid is off
 *   snap(p, {skip})               -> {x, y, kind}   (grid / node / midpoint / centre)
 *   say(text, bad)                status-bar message
 *   setTool(id)                   switch tool
 *   requestText({x,y}|{shapeId})  ask the UI for text input
 *   options                       {sides, star, starRatio}
 *
 * Tool contract: down(e) move(e) up(e) dblclick(e) key(e)->bool cancel() preview()->{ghost,rubber,guides,points,marquee,box,nodeEdit,snap}
 * Event: {x, y} world position, {sx, sy} screen position, shift/alt/ctrl flags.
 */
import { lineTool, rectTool, circleTool, ellipseTool, polygonTool, polylineTool, bezierTool, arcTool, textTool } from './tools-draw.js';
import { selectTool, moveTool, rotateTool, scaleTool, mirrorTool, nodeTool } from './tools-edit.js';

export const TOOL_DEFS = [
  { id: 'select', key: 'v', make: selectTool },
  { id: 'move', key: 'm', make: moveTool },
  { id: 'rotate', key: 'r', make: rotateTool },
  { id: 'scale', key: 's', make: scaleTool },
  { id: 'mirror', key: 'i', make: mirrorTool },
  { id: 'node', key: 'n', make: nodeTool },
  { id: 'line', key: 'l', make: lineTool },
  { id: 'polyline', key: 'p', make: polylineTool },
  { id: 'rect', key: 'b', make: rectTool },
  { id: 'circle', key: 'c', make: circleTool },
  { id: 'ellipse', key: 'e', make: ellipseTool },
  { id: 'arc', key: 'a', make: arcTool },
  { id: 'bezier', key: 'u', make: bezierTool },
  { id: 'polygon', key: 'g', make: polygonTool },
  { id: 'text', key: 't', make: textTool },
];

export function createTools(ctx) {
  const tools = {};
  for (const d of TOOL_DEFS) tools[d.id] = d.make(ctx);
  return tools;
}
