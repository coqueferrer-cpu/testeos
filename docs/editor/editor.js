// Editor del calendario: lee y escribe el contenido cifrado directamente en el
// repositorio de GitHub (API REST) con una clave personal que solo vive en este
// dispositivo. GitHub Pages republica la web en 1-2 minutos tras cada cambio.

const $ = (s, el = document) => el.querySelector(s);
const enc = new TextEncoder();
const dec = new TextDecoder();
const DATA = 'docs/data';
const DEFAULT_REPO = { owner: 'coqueferrer-cpu', repo: 'testeos', branch: 'claude/daily-gift-app-s5r33h' };
const params = new URLSearchParams(location.search);
const MOCK = ['localhost', '127.0.0.1'].includes(location.hostname) && params.has('mock');

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* */ } },
};

const state = {
  gh: null,
  key: null,      // CryptoKey AES-GCM
  rawKey: null,
  pub: null,
  data: null,     // { to, from, intro, finale, empty, days: { n: { title, blocks } } }
  hint: '',
  origNames: '',
  dirty: false,
  sel: null,      // 'general' | número de día
  urls: new Map(),
};

const KINDS = {
  text: { icon: '💬', label: 'Carta / texto' },
  quote: { icon: '✨', label: 'Frase' },
  img: { icon: '📷', label: 'Foto' },
  audio: { icon: '🎙️', label: 'Audio' },
  song: { icon: '🎵', label: 'Canción' },
  voucher: { icon: '🎟️', label: 'Vale' },
  video: { icon: '🎬', label: 'Vídeo' },
  link: { icon: '🔗', label: 'Enlace' },
  memory: { icon: '🧠', label: 'Juego de memoria' },
  puzzle: { icon: '🧩', label: 'Puzzle' },
};

// ------------------------------------------------------------------ utilidades

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normalize = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');
const b64from = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function b64to(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const randName = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, '0')).join('') + '.bin';

function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), ms);
}
function loading(text) {
  $('#loading').hidden = !text;
  if (text) $('#loading-text').textContent = text;
}

// ------------------------------------------------------------------ GitHub

class GitHub {
  constructor({ owner, repo, branch, token }) {
    Object.assign(this, { owner, repo, branch, token });
  }

  async req(method, path, body, raw = false) {
    const r = await fetch(`https://api.github.com/repos/${this.owner}/${this.repo}${path}`, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) {
      const e = new Error(`GitHub respondió ${r.status}`);
      e.status = r.status;
      e.detail = await r.text().catch(() => '');
      throw e;
    }
    return raw ? new Uint8Array(await r.arrayBuffer()) : r.json();
  }

  readFile(path) {
    return this.req('GET', `/contents/${path}?ref=${encodeURIComponent(this.branch)}`, null, true);
  }

  async listDir(path) {
    try {
      const items = await this.req('GET', `/contents/${path}?ref=${encodeURIComponent(this.branch)}`);
      return items.map((x) => x.path);
    } catch (e) {
      if (e.status === 404) return [];
      throw e;
    }
  }

  // files: { ruta: Uint8Array | null (borrar) } → un único commit
  async commit(files, message, onProgress) {
    const ref = await this.req('GET', `/git/ref/heads/${this.branch}`);
    const parent = ref.object.sha;
    const { tree: { sha: baseTree } } = await this.req('GET', `/git/commits/${parent}`);
    const tree = [];
    const entries = Object.entries(files);
    let i = 0;
    for (const [path, data] of entries) {
      onProgress?.(++i, entries.length);
      if (data === null) {
        tree.push({ path, mode: '100644', type: 'blob', sha: null });
      } else {
        const blob = await this.req('POST', '/git/blobs', { content: b64to(data), encoding: 'base64' });
        tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
      }
    }
    const t = await this.req('POST', '/git/trees', { base_tree: baseTree, tree });
    const c = await this.req('POST', '/git/commits', { message, tree: t.sha, parents: [parent] });
    await this.req('PATCH', `/git/refs/heads/${this.branch}`, { sha: c.sha });
  }
}

// Para probar en local sin GitHub: lee de la web servida y guarda en memoria.
class MockGitHub {
  constructor() {
    this.mem = new Map();
    for (const [p, b] of Object.entries(window.__mockSeed || {})) this.mem.set(p, Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
  }
  async readFile(path) {
    if (this.mem.has(path)) return this.mem.get(path);
    const r = await fetch(`../${path.replace(/^docs\//, '')}`, { cache: 'no-store' });
    if (!r.ok) throw Object.assign(new Error('404'), { status: r.status });
    return new Uint8Array(await r.arrayBuffer());
  }
  async listDir(path) { return [...this.mem.keys()].filter((p) => p.startsWith(`${path}/`)); }
  async commit(files) {
    for (const [p, d] of Object.entries(files)) d === null ? this.mem.delete(p) : this.mem.set(p, d);
    window.__mockCommit = Object.fromEntries([...this.mem].map(([p, d]) => [p, b64to(d)]));
  }
}

// ------------------------------------------------------------------ cifrado

async function deriveRaw(password, pub) {
  const base = await crypto.subtle.importKey('raw', enc.encode(normalize(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64from(pub.salt), iterations: pub.iter }, base, 256);
  return new Uint8Array(bits);
}
async function encrypt(u8) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, state.key, u8));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}
async function decrypt(u8) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(0, 12) }, state.key, u8.subarray(12)));
}

// URL local para ver un medio ya publicado (descifrado en el navegador)
function mediaUrl(path, mime) {
  if (!state.urls.has(path)) {
    state.urls.set(path, state.gh.readFile(`${DATA}/${path}`).then(decrypt).then((u8) => URL.createObjectURL(new Blob([u8], { type: mime }))));
  }
  return state.urls.get(path);
}

// ------------------------------------------------------------------ fechas

const DAYS = () => state.pub.days || 24;
const dateLabel = (d, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Intl.DateTimeFormat('es-ES', { ...opts, timeZone: 'UTC' }).format(Date.UTC(state.pub.year, 11, d));
function todayNumber() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: state.pub.tz, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  const y = +p.year;
  const m = +p.month;
  if (y < state.pub.year || (y === state.pub.year && m < 12)) return 0;
  if (y === state.pub.year) return Math.min(+p.day, DAYS());
  return 99;
}

// ------------------------------------------------------------------ entrada

