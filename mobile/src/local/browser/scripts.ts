// What runs inside the web page Impulse is working in: reading what can be acted on, acting on one thing, and waiting
// for the page to settle. Kept as source text, because the phone's JavaScript engine compiles functions to bytecode and
// cannot hand their source to a web view. Each is an expression whose value (or promise) is the answer; the driver
// wraps it to send the answer back (driver.ts), and the checks in real engines evaluate the same text
// (scripts/browser-checks.mjs).
//
// What is read never includes what is typed into a password, card or code field, and those fields are marked, so the
// step loop hands them to the person instead of letting the model fill them.

/** One thing on the page that can be acted on, as read. */
export interface Item {
  id: number
  /** link, button, field, select, check, other */
  kind: 'link' | 'button' | 'field' | 'select' | 'check' | 'other'
  label: string
  /** A field's current words (never a secret field's), a select's chosen option. */
  value?: string
  checked?: boolean
  options?: string[]
  /** A password, card, security or one-time code field: the person fills it. */
  secret?: boolean
  /** Where a link goes, without its query. */
  href?: string
}

export interface Page {
  url: string
  title: string
  items: Item[]
  /** Visible blocks of words, headings first. */
  texts: string[]
  /** A human check is on the page. */
  captcha: boolean
  /** Frames from other sites (a payment form inside a shop's page). */
  frames: string[]
}

/** Reads the page. Numbers every element that can be acted on (data-impulse), so a step can name one. */
export const READ_PAGE = `(() => {
  const secretRe = /pass(word|code)?|card|cvv|cvc|csc|security.?code|otp|one.?time|pin\\b|expir|iban|routing|account.?num/i;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const clean = (t) => String(t || '').replace(/\\s+/g, ' ').trim();
  const labelOf = (el) => {
    const aria = el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.innerText);
    if (aria) return clean(aria);
    if (el.labels && el.labels[0]) return clean(el.labels[0].innerText);
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && (el.type === 'submit' || el.type === 'button')) return clean(el.value);
    return clean(el.innerText || el.placeholder || el.title || el.alt || el.getAttribute('name') || (el.querySelector && el.querySelector('img[alt]')?.alt) || '');
  };
  const isSecret = (el) => {
    if (el.type === 'password') return true;
    const ac = String(el.autocomplete || '');
    if (/cc-|one-time-code|current-password|new-password/.test(ac)) return true;
    return secretRe.test([el.name, el.id, ac, el.placeholder, el.getAttribute('aria-label')].join(' '));
  };
  document.querySelectorAll('[data-impulse]').forEach((e) => e.removeAttribute('data-impulse'));
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=switch],[contenteditable=true],summary,[onclick]';
  const items = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (n >= 400 || !visible(el) || el.disabled) continue;
    const tag = el.tagName.toLowerCase();
    const type = String(el.type || '').toLowerCase();
    const role = el.getAttribute('role') || '';
    const kind = tag === 'a' || role === 'link' ? 'link' : tag === 'select' || role === 'combobox' ? 'select' : type === 'checkbox' || type === 'radio' || role === 'checkbox' || role === 'radio' || role === 'switch' ? 'check' : tag === 'textarea' || el.isContentEditable || (tag === 'input' && !['submit', 'button', 'image', 'reset'].includes(type)) ? 'field' : tag === 'button' || role === 'button' || type === 'submit' || type === 'button' ? 'button' : 'other';
    const label = labelOf(el).slice(0, 100);
    if (!label && kind !== 'field' && kind !== 'select') continue;
    const id = ++n;
    el.setAttribute('data-impulse', String(id));
    const it = { id, kind, label };
    if (kind === 'field') {
      if (isSecret(el)) it.secret = true;
      else if (el.value) it.value = String(el.value).slice(0, 80);
      if (!label) it.label = clean(el.placeholder || el.name || type || 'field').slice(0, 60);
    }
    if (kind === 'select' && tag === 'select') {
      it.options = Array.from(el.options).slice(0, 12).map((o) => clean(o.text).slice(0, 40));
      it.value = clean(el.options[el.selectedIndex]?.text || '');
    }
    if (kind === 'check') it.checked = !!(el.checked || el.getAttribute('aria-checked') === 'true');
    if (tag === 'a' && el.href) { try { const u = new URL(el.href); it.href = u.origin + u.pathname; } catch (e) {} }
    items.push(it);
  }
  const texts = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('h1,h2,h3,p,li,td,dd,dt,label,span,div')) {
    if (texts.length >= 160) break;
    if (el.children.length > 3) continue;
    const t = clean(el.innerText);
    if (t.length < 3 || t.length > 400 || seen.has(t) || !visible(el)) continue;
    if (/^(H1|H2|H3)$/.test(el.tagName) || t.length >= 12) { seen.add(t); texts.push(t); }
  }
  const frames = [];
  let captcha = /verify (that )?you are (a )?human|are you a robot|press and hold|complete the security check/i.test(document.body ? document.body.innerText.slice(0, 4000) : '');
  for (const f of document.querySelectorAll('iframe')) {
    const src = f.src || '';
    if (/recaptcha|hcaptcha|turnstile|challenges\\.cloudflare|arkoselabs|funcaptcha/i.test(src)) captcha = true;
    try { const u = new URL(src, location.href); if (u.origin !== location.origin && visible(f)) frames.push(u.host); } catch (e) {}
  }
  return { url: location.href, title: document.title, items, texts, captcha, frames: Array.from(new Set(frames)) };
})()`

