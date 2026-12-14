// Calculations, worked out by Python rather than guessed by the model: a small model is unreliable at arithmetic, so
// it writes a short program and Python runs it. Python is Pyodide (Python compiled to WebAssembly), run inside a page
// of Impulse's browser: a sandbox with no access to the phone, which neither phone lets an app have otherwise. Every
// file of it is pinned to one version and checked against its hash before it runs: the engine script and the loader
// by the browser's own check, and the files the loader fetches by the same check, asked of `fetch`. A run that does
// not finish in time is stopped by loading the page again.
const BASE = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/'
/** Pyodide, pinned: each file it is made of and the hash the browser checks it against. */
export const PYODIDE = {
  /** A small page of Pyodide's own, where it is loaded. */
  home: `${BASE}package.json`,
  base: BASE,
  loader: { src: `${BASE}pyodide.js`, integrity: 'sha384-90so5tCKvl0xs9agU29IMKlAVzhfzFX7QO//YxQkRhJG58bBZrFN+2ZTRB026X5X' },
  engine: { src: `${BASE}pyodide.asm.js`, integrity: 'sha384-J3SxzZJh4tkb2bgoUc72zArF45FJ+ngsbiqNsmxqkkecNVpZ/bUHAM0JMp+YPVpx' },
  fetched: {
    [`${BASE}pyodide.asm.wasm`]: 'sha384-wDap6JvXxf3C8g5beY3kd1xMIjAtw/oTKjTqGltdxc+B9VXnYyYBoM7hveNKilxM',
    [`${BASE}python_stdlib.zip`]: 'sha384-VLeJs79hxVEBNt1hRU5Wo7VmBcyb4sdW564EJAvEWDin3Aa3QXLHm3E5mOg2GiFH',
    [`${BASE}pyodide-lock.json`]: 'sha384-1cFE0bj3+mm1a83kcqiWxoaBhrf6jPPJJORlx1TComnZ0WaHwE4znlohwPXL5tUL',
  } as Record<string, string>,
} as const

/** How long one program may run before the page is loaded again to stop it. */
export const RUN_MS = 20_000

/** Loads Python into the page, once. Only the pinned files are fetched; anything else Pyodide asks for is refused. */
export const LOAD_PYTHON = `(async () => {
  if (window.__impulsePy) return true;
  const pins = ${JSON.stringify(PYODIDE.fetched)};
  const plain = window.fetch.bind(window);
  window.fetch = (u, o) => {
    const href = new URL(String(u && u.url || u), location.href).href;
    if (!pins[href]) return Promise.reject(new Error('Not a file Impulse allows: ' + href));
    return plain(href, Object.assign({}, o, { integrity: pins[href] }));
  };
  const add = (src, integrity) => new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = src; s.integrity = integrity; s.crossOrigin = 'anonymous';
    s.onload = () => ok(true); s.onerror = () => no(new Error('Python could not be loaded'));
    document.head.appendChild(s);
  });
  await add(${JSON.stringify(PYODIDE.engine.src)}, ${JSON.stringify(PYODIDE.engine.integrity)});
  await add(${JSON.stringify(PYODIDE.loader.src)}, ${JSON.stringify(PYODIDE.loader.integrity)});
  window.__impulsePy = await window.loadPyodide({ indexURL: ${JSON.stringify(BASE)}, fullStdLib: false });
  return true;
})()`

export interface PyResult { out: string; error?: string }

/** Runs a program in the page's Python and answers what it printed, or the last lines of its error. */
export const runPython = (code: string) => `(async () => {
  const py = window.__impulsePy;
  let out = '';
  py.setStdout({ batched: (s) => { out += s + '\\n'; } });
  py.setStderr({ batched: (s) => { out += s + '\\n'; } });
  try {
    const r = await py.runPythonAsync(${JSON.stringify(code)});
    if (r !== undefined && r !== null && !out) out = String(r);
    return { out: out.slice(0, 4000) };
  } catch (e) {
    return { out: out.slice(0, 2000), error: String(e && e.message || e).trim().split('\\n').slice(-3).join('\\n') };
  }
})()`