async function login(e) {
  e?.preventDefault();
  const saved = JSON.parse(store.get('ed-repo') || '{}');
  const cfg = {
    owner: $('#l-owner').value.trim() || saved.owner || DEFAULT_REPO.owner,
    repo: $('#l-repo').value.trim() || saved.repo || DEFAULT_REPO.repo,
    branch: $('#l-branch').value.trim() || saved.branch || DEFAULT_REPO.branch,
  };
  const pw = $('#l-pw').value;
  const typedToken = $('#l-token').value.trim();
  $('#l-error').textContent = '';
  loading('Abriendo…');
  try {
    // 1) Comprobar la palabra secreta con la web publicada (no hace falta GitHub)
    const site = async (f) => {
      const r = await fetch(`../data/${f}`, { cache: 'no-cache' });
      if (!r.ok) throw Object.assign(new Error(f), { status: r.status, site: true });
      return new Uint8Array(await r.arrayBuffer());
    };
    state.pub = JSON.parse(dec.decode(await site('publico.json')));
    const raw = pw ? await deriveRaw(pw, state.pub) : b64from(store.get('ed-key') || '');
    if (raw.length !== 32) throw Object.assign(new Error('pw'), { pw: true });
    state.key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    try { await decrypt(await site('contenido.bin')); } catch (err) {
      if (err.site) throw err;
      throw Object.assign(new Error('pw'), { pw: true });
    }

    // 2) Clave de GitHub: la del campo (primera vez), la de este dispositivo o la guardada cifrada en la web
    let token = typedToken || store.get('ed-token') || '';
    if (!token && !MOCK) {
      try { token = dec.decode(await decrypt(await site('editor.bin'))); } catch { /* aún no configurado */ }
    }
    if (!token && !MOCK) {
      store.set('ed-key', b64to(raw));
      $('#setup').hidden = false;
      $('#l-pw').closest('label').hidden = true;
      $('#login').hidden = false;
      $('#l-token').focus();
      return;
    }

    state.gh = MOCK ? new MockGitHub() : new GitHub({ ...cfg, token });
    // 3) Leer la versión más reciente directamente de GitHub
    state.pub = JSON.parse(dec.decode(await state.gh.readFile(`${DATA}/publico.json`)));
    state.data = JSON.parse(dec.decode(await decrypt(await state.gh.readFile(`${DATA}/contenido.bin`))));
    if (typedToken && !MOCK) {
      loading('Guardando la conexión para la próxima vez…');
      await state.gh.commit({ [`${DATA}/editor.bin`]: await encrypt(enc.encode(typedToken)) }, 'Configurar el editor');
    }
    state.rawKey = raw;
    state.hint = state.pub.hint || '';
    state.origNames = `${state.pub.to}|${state.pub.from}`;
    state.data.days ??= {};
    store.set('ed-repo', JSON.stringify(cfg));
    store.set('ed-token', token);
    store.set('ed-key', b64to(raw));
    // Para que «Vista previa» funcione en este dispositivo
    store.set(`adv-key-${state.pub.salt}`, b64to(raw));
    store.set('adv-editor', '1');
    enterEditor();
  } catch (err) {
    console.error(err);
    if (err.status === 401 || err.status === 403 || err.status === 404) store.del('ed-token');
    $('#login').hidden = false;
    $('#l-error').textContent = err.pw ? 'La palabra secreta no es correcta.'
      : err.site ? 'La web todavía no está publicada. Espera un par de minutos y vuelve a intentarlo.'
      : err.status === 401 ? 'La clave de GitHub no es válida o ha caducado. Pega una nueva.'
      : err.status === 404 ? 'La clave de GitHub no tiene acceso al repositorio «testeos».'
      : err.status === 403 ? 'La clave de GitHub no tiene permiso. Revisa «Contents: Read and write».'
      : 'No he podido conectar. Revisa la conexión e inténtalo de nuevo.';
    if (err.status === 401 || err.status === 403 || err.status === 404) {
      $('#setup').hidden = false;
      $('#l-pw').closest('label').hidden = true;
    }
  } finally {
    loading(null);
  }
}

function logout() {
  if (state.dirty && !confirm('Tienes cambios sin publicar. ¿Salir igualmente?')) return;
  state.dirty = false;
  for (const k of ['ed-token', 'ed-key', 'adv-editor', 'ed-repo']) store.del(k);
  location.reload();
}

// ------------------------------------------------------------------ interfaz

