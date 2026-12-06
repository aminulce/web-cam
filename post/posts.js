/**
 * Post-processor definitions: plain data, so the templates can be edited in the UI and saved.
 *
 * Template placeholders ({{name}}):
 *   project, post, date, units ("mm"/"in"), unitsCode (G21/G20), safeZ, returnHome (a G0 X0 Y0 line, or nothing),
 *   opNumber, opName, opType, toolNumber, toolName, toolType, toolDiameter, rpm, feedXY, feedZ,
 *   minX, maxX, minY, maxY, minZ, maxZ (the whole program), operations (count)
 * A line that renders empty is left out. An unknown placeholder is an error (it is never silently dropped).
 */
export const PLACEHOLDERS = Object.freeze(['project', 'post', 'date', 'units', 'unitsCode', 'safeZ', 'returnHome', 'opNumber', 'opName', 'opType', 'toolNumber', 'toolName', 'toolType', 'toolDiameter', 'rpm', 'feedXY', 'feedZ', 'minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ', 'operations']);

const common = {
  ext: '.nc',
  arcs: true, // G2/G3 (incremental I, J)
  lineNumbers: false,
  decimals: { mm: 3, in: 4 },
  arcTolerance: { mm: 0.01, in: 0.0004 },
  spindleWait: 2, // seconds to wait after M3
  returnHome: false,
};

export const POSTS = Object.freeze({
  grbl: {
    ...common, id: 'grbl', name: 'GRBL (1.1)',
    note: 'No tool changer: tool changes stop with M0 so you can swap the tool and reset Z. Ends with M2.',
    toolChangeCode: 'pause',
    templates: {
      header: '(Project: {{project}})\n(Post: {{post}}, {{date}})\n(Units: {{units}}; X {{minX}} to {{maxX}}, Y {{minY}} to {{maxY}}, Z {{minZ}} to {{maxZ}})\nG90 G94 G17 {{unitsCode}} G91.1\nG54',
      toolChange: 'M5\n(Tool change: T{{toolNumber}} {{toolName}}, diameter {{toolDiameter}} {{units}})\n(Fit the tool, re-zero Z, then resume)\nM0',
      opStart: '(Operation {{opNumber}}: {{opName}} [{{opType}}])',
      footer: 'M5\nG0 Z{{safeZ}}\n{{returnHome}}\n(End of program)\nM2',
    },
  },
  mach3: {
    ...common, id: 'mach3', name: 'Mach3',
    note: 'Uses M6 T for tool changes (Mach3 runs its tool-change macro) and ends with M30.',
    toolChangeCode: 'm6',
    templates: {
      header: '(Project: {{project}})\n(Post: {{post}}, {{date}})\n(Units: {{units}}; X {{minX}} to {{maxX}}, Y {{minY}} to {{maxY}}, Z {{minZ}} to {{maxZ}})\nG17 G40 G49 G80 G90 G94 {{unitsCode}}\nG54',
      toolChange: 'M5\n(Tool: {{toolName}}, diameter {{toolDiameter}} {{units}})\nT{{toolNumber}} M6',
      opStart: '(Operation {{opNumber}}: {{opName}} [{{opType}}])',
      footer: 'M5\nG0 Z{{safeZ}}\n{{returnHome}}\n(End of program)\nM30',
    },
  },
  linuxcnc: {
    ...common, id: 'linuxcnc', name: 'LinuxCNC',
    note: 'Starts and ends with % (program delimiters), uses M6 T and ends with M2.',
    toolChangeCode: 'm6',
    templates: {
      header: '%\n(Project: {{project}})\n(Post: {{post}}, {{date}})\n(Units: {{units}}; X {{minX}} to {{maxX}}, Y {{minY}} to {{maxY}}, Z {{minZ}} to {{maxZ}})\nG17 G40 G49 G80 G90 G91.1 G94 {{unitsCode}}\nG54',
      toolChange: 'M5\n(Tool: {{toolName}}, diameter {{toolDiameter}} {{units}})\nT{{toolNumber}} M6',
      opStart: '(Operation {{opNumber}}: {{opName}} [{{opType}}])',
      footer: 'M5\nG0 Z{{safeZ}}\n{{returnHome}}\n(End of program)\nM2\n%',
    },
  },
  generic: {
    ...common, id: 'generic', name: 'Generic (ISO / RS-274)',
    note: 'Plain G-code with no controller-specific codes: T M6 for tool changes, M30 at the end. Arcs can be turned off.',
    toolChangeCode: 'm6',
    templates: {
      header: '(Project: {{project}})\n(Post: {{post}}, {{date}})\n(Units: {{units}})\nG90 G94 G17 {{unitsCode}}',
      toolChange: 'M5\n(Tool: {{toolName}}, diameter {{toolDiameter}} {{units}})\nT{{toolNumber}} M6',
      opStart: '(Operation {{opNumber}}: {{opName}} [{{opType}}])',
      footer: 'M5\nG0 Z{{safeZ}}\n{{returnHome}}\n(End of program)\nM30',
    },
  },
});

export const POST_IDS = Object.freeze(Object.keys(POSTS));
export const TEMPLATE_KEYS = Object.freeze(['header', 'toolChange', 'opStart', 'footer']);
export const TEMPLATE_LABEL = Object.freeze({ header: 'Header (start of program)', toolChange: 'Tool change', opStart: 'Start of each operation', footer: 'Footer (end of program)' });