export type Action =
  | { do: 'click'; id: number }
  | { do: 'type'; id: number; text: string; submit?: boolean }
  | { do: 'select'; id: number; text: string }
  | { do: 'scroll' }
  | { do: 'back' }
  | { do: 'open'; url: string }

/** Acts on the page. Answers { done } or { error } in words the step loop passes back to the model. */
export function ACT(a: Action): string {
  return `((a) => {
  const el = a.id ? document.querySelector('[data-impulse="' + a.id + '"]') : null;
  if (a.id && !el) return { error: 'That element is no longer on the page.' };
  if (a.do === 'scroll') { window.scrollBy(0, Math.round(window.innerHeight * 0.8)); return { done: true }; }
  if (a.do === 'back') { history.back(); return { done: true }; }
  if (a.do === 'open') { location.href = a.url; return { done: true }; }
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (a.do === 'click') {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const t of ['pointerover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) el.dispatchEvent(new (t.startsWith('pointer') && window.PointerEvent ? PointerEvent : MouseEvent)(t, at));
    el.click();
    return { done: true };
  }
  if (a.do === 'type') {
    el.focus();
    if (el.isContentEditable) {
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, a.text);
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, a.text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (a.submit) {
      for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      if (el.form) { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); }
    }
    return { done: true };
  }
  if (a.do === 'select') {
    const want = String(a.text).toLowerCase();
    if (el.tagName === 'SELECT') {
      const o = Array.from(el.options).find((x) => x.text.toLowerCase().includes(want) || x.value.toLowerCase() === want);
      if (!o) return { error: 'No option like that in the list.' };
      el.value = o.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { done: true };
    }
    el.click();
    return { done: true };
  }
  return { error: 'Unknown action.' };
})(${JSON.stringify(a)})`
}

/** Waits until the page has loaded and stopped changing for half a second, five seconds at most. */
export const SETTLE = `new Promise((resolve) => {
  const started = Date.now();
  let last = Date.now();
  const mo = new MutationObserver(() => { last = Date.now(); });
  mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  const tick = () => {
    const quiet = Date.now() - last > 500 && document.readyState === 'complete';
    if (quiet || Date.now() - started > 5000) { mo.disconnect(); resolve({ done: true }); } else setTimeout(tick, 150);
  };
  setTimeout(tick, 300);
})`

/** The visible words of the page, for reading an article, a result or a receipt. */
export const PAGE_TEXT = `(() => ({ url: location.href, title: document.title, text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 60000) }))()`

/** Wraps a script so a React Native web view sends its answer back as a message carrying `id`. */
export function wrapForWebView(id: string, body: string): string {
  return `(() => {
  const send = (m) => window.ReactNativeWebView.postMessage(JSON.stringify(Object.assign({ impulse: ${JSON.stringify(id)} }, m)));
  try { Promise.resolve(${body}).then((r) => send({ ok: r }), (e) => send({ error: String(e && e.message || e) })); }
  catch (e) { send({ error: String(e && e.message || e) }); }
})(); true;`
}