function enterEditor() {
  $('#login').hidden = true;
  $('#main').hidden = false;
  $('#t-to').textContent = state.data.to || '';
  renderList();
  loadReplies();
  const wide = matchMedia('(min-width: 900px)').matches;
  const t = todayNumber();
  const m = location.hash.match(/^#puerta-(\d+)$/);
  if (m && +m[1] >= 1 && +m[1] <= DAYS()) {
    history.replaceState(null, '', location.pathname + location.search);
    select(+m[1]);
  } else if (wide) select(t >= 1 && t <= DAYS() ? Math.min(t + 1, DAYS()) : 1);
}

function setDirty(v = true) {
  state.dirty = v;
  const s = $('#save-state');
  s.textContent = v ? 'Cambios sin publicar' : 'Todo publicado ✓';
  s.classList.toggle('dirty', v);
  $('#publish').disabled = !v;
}

function dayFilled(d) {
  return (state.data.days[d]?.blocks || []).length > 0;
}

function renderList() {
  const list = $('#day-list');
  const today = todayNumber();
  const filled = Array.from({ length: DAYS() }, (_, i) => dayFilled(i + 1)).filter(Boolean).length;
  $('#prog-bar').style.width = `${(filled / DAYS()) * 100}%`;
  $('#prog-text').textContent = `${filled} de ${DAYS()} puertas listas`;

  const replies = state.replies || [];
  const unseen = replies.length - (+store.get('ed-replies-seen') || 0);
  let html = `<button class="row ${state.sel === 'replies' ? 'active' : ''}" data-sel="replies">
      <span class="n gen" style="background:var(--red)">💌</span>
      <span class="info"><div class="t">Mensajes de ${esc(state.data.to || 'ella')}</div><div class="s">${replies.length ? `${replies.length} ${replies.length === 1 ? 'respuesta' : 'respuestas'}` : 'Aquí verás lo que te responda en cada puerta'}</div></span>
      ${unseen > 0 ? `<span class="st urgent">${unseen} nuevo${unseen === 1 ? '' : 's'}</span>` : ''}
    </button>
    <button class="row ${state.sel === 'general' ? 'active' : ''}" data-sel="general">
      <span class="n gen">✎</span>
      <span class="info"><div class="t">Textos generales</div><div class="s">Nombres, bienvenida, pista y mensaje final</div></span>
    </button>
    <button class="row ${state.sel === 'avisos' ? 'active' : ''}" data-sel="avisos">
      <span class="n gen" style="background:var(--gold);color:var(--wine-800)">🔔</span>
      <span class="info"><div class="t">Recordatorios para ti</div><div class="s">Un aviso por la noche si la puerta de mañana está vacía</div></span>
      ${pushOn() ? '<span class="st ok">Activados</span>' : ''}
    </button>`;
  for (let d = 1; d <= DAYS(); d++) {
    const day = state.data.days[d];
    const blocks = day?.blocks || [];
    const icons = [...new Set(blocks.map((b) => KINDS[b.t]?.icon)), day?.gate?.q ? '🔐' : null].filter(Boolean).join(' ');
    const nr = replies.filter((r) => r.day === d).length;
    const ok = blocks.length > 0;
    const isToday = d === today;
    const open = d <= today;
    const st = ok ? '<span class="st ok">Lista</span>'
      : (d <= today + 1 ? '<span class="st urgent">¡Rellenar!</span>' : '<span class="st todo">Por rellenar</span>');
    html += `<button class="row ${state.sel === d ? 'active' : ''}" data-sel="${d}">
      <span class="n ${d === DAYS() ? 'gold' : ''}">${d}</span>
      <span class="info">
        <div class="t ${day?.title ? '' : 'empty'}">${esc(day?.title || (ok ? 'Sin título' : 'Por rellenar'))}</div>
        <div class="s">${esc(dateLabel(d, { weekday: 'short', day: 'numeric', month: 'short' }))}${isToday ? ' · <span class="tag-today">hoy</span>' : ''}${open ? ` · ${seenShort(d)}` : ''}${icons ? ` · ${icons}` : ''}${nr ? ` · 💌${nr}` : ''}</div>
      </span>${st}
    </button>`;
  }
  list.innerHTML = html;
}

$('#day-list').addEventListener('click', (e) => {
  const row = e.target.closest('[data-sel]');
  if (!row) return;
  const v = row.dataset.sel;
  select(['general', 'replies', 'avisos'].includes(v) ? v : +v);
});

function select(sel) {
  state.sel = sel;
  $('#main').classList.add('detail-open');
  renderList();
  renderDetail();
  if (!matchMedia('(min-width: 900px)').matches) scrollTo(0, 0);
}

function back() {
  $('#main').classList.remove('detail-open');
  state.sel = null;
  renderList();
}

function renderDetail() {
  const box = $('#detail');
  box.innerHTML = '';
  if (state.sel === 'general') return renderGeneral(box);
  if (state.sel === 'replies') return renderReplies(box);
  if (state.sel === 'avisos') return renderPush(box);
  const d = state.sel;
  const day = (state.data.days[d] ??= { title: '', blocks: [] });
  const today = todayNumber();

  box.innerHTML = `
    <div class="detail-head">
      <button class="btn back" data-act="back">←</button>
      <div class="grow">
        <p class="eyebrow">Puerta ${d} · ${esc(dateLabel(d))}</p>
        <h2>${d === DAYS() ? 'El gran día' : `Día ${d}`}</h2>
      </div>
      <a class="btn" href="../?ver=${d}" target="_blank" rel="noopener">Vista previa ↗</a>
    </div>
    ${d <= today ? `<p class="seen ${state.opens?.[d] ? '' : 'not'}">${seenLong(d)}</p>
    <p class="notice">Esta puerta ya está abierta: si la cambias, ella verá la nueva versión.</p>` : ''}
    <div class="panel"><label style="margin:0">Título de la puerta
      <input data-f="title" value="${esc(day.title)}" placeholder="${d === DAYS() ? 'Feliz Navidad' : 'Ej.: Nuestro primer viaje'}"></label></div>
    <details class="panel gate-panel" ${day.gate?.q ? 'open' : ''}>
      <summary>🔐 Pregunta para abrir la puerta <span class="muted">(opcional)</span></summary>
      <p class="hint" style="margin-top:8px">Antes de ver el contenido tendrá que acertar. Si falla 3 veces, podrá abrirla igualmente.</p>
      <label>Pregunta<input data-gate="q" value="${esc(day.gate?.q || '')}" placeholder="¿Dónde nos dimos el primer beso?"></label>
      <label>Respuestas válidas (separadas por comas)<input data-gate="a" value="${esc(day.gate?.a || '')}" placeholder="roma, fontana di trevi"></label>
      <label style="margin:0">Pista (opcional)<input data-gate="hint" value="${esc(day.gate?.hint || '')}" placeholder="Fue en un viaje…"></label>
    </details>
    <div id="blocks"></div>
    <div class="add">
      <p>Añadir a esta puerta</p>
      <div class="add-grid">
        <button class="btn" data-add="quote">✨ Frase</button>
        <button class="btn" data-add="text">💬 Carta / texto</button>
        <button class="btn" data-add="img">📷 Fotos</button>
        <button class="btn" data-add="song">🎵 Canción</button>
        <button class="btn" data-add="audio">🎙️ Subir audio</button>
        <button class="btn" data-add="rec">⏺️ Grabar voz</button>
        <button class="btn" data-add="voucher">🎟️ Vale</button>
        <button class="btn" data-add="video">🎬 Vídeo</button>
        <button class="btn" data-add="link">🔗 Enlace</button>
        <button class="btn" data-add="memory">🧠 Juego de memoria</button>
        <button class="btn" data-add="puzzle">🧩 Puzzle</button>
      </div>
    </div>
    <div id="day-replies"></div>`;
  for (const el of box.querySelectorAll('[data-gate]')) {
    el.oninput = () => {
      day.gate ??= {};
      day.gate[el.dataset.gate] = el.value;
      setDirty();
      renderListSoon();
    };
  }
  const mine = (state.replies || []).filter((r) => r.day === d);
  if (mine.length) {
    $('#day-replies', box).innerHTML = `<div class="panel replies-panel"><p class="eyebrow" style="margin-bottom:8px">💌 Lo que te ha respondido</p>${mine.map(replyItem).join('')}</div>`;
  }
  $('[data-f=title]', box).oninput = (e) => { day.title = e.target.value; setDirty(); renderListSoon(); };
  $('[data-act=back]', box).onclick = back;
  box.querySelector('.add').onclick = (e) => {
    const k = e.target.closest('[data-add]')?.dataset.add;
    if (k) addBlock(day, k);
  };
  renderBlocks(day);
}

let listTimer;
function renderListSoon() {
  clearTimeout(listTimer);
  listTimer = setTimeout(renderList, 300);
}

function renderGeneral(box) {
  const g = state.data;
  box.innerHTML = `
    <div class="detail-head">
      <button class="btn back" data-act="back">←</button>
      <div class="grow"><p class="eyebrow">Ajustes</p><h2>Textos generales</h2></div>
    </div>
    <div class="panel">
      <label>Su nombre (sale en «Para …»)<input data-g="to" value="${esc(g.to)}"></label>
      <label>Tu nombre (firma y «Hecho por …»)<input data-g="from" value="${esc(g.from)}"></label>
      <label>Pista de la palabra secreta (se ve sin contraseña; déjala vacía si no quieres)<input data-g="hint" value="${esc(state.hint)}"></label>
      <label>Texto de bienvenida (bajo su nombre)<textarea data-g="intro">${esc(g.intro)}</textarea></label>
      <label>Mensaje final (en la puerta 24, con el recopilatorio)<textarea data-g="finale">${esc(g.finale)}</textarea></label>
      <label style="margin:0">Mensaje si una puerta aún no tiene nada<textarea data-g="empty" style="min-height:70px">${esc(g.empty)}</textarea></label>
    </div>
    <p class="hint">La palabra secreta no se puede cambiar desde aquí.</p>`;
  $('[data-act=back]', box).onclick = back;
  for (const el of box.querySelectorAll('[data-g]')) {
    el.oninput = () => {
      const k = el.dataset.g;
      if (k === 'hint') state.hint = el.value;
      else g[k] = el.value;
      if (k === 'to') $('#t-to').textContent = el.value;
      setDirty();
    };
  }
}

// ------------------------------------------------------------------ bloques

function renderBlocks(day) {
  const wrap = $('#blocks');
  wrap.innerHTML = '';
  day.blocks.forEach((b, i) => wrap.append(blockCard(day, b, i)));
}

function blockCard(day, b, i) {
  const el = document.createElement('div');
  el.className = 'block';
  const k = KINDS[b.t] || { icon: '?', label: b.t };
  el.innerHTML = `<div class="block-head">
      <span class="kind">${k.icon} ${k.label}</span>
      <button class="icon-btn" data-mv="-1" aria-label="Subir" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button class="icon-btn" data-mv="1" aria-label="Bajar" ${i === day.blocks.length - 1 ? 'disabled' : ''}>↓</button>
      <button class="icon-btn" data-del aria-label="Quitar">🗑</button>
    </div><div class="block-body"></div>`;
  const body = $('.block-body', el);
  const field = (label, key, { area = false, placeholder = '' } = {}) => {
    const l = document.createElement('label');
    l.textContent = label;
    const inp = document.createElement(area ? 'textarea' : 'input');
    inp.value = b[key] ?? '';
    inp.placeholder = placeholder;
    inp.oninput = () => { b[key] = inp.value; if (key === 'url' && b.t === 'song') Object.assign(b, songEmbed(inp.value)); setDirty(); };
    l.append(inp);
    body.append(l);
    return inp;
  };

  switch (b.t) {
    case 'text': field('Texto', 'text', { area: true, placeholder: 'Escribe aquí tu carta…' }); break;
    case 'quote': field('Frase', 'text', { placeholder: '¡Buenos días, dormilona! ☀️' }); break;
    case 'voucher':
      field('Vale por…', 'text', { placeholder: 'Una cena donde tú elijas' });
      field('Nota pequeña (opcional)', 'note', { placeholder: 'Canjeable cuando tú quieras' });
      break;
    case 'song': {
      field('Enlace de Spotify o YouTube', 'url', { placeholder: 'https://open.spotify.com/track/…' });
      field('Título (opcional)', 'caption', { placeholder: 'Nuestra canción' });
      const h = document.createElement('p');
      h.className = 'hint';
      h.textContent = 'En Spotify: ··· → Compartir → Copiar enlace de la canción.';
      body.append(h);
      break;
    }
    case 'link':
      field('Enlace', 'url', { placeholder: 'https://…' });
      field('Texto del botón', 'text', { placeholder: 'Ver el álbum' });
      break;
    case 'img': {
      const img = document.createElement('img');
      img.className = 'media-prev img';
      img.alt = '';
      body.append(img);
      (b._url ? Promise.resolve(b._url) : mediaUrl(b.thumb || b.src, 'image/jpeg')).then((u) => { img.src = u; }).catch(() => {});
      field('Pie de foto (opcional)', 'caption');
      const l = document.createElement('label');
      l.className = 'check';
      l.innerHTML = '<input type="checkbox"> ✨ Rasca y gana: la foto sale tapada y tiene que rascarla con el dedo';
      const cb = $('input', l);
      cb.checked = !!b.scratch;
      cb.onchange = () => { b.scratch = cb.checked; setDirty(); };
      body.append(l);
      break;
    }
    case 'memory': {
      b.cards ??= [];
      const g = document.createElement('div');
      g.className = 'mem-prev';
      b.cards.forEach((c, n) => {
        const cell = document.createElement('div');
        cell.className = 'mem-cell';
        cell.innerHTML = `<img alt=""><button class="mem-x" type="button" aria-label="Quitar foto">×</button>`;
        (c._url ? Promise.resolve(c._url) : mediaUrl(c.src, 'image/jpeg')).then((u) => { $('img', cell).src = u; }).catch(() => {});
        $('.mem-x', cell).onclick = () => {
          if (b.cards.length <= MEM_MIN) { toast(`El juego necesita al menos ${MEM_MIN} fotos.`); return; }
          b.cards.splice(n, 1);
          setDirty();
          renderBlocks(day);
        };
        g.append(cell);
      });
      body.append(g);
      const h = document.createElement('p');
      h.className = 'hint';
      h.textContent = memoryHint(b.cards.length);
      body.append(h);
      if (b.cards.length < MEM_MAX) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'btn';
        more.style.marginBottom = '12px';
        more.textContent = `➕ Añadir más fotos (hasta ${MEM_MAX})`;
        more.onclick = async () => {
          try {
            const files = await pickFiles('image/*', true);
            if (!files.length) return;
            const room = MEM_MAX - b.cards.length;
            if (files.length > room) toast(`Solo caben ${room} más (máximo ${MEM_MAX}). He cogido las primeras.`, 5000);
            b.cards.push(...await memoryCards(files.slice(0, room)));
            setDirty();
            renderBlocks(day);
          } catch (err) {
            toast(err.message || 'No he podido añadirlas.', 5000);
          } finally {
            loading(null);
          }
        };
        body.append(more);
      }
      field('Premio al terminar (opcional)', 'text', { placeholder: '¡Te has ganado un beso! 😘' });
      break;
    }
    case 'puzzle': {
      const img = document.createElement('img');
      img.className = 'media-prev img';
      img.alt = '';
      body.append(img);
      (b._url ? Promise.resolve(b._url) : mediaUrl(b.thumb || b.src, 'image/jpeg')).then((u) => { img.src = u; }).catch(() => {});
      const l = document.createElement('label');
      l.textContent = 'Número de piezas';
      const sel = document.createElement('select');
      for (const [n, name] of [[12, 'Fácil'], [20, 'Normal'], [30, 'Difícil'], [48, 'Muy difícil']]) sel.add(new Option(`${n} piezas · ${name}`, n));
      sel.value = String(b.pieces || 20);
      sel.onchange = () => { b.pieces = +sel.value; setDirty(); };
      l.append(sel);
      body.append(l);
      const h = document.createElement('p');
      h.className = 'hint';
      h.textContent = 'Las piezas salen desordenadas debajo de la foto y tiene que arrastrarlas a su sitio. Si se atasca, puede mantener pulsado «Ver la foto».';
      body.append(h);
      field('Premio al terminar (opcional)', 'text', { placeholder: '¡Premio: elegimos peli esta noche! 🍿' });
      break;
    }
    case 'audio': {
      const a = document.createElement('audio');
      a.controls = true;
      a.preload = 'none';
      body.append(a);
      (b._url ? Promise.resolve(b._url) : mediaUrl(b.src, b.mime)).then((u) => { a.src = u; }).catch(() => {});
      field('Título (opcional)', 'caption', { placeholder: `Nota de voz de ${state.data.from || ''}` });
      break;
    }
    case 'video': {
      const v = document.createElement('video');
      v.controls = true;
      v.playsInline = true;
      v.preload = 'metadata';
      v.className = 'media-prev';
      body.append(v);
      (b._url ? Promise.resolve(b._url) : mediaUrl(b.src, b.mime)).then((u) => { v.src = u; }).catch(() => {});
      field('Pie (opcional)', 'caption');
      break;
    }
  }

  el.querySelector('.block-head').onclick = (e) => {
    const mv = e.target.closest('[data-mv]');
    if (mv && !mv.disabled) {
      const j = i + +mv.dataset.mv;
      [day.blocks[i], day.blocks[j]] = [day.blocks[j], day.blocks[i]];
      setDirty();
      renderBlocks(day);
    } else if (e.target.closest('[data-del]')) {
      if (!confirm(`¿Quitar este ${k.label.toLowerCase()}?`)) return;
      day.blocks.splice(i, 1);
      setDirty();
      renderBlocks(day);
      renderList();
    }
  };
  return el;
}

