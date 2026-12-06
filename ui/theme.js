/** Light / dark / follow-system theme, persisted in localStorage. */
const KEY = 'cam.theme';
const MODES = ['auto', 'light', 'dark'];
const LABEL = { auto: 'Theme: auto', light: 'Theme: light', dark: 'Theme: dark' };

function read() { try { const v = window.localStorage.getItem(KEY); return MODES.includes(v) ? v : 'auto'; } catch { return 'auto'; } }
function write(v) { try { window.localStorage.setItem(KEY, v); } catch { /* storage unavailable: the choice lasts for this session */ } }

export function applyTheme(mode) {
  const root = document.documentElement;
  if (mode === 'light' || mode === 'dark') root.setAttribute('data-theme', mode); else root.removeAttribute('data-theme');
}

/** Wire a button that cycles auto -> light -> dark. `onChange` runs after the theme changed (e.g. to redraw). */
export function initTheme(button, { signal, onChange = () => {} } = {}) {
  let mode = read();
  applyTheme(mode);
  const show = () => { button.textContent = LABEL[mode]; button.setAttribute('aria-label', `${LABEL[mode]} (click to change)`); };
  show();
  button.addEventListener('click', () => {
    mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    write(mode); applyTheme(mode); show(); onChange(mode);
  }, { signal });
  return { get mode() { return mode; } };
}
