/** Browser-only helpers for saving and opening project files. */

/** Trigger a download of `text` as `filename`. */
export function downloadText(filename, text, mime = 'application/json') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Make a safe file name from a project name. */
export function safeFileName(name, ext = '.camproj.json') {
  const base = String(name).replace(/[^A-Za-z0-9._ -]+/g, '_').trim().replace(/\s+/g, '_').slice(0, 80) || 'project';
  return base + ext;
}

/** Let the user pick a text file; resolves with its contents, or null if cancelled. */
export function pickTextFile(accept = '.json,application/json') {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) return resolve(null);
      file.text().then(resolve, reject);
    });
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}