function songEmbed(url) {
  let m = url.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?(track|album|playlist|episode)\/([A-Za-z0-9]+)/);
  if (m) return { kind: 'spotify', embed: `https://open.spotify.com/embed/${m[1]}/${m[2]}?utm_source=generator&theme=0`, h: m[1] === 'track' ? 152 : 352 };
  m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|music\.youtube\.com\/watch\?v=)([\w-]{11})/);
  if (m) return { kind: 'youtube', embed: `https://www.youtube-nocookie.com/embed/${m[1]}` };
  return { kind: 'link', embed: undefined };
}

function pickFiles(accept, multiple) {
  return new Promise((resolve) => {
    const inp = $('#file');
    inp.value = '';
    inp.accept = accept;
    inp.multiple = multiple;
    inp.onchange = () => resolve([...inp.files]);
    inp.click();
  });
}

async function addBlock(day, kind) {
  const push = (b) => {
    day.blocks.push(b);
    setDirty();
    renderBlocks(day);
    renderList();
    $('#blocks').lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#blocks').lastElementChild?.querySelector('input, textarea')?.focus({ preventScroll: true });
  };
  try {
    if (kind === 'text' || kind === 'quote') return push({ t: kind, text: '' });
    if (kind === 'voucher') return push({ t: 'voucher', text: '', note: '' });
    if (kind === 'song') return push({ t: 'song', url: '', caption: '', kind: 'link' });
    if (kind === 'link') return push({ t: 'link', url: '', text: '' });
    if (kind === 'rec') return recordVoice(day);
    if (kind === 'img') {
      const files = await pickFiles('image/*', true);
      for (const [n, f] of files.entries()) {
        loading(`Preparando foto ${n + 1} de ${files.length}…`);
        push(await imageBlock(f));
      }
    } else if (kind === 'audio') {
      const [f] = await pickFiles('audio/*,.m4a,.mp3,.ogg,.opus,.wav,.aac', false);
      if (f) push(await audioBlock(f, f.type || guessMime(f.name)));
    } else if (kind === 'memory') {
      let files = await pickFiles('image/*', true);
      if (!files.length) return;
      if (files.length < MEM_MIN) throw new Error(`Elige al menos ${MEM_MIN} fotos (hasta ${MEM_MAX}) para el juego de memoria.`);
      if (files.length > MEM_MAX) {
        toast(`Has elegido ${files.length}: el máximo es ${MEM_MAX}, he cogido las primeras.`, 5000);
        files = files.slice(0, MEM_MAX);
      }
      push({ t: 'memory', cards: await memoryCards(files), text: '' });
    } else if (kind === 'puzzle') {
      const [f] = await pickFiles('image/*', false);
      if (!f) return;
      loading('Preparando la foto del puzzle…');
      const { caption, t, ...ib } = await imageBlock(f);
      push({ t: 'puzzle', ...ib, pieces: 20, text: '' });
    } else if (kind === 'video') {
      const [f] = await pickFiles('video/*', false);
      if (!f) return;
      if (f.size > 45 * 1024 * 1024) throw new Error('El vídeo pesa demasiado (máximo unos 45 MB). Prueba con uno más corto.');
      loading('Preparando vídeo…');
      push(await videoBlock(f));
    }
  } catch (err) {
    toast(err.message || 'No he podido añadirlo.', 5000);
  } finally {
    loading(null);
  }
}

