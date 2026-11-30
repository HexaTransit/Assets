import { CONFIG } from '../config.js';
import { h } from './dom.js';
import { state, networkDir, notify, existingPath } from './state.js';
import { MODES, compileRegex, logoRepoPath, safeFileName, validateImage } from './validate.js';
import { readImage } from './image.js';

/** Where to show the image of a logo path: a pending upload or the repository. */
export function logoUrl(value) {
  const path = logoRepoPath(value, networkDir());
  if (!path) return /^https?:\/\//.test(value || '') ? value : null;
  const up = state.uploads.get(path);
  if (up) {
    up.url ??= URL.createObjectURL(new Blob([up.bytes]));
    return up.url;
  }
  const existing = existingPath(path);
  if (!existing) return null;
  return `https://raw.githubusercontent.com/${CONFIG.repo}/${CONFIG.baseBranch}/${existing.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Logo path input with an upload button and a preview.
 * `suggest(ext)` returns the default relative path for an uploaded image.
 */
export function logoField({ value, onChange, suggest, placeholder = 'folder/logo.png' }) {
  const preview = h('img', { class: 'logo-preview', alt: '', hidden: true, loading: 'lazy' });
  const status = h('span', { class: 'hint' });
  const input = h('input', { type: 'text', value: value || '', placeholder, 'aria-label': 'Logo path' });

  const refresh = () => {
    const url = logoUrl(input.value);
    preview.hidden = !url;
    if (url) preview.src = url;
  };
  input.addEventListener('input', () => { onChange(input.value.trim()); status.textContent = ''; refresh(); });

  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/svg+xml,.svg', hidden: true });
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    let image;
    try { image = await readImage(f); } catch (e) { status.textContent = e.message; return; }
    const { bytes, converted } = image;
    const check = validateImage(bytes);
    if (check.error) { status.textContent = check.error; return; }
    let rel = input.value.trim();
    if (!rel || rel.includes('://')) rel = suggest(check.ext);
    rel = rel.replace(/\.(png|jpe?g|webp)$/i, `.${check.ext}`);
    const path = logoRepoPath(rel, networkDir());
    state.uploads.set(path, { bytes, ext: check.ext });
    input.value = rel;
    onChange(rel);
    status.textContent = `${converted ? 'converted from SVG · ' : ''}${state.tree.has(path) ? 'will replace the existing image' : 'new image'}`;
    refresh();
    notify();
  });

  refresh();
  return h('div', { class: 'logo-field' }, preview, input,
    h('button', { type: 'button', class: 'small', onclick: () => file.click() }, 'Upload…'), file, status);
}

export function defaultLogoName(folder, name, ext) {
  return `${folder}/${safeFileName(name || 'logo') || 'logo'}.${ext}`;
}

/** Drop-down of MOTIS modes. */
export function modeSelect(value, onChange, { allowEmpty = false } = {}) {
  const sel = h('select', { 'aria-label': 'Mode' },
    allowEmpty ? h('option', { value: '' }, '—') : null,
    MODES.map((m) => h('option', { value: m }, m)));
  sel.value = value || '';
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

/** Multi-choice of modes (empty = all modes). */
export function modeChecklist(selected, onChange) {
  const current = new Set(selected || []);
  return h('details', { class: 'modes' },
    h('summary', {}, current.size ? [...current].join(', ') : 'all modes'),
    h('div', { class: 'mode-grid' }, MODES.map((m) => h('label', {},
      h('input', {
        type: 'checkbox', checked: current.has(m),
        onchange: (e) => {
          if (e.target.checked) current.add(m); else current.delete(m);
          onChange([...current]);
          e.target.closest('details').querySelector('summary').textContent = current.size ? [...current].join(', ') : 'all modes';
        },
      }), ` ${m}`))));
}

/** Regular expression input with a live check against a sample text. */
export function regexField({ value, onChange, getSample, caseInsensitive = true, placeholder = '^OUIGO\\b' }) {
  const badge = h('span', { class: 'badge' });
  const input = h('input', { type: 'text', value: value || '', placeholder, class: 'mono', 'aria-label': 'Regular expression' });
  const refresh = () => {
    const r = compileRegex(input.value, caseInsensitive);
    const sample = getSample?.() || '';
    badge.className = 'badge';
    if (r.error) { badge.textContent = '✗ invalid'; badge.classList.add('bad'); return; }
    if (!sample) { badge.textContent = ''; return; }
    const ok = r.regex.test(sample);
    badge.textContent = ok ? '✓ matches' : '· no match';
    if (ok) badge.classList.add('good');
  };
  input.addEventListener('input', () => { onChange(input.value); refresh(); });
  refresh();
  const wrap = h('span', { class: 'regex-field' }, input, badge);
  wrap.refresh = refresh;
  return wrap;
}