// ---------- juego de memoria ----------
const MEM_MIN = 3;
const MEM_MAX = 50;

function memoryLevels(n) {
  if (n <= 12) return [n];
  const rounds = Math.ceil(n / 10);
  return Array.from({ length: rounds }, (_, r) => Math.floor(n / rounds) + (r < n % rounds ? 1 : 0));
}

function memoryHint(n) {
  const lv = memoryLevels(n);
  const base = `${n} fotos → ${n * 2} cartas.`;
  if (lv.length === 1) return `${base} Tendrá que encontrar las parejas.`;
  const sizes = [...new Set(lv)].join(' o ');
  return `${base} Se juega en ${lv.length} niveles de ${sizes} parejas, uno detrás de otro.`;
}

async function memoryCards(files) {
  const cards = [];
  for (const [n, f] of files.entries()) {
    loading(`Preparando foto ${n + 1} de ${files.length}…`);
    let bmp;
    try {
      bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
    } catch {
      try {
        bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(f); });
      } catch {
        throw new Error(`No puedo abrir «${f.name}». Si es una foto HEIC, conviértela a JPG.`);
      }
    }
    const small = await toJpeg(bmp, 420, 0.8);
    bmp.close?.();
    cards.push({ _new: { src: small.bytes }, _url: URL.createObjectURL(small.blob) });
  }
  return cards;
}

function guessMime(name) {
  const ext = name.split('.').pop().toLowerCase();
  return { m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', webm: 'audio/webm' }[ext] || 'audio/mpeg';
}

async function toJpeg(bmp, max, q) {
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s);
  const h = Math.round(bmp.height * s);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
  return { blob, bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
}

async function imageBlock(file) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    try {
      bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    } catch {
      throw new Error(`No puedo abrir «${file.name}». Si es una foto HEIC, conviértela a JPG.`);
    }
  }
  const big = await toJpeg(bmp, 1600, 0.85);
  const small = await toJpeg(bmp, 500, 0.8);
  return { t: 'img', w: big.w, h: big.h, caption: '', _new: { src: big.bytes, thumb: small.bytes }, _url: URL.createObjectURL(big.blob) };
}

function mediaDuration(url, tag = 'audio') {
  return new Promise((res) => {
    const m = document.createElement(tag);
    m.preload = 'metadata';
    m.onloadedmetadata = () => res(Number.isFinite(m.duration) ? Math.round(m.duration) : 0);
    m.onerror = () => res(0);
    m.src = url;
    setTimeout(() => res(0), 5000);
  });
}

async function audioBlock(blob, mime) {
  if (blob.size > 25 * 1024 * 1024) throw new Error('El audio pesa demasiado (máximo 25 MB).');
  const url = URL.createObjectURL(blob);
  const dur = await mediaDuration(url);
  if (/ogg|opus|webm/.test(mime)) toast('Aviso: los audios .opus/.ogg de WhatsApp pueden no sonar en algunos iPhone. Si puedes, usa .m4a o .mp3, o graba la voz aquí.', 7000);
  return { t: 'audio', mime, dur, caption: '', _new: { src: new Uint8Array(await blob.arrayBuffer()) }, _url: url };
}

async function videoBlock(file) {
  const url = URL.createObjectURL(file);
  let poster;
  try {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.src = url;
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; setTimeout(rej, 8000); });
    v.currentTime = Math.min(0.5, (v.duration || 1) / 2);
    await new Promise((res) => { v.onseeked = res; setTimeout(res, 3000); });
    poster = (await toJpeg(v.videoWidth ? Object.assign(v, { width: v.videoWidth, height: v.videoHeight }) : v, 900, 0.8)).bytes;
  } catch { /* sin portada */ }
  return { t: 'video', mime: file.type || 'video/mp4', caption: '', _new: { src: new Uint8Array(await file.arrayBuffer()), ...(poster ? { poster } : {}) }, _url: url };
}

// Grabar una nota de voz directamente (m4a si el navegador lo permite: suena en todos los móviles)
async function recordVoice(day) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('Este navegador no permite grabar. Sube un audio en su lugar.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('No tengo permiso para usar el micrófono.');
    return;
  }
  const mime = ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const ui = document.createElement('div');
  ui.className = 'rec';
  ui.innerHTML = '<span class="dot"></span><span class="grow">Grabando… <span class="secs">0:00</span></span><button class="btn">Parar</button>';
  $('#blocks').append(ui);
  ui.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const t0 = Date.now();
  const timer = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    $('.secs', ui).textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
  rec.start();
  await new Promise((res) => { $('button', ui).onclick = res; });
  await new Promise((res) => { rec.onstop = res; rec.stop(); });
  clearInterval(timer);
  stream.getTracks().forEach((t) => t.stop());
  ui.remove();
  const type = (rec.mimeType || mime || 'audio/mp4').split(';')[0];
  const b = await audioBlock(new Blob(chunks, { type }), type);
  b.dur ||= Math.round((Date.now() - t0) / 1000);
  day.blocks.push(b);
  setDirty();
  renderBlocks(day);
  renderList();
}

// ------------------------------------------------------------------ mensajes de ella

async function readAll(dir) {
  const paths = (await state.gh.listDir(`${DATA}/${dir}`)).filter((p) => p.endsWith('.bin'));
  const out = await Promise.all(paths.map(async (p) => {
    try { return JSON.parse(dec.decode(await decrypt(await state.gh.readFile(p)))); } catch { return null; }
  }));
  return out.filter(Boolean);
}

async function loadReplies() {
  await Promise.all([
    readAll('r').then((out) => {
      out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      state.replies = out;
    }).catch((err) => console.error(err)),
    // Cuándo ha abierto cada puerta: nos quedamos con la primera vez
    readAll('o').then((out) => {
      const m = {};
      for (const o of out.flatMap((x) => x.opens || [])) {
        const cur = m[o.day];
        if (!cur || (o.at && (!cur.at || o.at < cur.at))) m[o.day] = { at: o.at };
      }
      state.opens = m;
    }).catch((err) => console.error(err)),
  ]);
  renderList();
  if (state.sel === 'replies' || typeof state.sel === 'number') renderDetail();
}

const whenFmt = new Intl.DateTimeFormat('es-ES', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
function replyItem(r) {
  const when = r.at ? whenFmt.format(new Date(r.at)) : '';
  return `<div class="reply-item"><div class="ri-main">${r.heart ? '<span class="ri-heart">❤️</span> Te ha mandado un corazón' : esc(r.text)}</div>
    <div class="ri-meta">Puerta ${r.day}${when ? ` · ${esc(when)}` : ''}</div></div>`;
}

// ------------------------------------------------------------------ cuándo abre cada puerta

const madridDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date(t));
const hourFmt = new Intl.DateTimeFormat('es-ES', { hour: 'numeric', minute: '2-digit', timeZone: 'Europe/Madrid' });
const dayFmt = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Madrid' });
const doorDate = (d) => `${state.pub.year}-12-${String(d).padStart(2, '0')}`;

function seenShort(d) {
  const o = state.opens?.[d];
  if (!state.opens) return 'ya abierta';
  if (!o) return '<span class="tag-unseen">sin abrir aún</span>';
  if (!o.at) return '👀 abierta';
  const same = madridDay(o.at) === doorDate(d);
  return `👀 ${same ? '' : `${new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: 'Europe/Madrid' }).format(new Date(o.at))}, `}${hourFmt.format(new Date(o.at))}`;
}

function seenLong(d) {
  const o = state.opens?.[d];
  const who = esc(state.data.to || 'Ella');
  if (!state.opens) return '👀 Comprobando si la ha abierto…';
  if (!o) return `🙈 ${who} todavía no la ha abierto.`;
  if (!o.at) return `👀 ${who} ya la ha abierto.`;
  const t = new Date(o.at);
  const today = madridDay(Date.now());
  const yest = madridDay(Date.now() - 864e5);
  const when = madridDay(t) === today ? 'hoy' : madridDay(t) === yest ? 'ayer' : `el ${dayFmt.format(t)}`;
  return `👀 ${who} la abrió ${when} a las ${hourFmt.format(t)}.`;
}

// ------------------------------------------------------------------ recordatorios para él

const VAPID_PUBLIC = 'BOLrubivcq_OKL4G1woxWju3kf0vq0pMfc7hRUgn-_TGXZZstd47MhfDDt4n5tRy1_YLWEY-tU4J_SvRmxeYXQM';
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushOn = () => !!store.get('ed-push') && typeof Notification !== 'undefined' && Notification.permission === 'granted';

function renderPush(box) {
  const on = pushOn();
  const needsInstall = isIOS && !isStandalone();
  box.innerHTML = `
    <div class="detail-head">
      <button class="btn back" data-act="back">←</button>
      <div class="grow"><p class="eyebrow">Para que no se te pase ningún día</p><h2>Recordatorios para ti</h2></div>
    </div>
    <div class="panel">
      <p style="margin-top:0">Cada noche, sobre las <strong>20:00</strong>, miro la puerta del día siguiente. Si está vacía, te llega a este móvil:</p>
      <div class="push-demo"><img src="../icon-192.png" alt=""><div><strong>⚠️ La puerta 9 aún no tiene nada</strong><span>Se abre esta noche a las 00:00 y todavía está vacía. Toca para rellenarla ✍️</span></div></div>
      <p class="muted" style="font-size:14px">Si la puerta ya tiene algo, no te molesto. Al tocar el aviso se abre el editor en esa puerta.</p>
      ${needsInstall ? `<div class="ios-steps"><strong>En el iPhone, primero:</strong><ol>
        <li>Toca <strong>Compartir</strong> (el cuadrado con la flecha ↑).</li>
        <li>Elige <strong>Añadir a pantalla de inicio</strong>.</li>
        <li>Abre el editor desde el icono nuevo y vuelve aquí.</li></ol></div>` : ''}
      <div class="push-actions">
        ${on ? '<span class="st ok" style="font-size:14px;padding:6px 12px">✓ Activados en este dispositivo</span><button class="btn" data-act="test">Probar aviso</button>'
          : `<button class="btn primary" data-act="enable" ${needsInstall ? 'disabled' : ''}>🔔 Activar en este dispositivo</button>`}
      </div>
    </div>`;
  $('[data-act=back]', box).onclick = back;
  const en = $('[data-act=enable]', box);
  if (en) en.onclick = () => enablePush(en);
  const test = $('[data-act=test]', box);
  if (test) test.onclick = () => showTest();
}

async function showTest(title = '🔔 Así te llegarán los recordatorios', body = 'Por la noche, solo si la puerta del día siguiente está vacía.') {
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification(title, { body, icon: '../icon-192.png', badge: '../icon-192.png', tag: 'editor' });
  } catch (err) {
    console.error(err);
    toast('No he podido mostrar el aviso de prueba.');
  }
}

async function enablePush(btn) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
    toast('Este navegador no permite avisos. Prueba desde Chrome, o en el iPhone desde el icono de la pantalla de inicio.', 5000);
    return;
  }
  btn.disabled = true;
  loading('Activando avisos…');
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Sin permiso no puedo avisarte. Puedes darlo en los ajustes del navegador.', 5000); return; }
    const reg = await navigator.serviceWorker.register('../sw.js');
    await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(VAPID_PUBLIC.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const id = store.get('ed-push') || randName().replace('.bin', '');
    await state.gh.commit({ [`push/admin/${id}.bin`]: await encrypt(enc.encode(JSON.stringify(sub))) }, 'Activar recordatorios del editor');
    store.set('ed-push', id);
    toast('🔔 ¡Listo! Te avisaré si alguna noche falta la puerta del día siguiente', 4500);
    showTest('🔔 Recordatorios activados', 'Así te avisaré por la noche si la puerta de mañana está vacía.');
  } catch (err) {
    console.error(err);
    toast('No he podido activar los avisos. Inténtalo otra vez en un rato.', 5000);
  } finally {
    loading(null);
    btn.disabled = false;
    renderList();
    if (state.sel === 'avisos') renderDetail();
  }
}

function renderReplies(box) {
  const list = state.replies || [];
  store.set('ed-replies-seen', String(list.length));
  box.innerHTML = `
    <div class="detail-head">
      <button class="btn back" data-act="back">←</button>
      <div class="grow"><p class="eyebrow">Buzón</p><h2>Mensajes de ${esc(state.data.to || 'ella')}</h2></div>
      <button class="btn" data-act="reload">↻ Actualizar</button>
    </div>
    <div class="panel replies-panel">${list.length ? list.map(replyItem).join('') : '<p class="muted" style="margin:0">Todavía no te ha respondido. Cuando lo haga desde una puerta, aparecerá aquí.</p>'}</div>`;
  $('[data-act=back]', box).onclick = back;
  $('[data-act=reload]', box).onclick = () => { loading('Buscando mensajes…'); loadReplies().finally(() => loading(null)); };
  renderListSoon();
}

// ------------------------------------------------------------------ publicar

function updateHtml(html, to, from) {
  const attr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const title = to ? `Para ${to} ❤️` : 'Un regalo para ti 🎁';
  const desc = from ? `${from} te ha hecho un calendario. Ábrelo cada mañana 🎁` : 'Ábrelo cada mañana 🎁';
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${attr(title)}</title>`)
    .replace(/(<meta property="og:title" content=")[^"]*/, `$1${attr(title)}`)
    .replace(/(<meta property="og:description" content=")[^"]*/, `$1${attr(desc)}`)
    .replace(/(<meta name="description" content=")[^"]*/, `$1${attr(desc)}`);
}

async function publish() {
  const btn = $('#publish');
  btn.disabled = true;
  loading('Cifrando…');
  try {
    const files = {};
    const out = { ...state.data, days: {} };
    const pendingDone = [];
    for (let d = 1; d <= DAYS(); d++) {
      const day = state.data.days[d];
      if (!day || (!day.blocks.length && !day.title)) continue;
      const blocks = [];
      for (const b of day.blocks) {
        const { _new, _url, ...clean } = b;
        if (b.t === 'song') Object.assign(clean, songEmbed(b.url || ''));
        if (_new) {
          for (const [k, bytes] of Object.entries(_new)) {
            const name = randName();
            files[`${DATA}/m/${name}`] = await encrypt(bytes);
            clean[k] = `m/${name}`;
          }
          pendingDone.push([b, clean]);
        }
        if (b.t === 'memory') {
          clean.cards = [];
          for (const c of b.cards || []) {
            const { _new: cn, _url: cu, ...cc } = c;
            if (cn) {
              const name = randName();
              files[`${DATA}/m/${name}`] = await encrypt(cn.src);
              cc.src = `m/${name}`;
              pendingDone.push([c, cc]);
            }
            clean.cards.push(cc);
          }
        }
        if (b.t === 'img' && !b.scratch) delete clean.scratch;
        blocks.push(clean);
      }
      const gate = day.gate?.q?.trim() && day.gate?.a?.trim() ? { q: day.gate.q.trim(), a: day.gate.a.trim(), hint: (day.gate.hint || '').trim() } : null;
      out.days[d] = { title: day.title || '', blocks, ...(gate ? { gate } : {}) };
    }
    files[`${DATA}/contenido.bin`] = await encrypt(enc.encode(JSON.stringify(out)));
    const pub = { ...state.pub, to: state.data.to || '', from: state.data.from || '', hint: state.hint || '' };
    if (state.gh.owner) pub.repo = { owner: state.gh.owner, repo: state.gh.repo, branch: state.gh.branch };
    files[`${DATA}/publico.json`] = enc.encode(JSON.stringify(pub, null, 2) + '\n');

    // Borrar medios que ya no se usan
    const used = new Set();
    for (const day of Object.values(out.days)) {
      for (const b of day.blocks) {
        for (const k of ['src', 'thumb', 'poster']) if (b[k]) used.add(`${DATA}/${b[k]}`);
        for (const c of b.cards || []) if (c.src) used.add(`${DATA}/${c.src}`);
      }
    }
    for (const p of await state.gh.listDir(`${DATA}/m`)) if (!used.has(p) && !(p in files)) files[p] = null;

    // Título y vista previa de WhatsApp si cambian los nombres
    if (`${pub.to}|${pub.from}` !== state.origNames) {
      const html = dec.decode(await state.gh.readFile('docs/index.html'));
      files['docs/index.html'] = enc.encode(updateHtml(html, pub.to, pub.from));
    }

    loading('Subiendo…');
    await state.gh.commit(files, 'Actualizar calendario desde el editor', (i, n) => loading(`Subiendo ${i} de ${n}…`));

    // Lo nuevo ya está publicado: se queda como medio normal
    for (const [b, clean] of pendingDone) {
      delete b._new;
      for (const k of ['src', 'thumb', 'poster']) if (clean[k]) b[k] = clean[k];
      if (b._url) state.urls.set(b.thumb || b.src, Promise.resolve(b._url));
      delete b._url;
    }
    state.pub = pub;
    state.origNames = `${pub.to}|${pub.from}`;
    setDirty(false);
    toast('¡Publicado! En 1 o 2 minutos lo verá ella ❤️', 4500);
  } catch (err) {
    console.error(err);
    btn.disabled = false;
    toast(err.status === 409 || err.status === 422
      ? 'Ha habido un cambio a la vez desde otro sitio. Vuelve a pulsar «Publicar».'
      : `No se ha podido publicar (${err.message}). Inténtalo otra vez.`, 6000);
  } finally {
    loading(null);
  }
}

// ------------------------------------------------------------------ arranque

$('#login-form').onsubmit = login;
$('#logout').onclick = logout;
$('#publish').onclick = publish;
addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });

(function init() {
  const repo = { ...DEFAULT_REPO, ...JSON.parse(store.get('ed-repo') || '{}') };
  $('#l-owner').value = repo.owner;
  $('#l-repo').value = repo.repo;
  $('#l-branch').value = repo.branch;
  if (store.get('ed-key')) {
    login();
  } else {
    loading(null);
    $('#login').hidden = false;
    $('#l-pw').focus();
  }
})();
