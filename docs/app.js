// Calendario de Adviento cifrado.
// - data/publico.json: sal, pista y año (lo único legible sin contraseña)
// - data/contenido.bin y data/m/*.bin: AES-256-GCM, IV(12) | datos | tag

const $ = (s, el = document) => el.querySelector(s);
const enc = new TextEncoder();
const LS_OPENED = 'adv-opened';

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* modo privado */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* */ } },
};

const state = {
  pub: null,
  key: null,
  data: null,
  offset: 0,          // ms a sumar al reloj del móvil (hora del servidor)
  unlocked: -1,
  opened: new Set(JSON.parse(store.get(LS_OPENED) || '[]')),
  media: new Map(),   // ruta → Promise<objectURL>
  current: 0,
};

const ICON = {
  lock: '<svg class="lock-ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 10V8a5 5 0 0 1 10 0v2h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm2 0h6V8a3 3 0 0 0-6 0z"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.7 4.5c2.1 0 3.6 1.1 5.3 3 1.7-1.9 3.2-3 5.3-3 3.7 0 5.8 3.8 4.3 7.2C19.5 16.4 12 21 12 21z"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13a1 1 0 0 0 1.5.9l10.4-6.5a1 1 0 0 0 0-1.8L9.5 4.6A1 1 0 0 0 8 5.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  tree: `<svg viewBox="0 0 64 64" aria-hidden="true">
    <path d="M32 6l3 6.5 7 .8-5.2 4.8 1.4 7-6.2-3.6-6.2 3.6 1.4-7L22 13.3l7-.8z" fill="#f0cf85"/>
    <path d="M32 20L18 38h8L14 52h36L38 38h8z" fill="#2f6b4f" stroke="#f0cf85" stroke-width="1.5" stroke-linejoin="round"/>
    <rect x="28" y="52" width="8" height="7" rx="1" fill="#8a5a2b"/>
    <circle cx="27" cy="34" r="2" fill="#bf3048"/><circle cx="37" cy="44" r="2" fill="#f0cf85"/><circle cx="24" cy="47" r="2" fill="#f0cf85"/><circle cx="36" cy="31" r="1.6" fill="#f6ead5"/>
  </svg>`,
};

// Orden de las puertas en la cuadrícula (la 24 ocupa el centro, 2×2).
const LAYOUT = [5, 12, 1, 18, 9, 21, 14, 3, 16, 7, 2, 20, 11, 6, 'tree', 13, 19, 4, 22, 8, 15, 23, 10, 17];

// ---------------------------------------------------------------- utilidades

const normalize = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');
const b64 = {
  to: (u8) => btoa(String.fromCharCode(...u8)),
  from: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');

function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), ms);
}

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

// ---------------------------------------------------------------- cifrado

async function deriveKey(password) {
  const { salt, iter } = state.pub;
  const base = await crypto.subtle.importKey('raw', enc.encode(normalize(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64.from(salt), iterations: iter }, base, 256);
  return new Uint8Array(bits);
}

async function decrypt(buf, key = state.key) {
  const u8 = new Uint8Array(buf);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8.subarray(0, 12) }, key, u8.subarray(12));
}

async function fetchBin(path) {
  // contenido.bin cambia cuando se edita; los medios tienen nombre único y se pueden cachear
  const r = await fetch(`data/${path}`, path.startsWith('m/') ? {} : { cache: 'no-cache' });
  if (!r.ok) throw new Error(`HTTP ${r.status} en ${path}`);
  return r.arrayBuffer();
}

async function tryUnlock(raw) {
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const plain = await decrypt(await fetchBin('contenido.bin'), key); // lanza si la clave no es correcta
  state.key = key;
  state.data = JSON.parse(new TextDecoder().decode(plain));
}

function media(path, mime) {
  if (!state.media.has(path)) {
    state.media.set(path, fetchBin(path).then(decrypt).then((buf) => URL.createObjectURL(new Blob([buf], { type: mime }))));
  }
  return state.media.get(path);
}

// ---------------------------------------------------------------- tiempo

const params = new URLSearchParams(location.search);
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
// Vista previa desde el editor (solo en el dispositivo donde se ha entrado al editor)
const preview = store.get('adv-editor') && +params.get('ver') ? +params.get('ver') : 0;

async function syncClock() {
  // Para que cambiar la hora del móvil no sirva para adelantarse 😉
  if (isLocal && params.get('simular')) {
    state.offset = Date.parse(params.get('simular')) - Date.now();
    return;
  }
  try {
    const r = await fetch(`./?t=${Date.now()}`, { method: 'HEAD', cache: 'no-store' });
    const d = Date.parse(r.headers.get('date'));
    if (!Number.isNaN(d)) state.offset = d - Date.now();
  } catch { /* sin conexión: usamos la hora del móvil */ }
}

let zoneFmt;
function nowParts() {
  zoneFmt ??= new Intl.DateTimeFormat('en-GB', {
    timeZone: state.pub.tz, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  });
  const p = Object.fromEntries(zoneFmt.formatToParts(Date.now() + state.offset).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

function unlockedCount(z) {
  const Y = state.pub.year;
  if (z.y < Y || (z.y === Y && z.mo < 12)) return 0;
  if (z.y === Y) return Math.min(z.d, state.pub.days);
  return state.pub.days;
}

function secondsUntil(z, y, mo, d) {
  return (Date.UTC(y, mo - 1, d) - Date.UTC(z.y, z.mo - 1, z.d, z.h, z.mi, z.s)) / 1000;
}

function fmtCountdown(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return (d ? `${d} ${d === 1 ? 'día' : 'días'} ` : '') + `${pad(h)}:${pad(m)}:${pad(s)}`;
}

const dateLabel = (day) => new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
  .format(Date.UTC(state.pub.year, 11, day));

// ---------------------------------------------------------------- calendario

function renderGrid() {
  const grid = $('#grid');
  grid.innerHTML = '';
  const big = document.createElement('button');
  big.className = 'door big';
  big.dataset.day = '24';
  big.innerHTML = '<span class="label">El gran día</span><span class="num">24</span>';
  grid.append(big);

  for (const item of LAYOUT) {
    if (item === 'tree') {
      const o = document.createElement('div');
      o.className = 'ornament';
      o.innerHTML = ICON.tree;
      grid.append(o);
      continue;
    }
    const b = document.createElement('button');
    b.className = `door wrap-${(item * 3 + Math.floor(item / 4)) % 4}`;
    b.dataset.day = item;
    b.innerHTML = `<span class="num">${item}</span>`;
    grid.append(b);
  }
  grid.onclick = (e) => {
    const door = e.target.closest('.door');
    if (door) onDoor(door, +door.dataset.day);
  };
  refreshDoors();
}

function firstImage(day) {
  const d = state.data.days[day];
  if (!d || (d.gate && !isSolved(day))) return null; // no destripar una puerta con pregunta
  const b = (d.blocks || []).find((x, j) => (x.t === 'img' && !(x.scratch && !isScratched(day, j))) || x.t === 'video');
  return b && (b.thumb || b.poster);
}

function refreshDoors() {
  const n = state.unlocked;
  for (const door of document.querySelectorAll('.door')) {
    const day = +door.dataset.day;
    const isOpen = state.opened.has(day) && day <= n;
    const locked = day > n;
    door.classList.toggle('locked', locked);
    door.classList.toggle('opened', isOpen);
    door.classList.toggle('today', day === n && !isOpen && state.pub.days >= n);
    door.classList.toggle('pending', !locked && !isOpen && day !== n);
    door.setAttribute('aria-label', `Puerta ${day}${locked ? ', cerrada con candado' : isOpen ? ', ya abierta' : ', lista para abrir'}`);

    door.querySelector('.lock-ic')?.remove();
    door.querySelector('.badge')?.remove();
    door.querySelector('.peek')?.remove();
    door.querySelector('.heart')?.remove();
    if (locked) door.insertAdjacentHTML('afterbegin', ICON.lock);
    else if (day === n && !isOpen) door.insertAdjacentHTML('afterbegin', '<span class="badge">HOY</span>');
    if (isOpen) {
      const thumb = firstImage(day);
      if (thumb) {
        const img = new Image();
        img.className = 'peek';
        img.alt = '';
        door.prepend(img);
        media(thumb, 'image/jpeg').then((u) => { img.src = u; img.onload = () => img.classList.add('ready'); }).catch(() => {});
      } else {
        door.insertAdjacentHTML('afterbegin', `<span class="heart">${ICON.heart}</span>`);
      }
    }
  }
  const opened = [...state.opened].filter((d) => d <= n).length;
  $('#progress').textContent = n ? `Has abierto ${opened} de ${state.pub.days} puertas` : '';
  $('#album-foot').hidden = n < state.pub.days && !preview;
}

function tick() {
  const z = nowParts();
  const n = unlockedCount(z);
  if (n !== state.unlocked) {
    const first = state.unlocked === -1;
    state.unlocked = n;
    refreshDoors();
    if (!first && n > 0) toast(`¡Se acaba de abrir la puerta ${n}! 🎁`);
  }
  const st = $('#status');
  const Y = state.pub.year;
  if (n === 0) {
    st.innerHTML = `La primera puerta se abre en <strong>${fmtCountdown(secondsUntil(z, Y, 12, 1))}</strong>`;
  } else if (n < state.pub.days) {
    if (!state.opened.has(n)) st.innerHTML = `✨ Hoy toca la <strong>puerta ${n}</strong>. ¡Búscala!`;
    else st.innerHTML = `Próxima puerta en <strong>${fmtCountdown(secondsUntil(z, z.y, z.mo, z.d + 1))}</strong>`;
  } else {
    st.innerHTML = state.opened.has(state.pub.days)
      ? '❤️ <strong>¡Feliz Navidad!</strong> Ya están todas abiertas'
      : '🎄 Hoy es <strong>el gran día</strong>. Abre la puerta 24';
  }
}

function onDoor(door, day) {
  if (day > state.unlocked) {
    door.classList.remove('wiggle');
    void door.offsetWidth;
    door.classList.add('wiggle');
    const z = nowParts();
    const Y = state.pub.year;
    const secs = secondsUntil(z, Y, 12, day);
    const days = Math.ceil(secs / 86400);
    toast(days <= 1
      ? `Paciencia… la puerta ${day} se abre esta noche a las 00:00 🔒`
      : `La puerta ${day} se abre el ${day} de diciembre. Faltan ${days} días 🔒`);
    return;
  }
  const first = !state.opened.has(day);
  if (first) {
    door.classList.add('opening');
    sparkle(door);
    setTimeout(() => {
      door.classList.remove('opening');
      markOpened(day);
      openSheet(day, true);
    }, 520);
  } else {
    openSheet(day);
  }
}

function markOpened(day) {
  if (!state.opened.has(day)) reportOpens([day], new Date(Date.now() + state.offset).toISOString());
  state.opened.add(day);
  store.set(LS_OPENED, JSON.stringify([...state.opened]));
  refreshDoors();
  tick();
}

// ---------------------------------------------------------------- hoja de contenido

const sheet = $('#sheet');
const body = $('#sheet-body');

function openSheet(day, celebrate = false) {
  state.current = day;
  stopAudio();
  const d = state.data.days[day];
  const is24 = day === state.pub.days;
  body.innerHTML = `
    <header class="s-head">
      <div class="s-num ${is24 ? 'gold' : ''}">${day}</div>
      <div>
        <p class="s-date">${esc(dateLabel(day))}</p>
        <h2 class="s-title" id="sheet-title">${esc(d?.title || (is24 ? 'El gran día' : `Puerta ${day}`))}</h2>
      </div>
    </header>`;
  const gated = d?.gate && !isSolved(day);
  if (gated) {
    body.append(renderGate(day, d.gate));
  } else if (!d || !d.blocks.length) {
    body.insertAdjacentHTML('beforeend', `<p class="empty-day">${esc(state.data.empty)}</p>`);
  } else {
    d.blocks.forEach((b, i) => body.append(renderBlock(b, i)));
  }
  if (is24 && !gated) body.append(renderFinale());
  if (!gated && !preview && d?.blocks?.length) body.append(renderReply(day));

  const prev = day - 1;
  const next = day + 1;
  const pb = $('#prev-day');
  const nb = $('#next-day');
  pb.disabled = prev < 1;
  pb.textContent = `← Puerta ${prev}`;
  pb.onclick = () => openSheet(prev);
  nb.disabled = next > state.unlocked;
  nb.textContent = `Puerta ${next} →`;
  nb.onclick = () => {
    if (!state.opened.has(next)) markOpened(next);
    openSheet(next);
  };

  if (sheet.hidden) {
    sheet.hidden = false;
    document.body.classList.add('no-scroll');
    history.pushState({ sheet: true }, '', `#puerta-${day}`);
  } else {
    history.replaceState({ sheet: true }, '', `#puerta-${day}`);
  }
  const st = $('.s-title', body);
  if (st && /\p{L}/u.test(st.textContent) && st.textContent === st.textContent.toLocaleUpperCase('es')) st.classList.add('caps');
  $('.sheet-panel').scrollTop = 0;
  if (celebrate && is24) confetti(320);
  else if (celebrate) confetti(70);
}

function closeSheet(fromHistory = false) {
  if (sheet.hidden) return;
  stopAudio();
  for (const v of body.querySelectorAll('video')) v.pause();
  sheet.hidden = true;
  document.body.classList.remove('no-scroll');
  body.innerHTML = '';
  if (!fromHistory && history.state?.sheet) history.back();
}

sheet.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
addEventListener('popstate', () => { closeLightbox(); closeSheet(true); });
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('#lightbox').hidden) closeLightbox();
  else closeSheet();
});

function renderBlock(b, i) {
  const el = document.createElement('div');
  el.className = 'blk';
  switch (b.t) {
    case 'text':
      el.classList.add('blk-text');
      el.textContent = b.text;
      break;
    case 'img': {
      const fig = document.createElement('figure');
      fig.className = 'polaroid';
      fig.style.setProperty('--tilt', `${i % 2 ? 1.3 : -1.2}deg`);
      fig.innerHTML = `<div class="ph" style="aspect-ratio:${b.w}/${b.h}"><img alt="${esc(b.caption || 'Foto')}"></div>`
        + (b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : '');
      const img = $('img', fig);
      media(b.src, 'image/jpeg').then((u) => {
        img.src = u;
        img.onload = () => { img.classList.add('ready'); $('.ph', fig).style.animation = 'none'; };
      });
      img.onclick = () => openLightbox(img.src);
      el.append(fig);
      if (b.scratch && !isScratched(state.current, i)) addScratch($('.ph', fig), state.current, i);
      break;
    }
    case 'memory':
      el.append(memoryGame(b, state.current, i));
      break;
    case 'puzzle':
      el.append(puzzleGame(b, state.current, i));
      break;
    case 'video': {
      const fig = document.createElement('figure');
      fig.className = 'polaroid';
      fig.innerHTML = `<video controls playsinline preload="metadata"></video>${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ''}`;
      const v = $('video', fig);
      if (b.poster) media(b.poster, 'image/jpeg').then((u) => { v.poster = u; }).catch(() => {});
      media(b.src, b.mime).then((u) => { v.src = u; });
      el.append(fig);
      break;
    }
    case 'audio':
      el.append(audioPlayer(b));
      break;
    case 'song':
      el.classList.add('song', 'with-vinyl');
      el.innerHTML = `<div class="vinyl-card"><div class="vinyl"></div><h4>${esc(b.caption || 'Nuestra canción')}</h4></div>`;
      if (b.kind === 'spotify') {
        el.insertAdjacentHTML('beforeend', `<iframe src="${esc(b.embed)}" height="${b.h}" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" title="Canción"></iframe>`);
      } else if (b.kind === 'youtube') {
        el.insertAdjacentHTML('beforeend', `<div class="yt"><iframe src="${esc(b.embed)}" loading="lazy" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen title="Canción"></iframe></div>`);
      } else {
        el.insertAdjacentHTML('beforeend', `<a class="link-btn" href="${esc(b.url)}" target="_blank" rel="noopener">♫ Escuchar canción</a>`);
      }
      break;
    case 'quote':
      el.className = 'quote';
      el.textContent = `«${b.text}»`;
      break;
    case 'voucher':
      el.className = 'voucher';
      el.innerHTML = `<span class="stamp">¡PROMETIDO!</span><div class="v-label">Vale por</div><div class="v-text">${esc(b.text)}</div>`
        + `<div class="v-note">${esc(b.note || `Canjeable cuando tú quieras · ${state.data.from || ''}`)}</div>`;
      break;
    case 'link':
      el.innerHTML = `<a class="link-btn" href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.text)} ↗</a>`;
      break;
  }
  return el;
}

// Reproductor de notas de voz con forma de onda
let activeAudio = null;
function stopAudio() {
  if (activeAudio) { activeAudio.pause(); activeAudio = null; }
}

function audioPlayer(b) {
  const wrap = document.createElement('div');
  wrap.className = 'audio';
  const N = 38;
  let seed = [...b.src].reduce((a, c) => a + c.charCodeAt(0), 0);
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const bars = Array.from({ length: N }, (_, i) => `<i style="height:${Math.round(18 + 82 * Math.abs(Math.sin(i * 0.55)) * (0.4 + rnd() * 0.6))}%"></i>`).join('');
  const total = b.dur ? `${Math.floor(b.dur / 60)}:${pad(b.dur % 60)}` : '';
  wrap.innerHTML = `<button class="play" aria-label="Reproducir">${ICON.play}</button>
    <div class="a-main"><div class="wave">${bars}</div>
    <div class="a-meta"><span class="cap">${esc(b.caption || (state.data.from ? `Nota de voz de ${state.data.from}` : 'Nota de voz'))}</span><span class="time">0:00${total ? ` / ${total}` : ''}</span></div></div>`;
  const audio = new Audio();
  audio.preload = 'auto';
  const btn = $('.play', wrap);
  const time = $('.time', wrap);
  const ticks = [...wrap.querySelectorAll('.wave i')];
  let ready = null;
  const load = () => (ready ??= media(b.src, b.mime).then((u) => { audio.src = u; }));

  const paint = () => {
    const p = audio.duration ? audio.currentTime / audio.duration : 0;
    ticks.forEach((t, i) => t.classList.toggle('on', i / N < p));
    const c = Math.floor(audio.currentTime);
    time.textContent = `${Math.floor(c / 60)}:${pad(c % 60)}${total ? ` / ${total}` : ''}`;
  };
  audio.ontimeupdate = paint;
  audio.onplay = () => { btn.innerHTML = ICON.pause; btn.setAttribute('aria-label', 'Pausar'); };
  audio.onpause = audio.onended = () => { btn.innerHTML = ICON.play; btn.setAttribute('aria-label', 'Reproducir'); };

  btn.onclick = async () => {
    if (!audio.paused) { audio.pause(); return; }
    if (activeAudio && activeAudio !== audio) activeAudio.pause();
    wrap.setAttribute('aria-busy', 'true');
    await load();
    wrap.removeAttribute('aria-busy');
    activeAudio = audio;
    audio.play();
  };
  $('.wave', wrap).onclick = async (e) => {
    await load();
    const r = e.currentTarget.getBoundingClientRect();
    const seek = () => { audio.currentTime = ((e.clientX - r.left) / r.width) * audio.duration; paint(); };
    if (audio.duration) seek(); else audio.addEventListener('loadedmetadata', seek, { once: true });
  };
  load();
  return wrap;
}

function renderFinale() {
  const f = document.createElement('section');
  f.className = 'finale';
  const items = [];
  const vouchers = [];
  for (let d = 1; d <= state.pub.days; d++) {
    for (const b of state.data.days[d]?.blocks || []) {
      if ((b.t === 'img' || b.t === 'video') && !items.some((x) => x.day === d)) items.push({ day: d, thumb: b.thumb || b.poster });
      if (b.t === 'voucher') vouchers.push(b.text);
    }
    if (!items.some((x) => x.day === d) && state.data.days[d]?.title) items.push({ day: d, title: state.data.days[d].title });
  }
  f.innerHTML = `<h3>Nuestro <em>diciembre</em></h3>
    <p class="f-sub">${state.pub.days} puertas, ${state.pub.days} recuerdos</p>
    ${state.data.finale ? `<p class="f-text">${esc(state.data.finale)}</p>` : ''}
    <div class="recap"></div>
    ${vouchers.length ? `<div class="vouchers-mini">${vouchers.map((v) => `<span>🎟️ ${esc(v)}</span>`).join('')}</div>` : ''}
    <button class="btn-gold album-btn" type="button">📖 Nuestro álbum: guardar como PDF</button>`;
  $('.album-btn', f).onclick = openAlbum;
  const recap = $('.recap', f);
  for (const it of items) {
    const btn = document.createElement('button');
    btn.setAttribute('aria-label', `Ir a la puerta ${it.day}`);
    if (it.thumb) {
      btn.innerHTML = `<img alt=""><span>${it.day}</span>`;
      media(it.thumb, 'image/jpeg').then((u) => { $('img', btn).src = u; });
    } else {
      btn.innerHTML = `<div class="r-text">${esc(it.title)}</div><span>${it.day}</span>`;
    }
    btn.onclick = () => openSheet(it.day);
    recap.append(btn);
  }
  return f;
}

// ---------------------------------------------------------------- visor de fotos

function openLightbox(src) {
  const lb = $('#lightbox');
  $('img', lb).src = src;
  lb.hidden = false;
}
function closeLightbox() { $('#lightbox').hidden = true; }
$('#lightbox').onclick = closeLightbox;

// ---------------------------------------------------------------- efectos

function sparkle(el) {
  const r = el.getBoundingClientRect();
  confetti(24, { x: (r.left + r.width / 2) / innerWidth, y: (r.top + r.height / 2) / innerHeight, spread: 0.6, small: true });
}

function confetti(count, { x = 0.5, y = -0.05, spread = 1, small = false } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = $('#confetti');
  const ctx = cv.getContext('2d');
  const dpr = Math.min(devicePixelRatio || 1, 2);
  cv.width = innerWidth * dpr;
  cv.height = innerHeight * dpr;
  ctx.scale(dpr, dpr);
  const colors = ['#f0cf85', '#d9a84e', '#bf3048', '#f6ead5', '#2f6b4f', '#fbe7b6'];
  const parts = Array.from({ length: count }, () => ({
    x: x * innerWidth + (Math.random() - 0.5) * (small ? 20 : innerWidth * spread),
    y: y * innerHeight,
    vx: (Math.random() - 0.5) * (small ? 7 : 4),
    vy: small ? -Math.random() * 7 - 2 : Math.random() * 3 + 2,
    s: small ? Math.random() * 4 + 3 : Math.random() * 6 + 5,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.3,
    c: colors[(Math.random() * colors.length) | 0],
    round: Math.random() < 0.3,
  }));
  const start = performance.now();
  const life = small ? 1100 : 4200;
  (function frame(t) {
    const k = (t - start) / life;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) {
      p.vy += small ? 0.25 : 0.05;
      p.vx *= 0.99;
      p.x += p.vx + (small ? 0 : Math.sin((t / 400) + p.r) * 0.6);
      p.y += p.vy;
      p.r += p.vr;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - k * k);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.s / 2, 0, Math.PI * 2); ctx.fill(); } else ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    }
    if (k < 1) requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, innerWidth, innerHeight);
  })(start);
}

function snow() {
  const box = $('#snow');
  for (let i = 0; i < 28; i++) {
    const f = document.createElement('i');
    const s = Math.random() * 3.5 + 1.5;
    f.style.cssText = `left:${Math.random() * 100}%;--s:${s}px;--o:${(Math.random() * 0.35 + 0.15).toFixed(2)};`
      + `--d:${(Math.random() * 12 + 12).toFixed(1)}s;--delay:-${(Math.random() * 24).toFixed(1)}s;--drift:${Math.round(Math.random() * 60 - 30)}px`;
    box.append(f);
  }
}

// ---------------------------------------------------------------- arranque

function enterCalendar() {
  const d = state.data;
  $('#to-name').textContent = d.to || '';
  $('#intro').textContent = d.intro || '';
  $('#eyebrow').textContent = `Calendario de Adviento · ${state.pub.year}`;
  $('#signature').textContent = d.from ? `Con todo mi cariño, ${d.from}` : '';
  if (d.from) { $('#made-by').textContent = `Hecho por ${d.from} ♥`; $('#made-by').hidden = false; }
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  $('#install-tip').hidden = !!standalone;
  show('home');
  renderGrid();
  tick();
  setInterval(tick, 1000);
  addEventListener('visibilitychange', () => { if (!document.hidden) syncClock().then(tick); });
  setupNotifications();
  $('#album-foot').onclick = openAlbum;
  if (preview) {
    $('#eyebrow').textContent = 'Vista previa del editor';
    openSheet(preview);
    return;
  }
  const m = location.hash.match(/^#puerta-(\d+)$/);
  if (m && +m[1] <= state.unlocked) {
    history.replaceState(null, '', location.pathname + location.search);
    if (!state.opened.has(+m[1])) markOpened(+m[1]);
    openSheet(+m[1]);
  }
  // Puertas que abrió antes de que existiera el registro (sin hora)
  reportOpens([...state.opened].filter((d) => d <= state.unlocked), null);
}

async function main() {
  snow();
  if (isLocal && params.has('reset')) { store.del(LS_OPENED); state.opened.clear(); }
  try {
    const [pub] = await Promise.all([fetch('data/publico.json', { cache: 'no-cache' }).then((r) => r.json()), syncClock()]);
    state.pub = pub;
  } catch {
    $('#loading').innerHTML = '<p>No se ha podido cargar. Revisa la conexión y vuelve a intentarlo.</p>';
    return;
  }
  const keyName = `adv-key-${state.pub.salt}`;
  const saved = store.get(keyName);
  let unlocked = false;
  if (saved) {
    try {
      await tryUnlock(b64.from(saved));
      unlocked = true;
    } catch { store.del(keyName); }
  }

  // Pantalla de bienvenida «Para X · Y te ha hecho un calendario · ÁBRELO».
  // Con la contraseña ya guardada, se muestra una vez al día (sin pedir nada).
  const z = nowParts();
  const todayKey = `${z.y}-${z.mo}-${z.d}`;
  if (unlocked && (preview || store.get('adv-splash') === todayKey || (isLocal && params.has('directo')))) return enterCalendar();

  if (state.pub.to) $('#lock-to').textContent = state.pub.to;
  if (state.pub.from) $('#lock-from').textContent = `${state.pub.from} te ha hecho un calendario`;
  const pw = $('#pw');
  pw.hidden = unlocked;
  if (!unlocked && state.pub.hint) { $('#lock-hint').textContent = state.pub.hint; $('#lock-hint').hidden = false; }
  show('lock');
  const form = $('#lock-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button', form);
    if (unlocked) {
      store.set('adv-splash', todayKey);
      confetti(90);
      return enterCalendar();
    }
    if (!pw.value.trim()) { pw.focus(); return; }
    btn.disabled = true;
    btn.textContent = 'ABRIENDO…';
    $('#lock-error').textContent = '';
    try {
      const raw = await deriveKey(pw.value);
      await tryUnlock(raw);
      store.set(keyName, b64.to(raw));
      store.set('adv-splash', todayKey);
      confetti(120);
      enterCalendar();
    } catch {
      $('#lock-error').textContent = 'Esa no es… ¡prueba otra vez! 😉';
      $('.lock-card').classList.remove('shake');
      void $('.lock-card').offsetWidth;
      $('.lock-card').classList.add('shake');
    } finally {
      btn.disabled = false;
      btn.textContent = 'ÁBRELO';
    }
  };
  if (!unlocked) pw.focus();
}

// ================================================================ novedades

// ---------- escribir en GitHub desde su móvil (respuestas y avisos) ----------
// La clave de GitHub está guardada cifrada con la palabra secreta en data/editor.bin.
const REPO = { owner: 'coqueferrer-cpu', repo: 'testeos', branch: 'claude/daily-gift-app-s5r33h' };
let ghToken = null;

function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function encryptBytes(u8) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, state.key, u8));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

async function ghPut(path, bytes, message) {
  if (isLocal && params.has('simular')) { // pruebas locales: no se envía nada
    (window.__ghPuts ??= []).push({ path, bytes: toB64(bytes) });
    return;
  }
  ghToken ??= new TextDecoder().decode(await decrypt(await fetchBin('editor.bin')));
  const r = { ...REPO, ...(state.pub.repo || {}) };
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://api.github.com/repos/${r.owner}/${r.repo}/contents/${path}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, content: toB64(bytes), branch: r.branch }),
    });
    if (res.ok) return;
    // 409: otro cambio a la vez en el repositorio → reintentar en un momento
    if (res.status !== 409 || attempt >= 3) throw new Error(`GitHub ${res.status}`);
    await new Promise((ok) => setTimeout(ok, 1500 * attempt));
  }
}

// ---------- que él sepa cuándo abre cada puerta ----------
// Cada apertura se guarda cifrada en data/o/. No se registra en la vista previa
// ni en los dispositivos donde se ha entrado al editor (los suyos).
async function reportOpens(days, at) {
  if (preview || store.get('adv-editor')) return;
  const sent = new Set(jsonStore('adv-open-sent', []));
  const fresh = [...new Set(days)].filter((d) => !sent.has(d)).sort((a, b) => a - b);
  if (!fresh.length) return;
  fresh.forEach((d) => sent.add(d));
  store.set('adv-open-sent', JSON.stringify([...sent]));
  try {
    const payload = enc.encode(JSON.stringify({ opens: fresh.map((day) => ({ day, at })) }));
    await ghPut(`docs/data/o/${Date.now()}-${randId()}.bin`, await encryptBytes(payload), `Puerta ${fresh.join(', ')} abierta`);
  } catch (err) {
    console.warn(err);
    const back = new Set(jsonStore('adv-open-sent', []));
    fresh.forEach((d) => back.delete(d));
    store.set('adv-open-sent', JSON.stringify([...back]));
  }
}

const randId = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, '0')).join('');
const jsonStore = (k, fallback) => { try { return JSON.parse(store.get(k)) ?? fallback; } catch { return fallback; } };

// ---------- responder a cada puerta ----------
function renderReply(day) {
  const from = state.data.from || '';
  const sent = jsonStore('adv-replies', {})[day] || [];
  const box = document.createElement('section');
  box.className = 'reply';
  box.innerHTML = `
    <p class="reply-title">¿Le dices algo a ${esc(from || 'él')}?</p>
    <div class="reply-row">
      <button class="heart-btn" type="button" aria-label="Mandar un corazón">❤️</button>
      <textarea rows="2" placeholder="Escríbele aquí…" maxlength="2000"></textarea>
    </div>
    <button class="btn-gold reply-send" type="button">Enviar</button>
    <ul class="reply-sent"></ul>`;
  const list = $('.reply-sent', box);
  const paint = () => {
    const items = jsonStore('adv-replies', {})[day] || [];
    list.innerHTML = items.map((r) => `<li>${r.heart ? '❤️' : esc(r.text)} <span>· enviado</span></li>`).join('');
  };
  paint();
  const send = async (reply, btn) => {
    btn.disabled = true;
    try {
      const at = new Date(Date.now() + state.offset).toISOString();
      const payload = enc.encode(JSON.stringify({ day, ...reply, at }));
      await ghPut(`docs/data/r/${pad(day)}-${Date.now()}-${randId()}.bin`, await encryptBytes(payload), `Respuesta a la puerta ${day}`);
      const all = jsonStore('adv-replies', {});
      (all[day] ??= []).push({ ...reply, at });
      store.set('adv-replies', JSON.stringify(all));
      paint();
      return true;
    } catch (err) {
      console.error(err);
      toast('No se ha podido enviar. Revisa la conexión e inténtalo otra vez.');
      return false;
    } finally {
      btn.disabled = false;
    }
  };
  const heart = $('.heart-btn', box);
  heart.onclick = async () => {
    heart.classList.remove('beat');
    void heart.offsetWidth;
    heart.classList.add('beat');
    const r = heart.getBoundingClientRect();
    confetti(18, { x: (r.left + r.width / 2) / innerWidth, y: r.top / innerHeight, small: true });
    if (await send({ heart: true }, heart)) toast(`❤️ Le ha llegado tu corazón a ${from}`);
  };
  const ta = $('textarea', box);
  $('.reply-send', box).onclick = async (e) => {
    const text = ta.value.trim();
    if (!text) { ta.focus(); return; }
    if (await send({ text }, e.currentTarget)) { ta.value = ''; toast(`💌 Mensaje enviado a ${from}`); }
  };
  if (sent.length) box.classList.add('has-sent');
  return box;
}

// ---------- puerta con pregunta ----------
const solvedSet = () => new Set(jsonStore('adv-solved', []));
function isSolved(day) { return solvedSet().has(day); }
const normAnswer = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim();

function renderGate(day, gate) {
  const box = document.createElement('div');
  box.className = 'gate';
  box.innerHTML = `
    <div class="gate-ic">🔐</div>
    <p class="gate-label">Para abrir esta puerta, responde:</p>
    <p class="gate-q">${esc(gate.q)}</p>
    <form class="gate-form" autocomplete="off">
      <input type="text" placeholder="Tu respuesta" autocapitalize="none" autocorrect="off" spellcheck="false" aria-label="Tu respuesta">
      <button class="btn-gold" type="submit">Comprobar</button>
    </form>
    <p class="gate-msg" role="status"></p>
    <div class="gate-extra"></div>`;
  const answers = String(gate.a || '').split(/[,;\n]/).map(normAnswer).filter(Boolean);
  let fails = 0;
  const msg = $('.gate-msg', box);
  const extra = $('.gate-extra', box);
  const solve = () => {
    const s = solvedSet();
    s.add(day);
    store.set('adv-solved', JSON.stringify([...s]));
    confetti(110);
    openSheet(day);
    refreshDoors();
  };
  $('form', box).onsubmit = (e) => {
    e.preventDefault();
    const v = normAnswer($('input', box).value);
    if (!v) return;
    const ok = answers.some((a) => v === a || (a.length >= 3 && (` ${v} `).includes(` ${a} `)));
    if (ok) return solve();
    fails++;
    box.classList.remove('shake');
    void box.offsetWidth;
    box.classList.add('shake');
    msg.textContent = ['¡Casi! Prueba otra vez 😉', 'Mmm… no es eso. Piensa un poquito más 🤔', '¡Uy! Tampoco 🙈'][Math.min(fails - 1, 2)];
    extra.innerHTML = '';
    if (gate.hint && fails >= 1) {
      const h = document.createElement('button');
      h.type = 'button';
      h.className = 'gate-link';
      h.textContent = '💡 Ver pista';
      h.onclick = () => { h.replaceWith(Object.assign(document.createElement('p'), { className: 'gate-hint', textContent: `Pista: ${gate.hint}` })); };
      extra.append(h);
    }
    if (fails >= 3) {
      const g = document.createElement('button');
      g.type = 'button';
      g.className = 'gate-link';
      g.textContent = 'Me rindo, ábrela igualmente';
      g.onclick = solve;
      extra.append(g);
    }
  };
  setTimeout(() => $('input', box)?.focus({ preventScroll: true }), 450);
  return box;
}

// ---------- rasca y gana ----------
const scratchKey = (day, i) => `${day}-${i}`;
function isScratched(day, i) { return jsonStore('adv-scratch', []).includes(scratchKey(day, i)); }

function addScratch(ph, day, i) {
  const cv = document.createElement('canvas');
  cv.className = 'scratch';
  cv.setAttribute('aria-label', 'Rasca con el dedo para descubrir la foto');
  ph.append(cv);
  const hint = document.createElement('div');
  hint.className = 'scratch-hint';
  hint.textContent = '✨ Rasca con el dedo ✨';
  ph.append(hint);
  let ctx;
  let done = false;
  let moves = 0;
  const paint = () => {
    const w = ph.offsetWidth;
    const h = ph.offsetHeight;
    if (!w || !h) return requestAnimationFrame(paint);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    cv.width = w * dpr;
    cv.height = h * dpr;
    ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.scale(dpr, dpr);
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#f6d98f');
    g.addColorStop(0.5, '#d9a84e');
    g.addColorStop(1, '#b9873a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,255,255,.35)';
    for (let k = 0; k < 140; k++) ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
    ctx.globalCompositeOperation = 'destination-out';
  };
  requestAnimationFrame(paint);
  let last = null;
  const scratchAt = (e) => {
    if (!ctx || done) return;
    const r = cv.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    ctx.lineWidth = 46;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo((last || p).x, (last || p).y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last = p;
    hint.style.opacity = '0';
    if (++moves % 8 === 0) checkCleared();
  };
  const checkCleared = () => {
    const { data } = ctx.getImageData(0, 0, cv.width, cv.height);
    let clear = 0;
    let total = 0;
    for (let k = 3; k < data.length; k += 4 * 37) { total++; if (data[k] < 40) clear++; }
    if (clear / total > 0.5) {
      done = true;
      cv.classList.add('gone');
      setTimeout(() => cv.remove(), 700);
      hint.remove();
      const list = jsonStore('adv-scratch', []);
      list.push(scratchKey(day, i));
      store.set('adv-scratch', JSON.stringify(list));
      const rr = ph.getBoundingClientRect();
      confetti(40, { x: (rr.left + rr.width / 2) / innerWidth, y: (rr.top + rr.height / 2) / innerHeight, small: true });
      refreshDoors();
    }
  };
  cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); last = null; scratchAt(e); });
  cv.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'touch') scratchAt(e); });
  cv.addEventListener('pointerup', () => { last = null; });
}

// ---------- juego de memoria ----------
// Juego de memoria por niveles: hasta 12 fotos en un nivel; con más, se reparten
// en niveles de unas 10 parejas (50 fotos → 5 niveles).
function memoryLevels(n) {
  if (n <= 12) return [n];
  const rounds = Math.ceil(n / 10);
  return Array.from({ length: rounds }, (_, r) => Math.floor(n / rounds) + (r < n % rounds ? 1 : 0));
}

function memoryGame(b, day, i) {
  const key = scratchKey(day, i);
  const won = () => jsonStore('adv-memory', []).includes(key);
  const cards = (b.cards || []).filter((c) => c.src);
  const levels = memoryLevels(cards.length);
  const starts = levels.map((_, r) => levels.slice(0, r).reduce((a, x) => a + x, 0));
  const wrap = document.createElement('div');
  wrap.className = 'memory';
  wrap.innerHTML = `<p class="memory-title">🧠 Encuentra las parejas</p>
    <div class="memory-level" ${levels.length > 1 ? '' : 'hidden'}></div>
    <div class="memory-grid"></div>
    <p class="memory-moves"></p>
    <div class="memory-next" hidden></div>
    <div class="memory-prize" hidden></div>`;
  const grid = $('.memory-grid', wrap);
  const lvlBox = $('.memory-level', wrap);
  const moves = $('.memory-moves', wrap);
  const nextBox = $('.memory-next', wrap);
  const prize = $('.memory-prize', wrap);
  const progress = jsonStore('adv-memory-lvl', {});
  let level = Math.min(progress[key]?.level || 0, levels.length - 1);
  let tries = progress[key]?.tries || 0;

  const showPrize = () => {
    prize.hidden = false;
    prize.innerHTML = `<p class="mp-title">¡Lo has conseguido! 🎉</p>${b.text ? `<p class="mp-text">${esc(b.text)}</p>` : ''}`;
  };
  const paintLevel = () => {
    lvlBox.innerHTML = `<span>Nivel ${level + 1} de ${levels.length}</span><span class="ml-dots">${levels.map((_, r) => `<i class="${r < level ? 'done' : r === level ? 'now' : ''}"></i>`).join('')}</span>`;
  };
  const saveProgress = () => {
    const all = jsonStore('adv-memory-lvl', {});
    all[key] = { level, tries };
    store.set('adv-memory-lvl', JSON.stringify(all));
  };

  // Terminado: mosaico con todas las fotos
  if (won()) {
    grid.classList.add('mosaic');
    grid.style.setProperty('--cols', cards.length <= 8 ? 4 : cards.length <= 24 ? 5 : 6);
    for (const c of cards) {
      const im = document.createElement('img');
      im.alt = '';
      media(c.src, 'image/jpeg').then((u) => { im.src = u; }).catch(() => {});
      grid.append(im);
    }
    lvlBox.hidden = true;
    showPrize();
    return wrap;
  }

  function play() {
    nextBox.hidden = true;
    paintLevel();
    const ids = Array.from({ length: levels[level] }, (_, k) => starts[level] + k);
    const deck = ids.flatMap((k) => [k, k]);
    for (let k = deck.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [deck[k], deck[j]] = [deck[j], deck[k]]; }
    grid.style.setProperty('--cols', deck.length <= 6 ? 3 : deck.length === 20 ? 5 : 4);
    grid.innerHTML = '';
    for (const k of deck) {
      const c = document.createElement('button');
      c.className = 'mcard';
      c.dataset.k = k;
      c.setAttribute('aria-label', 'Carta');
      c.innerHTML = '<span class="mface mback"></span><span class="mface mfront"><img alt=""></span>';
      media(cards[k].src, 'image/jpeg').then((u) => { $('img', c).src = u; }).catch(() => {});
      grid.append(c);
    }
    moves.textContent = tries ? `${tries} intentos` : '';
    let open = [];
    let found = 0;
    let busy = false;
    grid.onclick = (e) => {
      const c = e.target.closest('.mcard');
      if (!c || busy || c.classList.contains('flip')) return;
      c.classList.add('flip');
      open.push(c);
      if (open.length < 2) return;
      tries++;
      moves.textContent = `${tries} ${tries === 1 ? 'intento' : 'intentos'}`;
      const [a, z] = open;
      open = [];
      if (a.dataset.k !== z.dataset.k) {
        busy = true;
        setTimeout(() => { a.classList.remove('flip'); z.classList.remove('flip'); busy = false; }, 850);
        return;
      }
      a.classList.add('matched');
      z.classList.add('matched');
      if (++found < ids.length) return;
      grid.onclick = null;
      if (level + 1 < levels.length) {
        level++;
        saveProgress();
        confetti(60, { small: false });
        nextBox.hidden = false;
        nextBox.innerHTML = `<p>¡Nivel ${level} superado! 🎉</p><button class="btn-gold" type="button">Siguiente nivel →</button>`;
        $('button', nextBox).onclick = () => { play(); wrap.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
        return;
      }
      const list = jsonStore('adv-memory', []);
      list.push(key);
      store.set('adv-memory', JSON.stringify(list));
      lvlBox.hidden = true;
      confetti(140);
      setTimeout(showPrize, 400);
    };
  }
  play();
  return wrap;
}

// ---------- puzzle ----------
// Piezas con forma de puzzle (dibujadas en canvas). Se arrastran desde la
// bandeja hasta su sitio, o se toca una pieza y luego el sitio.
const PUZZLE_GRIDS = { 12: [3, 4], 20: [4, 5], 30: [5, 6], 48: [6, 8] };

function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function piecePath(ctx, x, y, w, h, t, [top, right, bottom, left]) {
  // Recorre el borde de la celda en el sentido de las agujas del reloj; s=1 saliente, s=-1 entrante
  const edge = (x0, y0, x1, y1, s) => {
    if (!s) { ctx.lineTo(x1, y1); return; }
    const L = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / L;
    const uy = (y1 - y0) / L;
    const P = (a, bb) => [x0 + ux * a * L + uy * bb * t * s, y0 + uy * a * L - ux * bb * t * s];
    ctx.lineTo(...P(0.36, 0));
    ctx.bezierCurveTo(...P(0.42, 0.05), ...P(0.29, 0.82), ...P(0.5, 0.86));
    ctx.bezierCurveTo(...P(0.71, 0.82), ...P(0.58, 0.05), ...P(0.64, 0));
    ctx.lineTo(x1, y1);
  };
  ctx.beginPath();
  ctx.moveTo(x, y);
  edge(x, y, x + w, y, top);
  edge(x + w, y, x + w, y + h, right);
  edge(x + w, y + h, x, y + h, bottom);
  edge(x, y + h, x, y, left);
  ctx.closePath();
}

function puzzleGame(b, day, i) {
  const key = scratchKey(day, i);
  const portrait = (b.h || 1) > (b.w || 1);
  const [a, z] = PUZZLE_GRIDS[b.pieces] || PUZZLE_GRIDS[20];
  const cols = portrait ? a : z;
  const rows = portrait ? z : a;
  const total = cols * rows;
  const wrap = document.createElement('div');
  wrap.className = 'puzzle';
  wrap.innerHTML = `<p class="memory-title">🧩 Monta el puzzle</p>
    <div class="pz-board" style="aspect-ratio:${b.w}/${b.h}">
      <img class="pz-ghost" alt=""><canvas class="pz-lines"></canvas><div class="pz-placed"></div><img class="pz-final" alt="">
    </div>
    <div class="pz-bar"><span class="pz-count"></span><button class="pz-peek" type="button">👁 Ver la foto</button></div>
    <div class="pz-tray"></div>
    <div class="memory-prize" hidden></div>`;
  const board = $('.pz-board', wrap);
  const tray = $('.pz-tray', wrap);
  const count = $('.pz-count', wrap);
  const prize = $('.memory-prize', wrap);
  const placedBox = $('.pz-placed', wrap);
  const showPrize = () => {
    prize.hidden = false;
    prize.innerHTML = `<p class="mp-title">¡Puzzle completado! 🎉</p>${b.text ? `<p class="mp-text">${esc(b.text)}</p>` : ''}`;
  };
  const saved = () => jsonStore('adv-puzzle', {})[key] || [];
  const save = (placed) => {
    const all = jsonStore('adv-puzzle', {});
    all[key] = placed;
    store.set('adv-puzzle', JSON.stringify(all));
  };
  const done = () => saved().length >= total;

  // Al terminar (o al volver a abrirla terminada) se ve la foto entera
  const finish = (celebrate) => {
    board.classList.add('done');
    $('.pz-bar', wrap).hidden = true;
    tray.hidden = true;
    showPrize();
    if (celebrate) confetti(160);
  };

  media(b.src, 'image/jpeg').then((url) => {
    $('.pz-ghost', wrap).src = url;
    $('.pz-final', wrap).src = url;
    if (done()) return finish(false);
    const img = new Image();
    img.onload = () => requestAnimationFrame(() => build(img));
    img.src = url;
  });

  let peek = $('.pz-peek', wrap);
  const togglePeek = (on) => board.classList.toggle('peek', on);
  peek.onpointerdown = () => togglePeek(true);
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) peek.addEventListener(ev, () => togglePeek(false));
  peek.onclick = (e) => e.preventDefault();

  function build(img) {
    const W = board.clientWidth;
    const H = board.clientHeight;
    if (!board.isConnected || !W || !H) return;
    const cw = W / cols;
    const ch = H / rows;
    const t = Math.min(cw, ch) * 0.24;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    // Forma de cada unión (igual siempre para la misma puerta)
    const rnd = seeded(day * 7919 + i * 104729 + total);
    const hz = Array.from({ length: rows - 1 }, () => Array.from({ length: cols }, () => (rnd() < 0.5 ? 1 : -1)));
    const vt = Array.from({ length: rows }, () => Array.from({ length: cols - 1 }, () => (rnd() < 0.5 ? 1 : -1)));
    const edgesOf = (r, c) => [
      r ? -hz[r - 1][c] : 0,
      c < cols - 1 ? vt[r][c] : 0,
      r < rows - 1 ? hz[r][c] : 0,
      c ? -vt[r][c - 1] : 0,
    ];

    // Siluetas de las piezas en el tablero
    const lines = $('.pz-lines', wrap);
    lines.width = W * dpr;
    lines.height = H * dpr;
    const lc = lines.getContext('2d');
    lc.scale(dpr, dpr);
    lc.strokeStyle = 'rgba(122, 90, 95, .35)';
    lc.lineWidth = 1;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { piecePath(lc, c * cw, r * ch, cw, ch, t, edgesOf(r, c)); lc.stroke(); }

    const pieces = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cv = document.createElement('canvas');
        const pw = cw + 2 * t;
        const ph = ch + 2 * t;
        cv.width = Math.ceil(pw * dpr);
        cv.height = Math.ceil(ph * dpr);
        cv.style.width = `${pw}px`;
        cv.style.height = `${ph}px`;
        const g = cv.getContext('2d');
        g.scale(dpr, dpr);
        piecePath(g, t, t, cw, ch, t, edgesOf(r, c));
        g.save();
        g.clip();
        g.drawImage(img, t - c * cw, t - r * ch, W, H);
        g.restore();
        g.strokeStyle = 'rgba(255, 255, 255, .55)';
        g.lineWidth = 1.2;
        g.stroke();
        cv.dataset.n = r * cols + c;
        pieces.push({ n: r * cols + c, r, c, cv, pw, ph });
      }
    }

    const placed = new Set(saved());
    const putOnBoard = (p) => {
      p.cv.className = 'pz-piece on';
      p.cv.style.left = `${p.c * cw - t}px`;
      p.cv.style.top = `${p.r * ch - t}px`;
      p.cv.style.transform = '';
      placedBox.append(p.cv);
    };
    const updateCount = () => { count.textContent = `${placed.size} de ${total} piezas`; };

    // Bandeja: piezas desordenadas, más pequeñas
    const s = Math.min(0.62, (W - 8) / 5 / (cw + 2 * t) * 1.05);
    const loose = pieces.filter((p) => !placed.has(p.n));
    for (let k = loose.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [loose[k], loose[j]] = [loose[j], loose[k]]; }
    for (const p of pieces) if (placed.has(p.n)) putOnBoard(p);
    for (const p of loose) {
      const slot = document.createElement('div');
      slot.className = 'pz-slot';
      slot.style.width = `${p.pw * s}px`;
      slot.style.height = `${p.ph * s}px`;
      p.cv.className = 'pz-piece';
      p.cv.style.transform = `scale(${s})`;
      slot.append(p.cv);
      p.slot = slot;
      tray.append(slot);
    }
    updateCount();

    let selected = null;
    const select = (p) => {
      selected?.slot?.classList.remove('sel');
      selected = p;
      p?.slot?.classList.add('sel');
      board.classList.toggle('aim', !!p);
    };
    const place = (p) => {
      placed.add(p.n);
      save([...placed]);
      p.slot.remove();
      p.slot = null;
      putOnBoard(p);
      p.cv.classList.add('snap');
      navigator.vibrate?.(15);
      updateCount();
      if (placed.size === total) {
        select(null);
        setTimeout(() => finish(true), 450);
      }
    };
    const scroller = wrap.closest('.sheet-panel');
    const nope = () => { board.classList.remove('shake'); void board.offsetWidth; board.classList.add('shake'); };

    // Tocar el tablero con una pieza elegida
    board.addEventListener('click', (e) => {
      if (!selected) return;
      const rect = board.getBoundingClientRect();
      const c = Math.floor((e.clientX - rect.left) / cw);
      const r = Math.floor((e.clientY - rect.top) / ch);
      if (r === selected.r && c === selected.c) { const p = selected; select(null); place(p); } else nope();
    });

    // Arrastrar desde la bandeja
    tray.addEventListener('pointerdown', (e) => {
      const slot = e.target.closest('.pz-slot');
      if (!slot) return;
      const p = pieces.find((x) => x.slot === slot);
      const sx = e.clientX;
      const sy = e.clientY;
      let drag = false;
      let timer = 0;
      const lift = 34; // la pieza va un poco por encima del dedo
      const move = (ev) => {
        if (!drag) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
          drag = true;
          select(null);
          p.cv.classList.add('drag');
          p.cv.style.transform = 'none';
          document.body.append(p.cv);
        }
        ev.preventDefault();
        p.cv.style.left = `${ev.clientX - p.pw / 2}px`;
        p.cv.style.top = `${ev.clientY - p.ph / 2 - lift}px`;
        // desplazar la hoja si la pieza llega al borde
        clearInterval(timer);
        const sr = scroller?.getBoundingClientRect();
        if (sr) {
          const dir = ev.clientY < sr.top + 70 ? -1 : ev.clientY > sr.bottom - 50 ? 1 : 0;
          if (dir) timer = setInterval(() => { scroller.scrollTop += dir * 9; }, 16);
        }
      };
      const up = (ev) => {
        slot.releasePointerCapture?.(e.pointerId);
        slot.removeEventListener('pointermove', move);
        slot.removeEventListener('pointerup', up);
        slot.removeEventListener('pointercancel', up);
        clearInterval(timer);
        if (!drag) { select(selected === p ? null : p); return; }
        p.cv.classList.remove('drag');
        const rect = board.getBoundingClientRect();
        const cx = ev.clientX - rect.left;
        const cy = ev.clientY - lift - rect.top;
        const ok = Math.hypot(cx - (p.c + 0.5) * cw, cy - (p.r + 0.5) * ch) < Math.min(cw, ch) * 0.5;
        if (ok) { place(p); return; }
        p.cv.style.left = '';
        p.cv.style.top = '';
        p.cv.style.transform = `scale(${s})`;
        slot.append(p.cv);
        const inside = cx > 0 && cy > 0 && cx < rect.width && cy < rect.height;
        if (inside) nope();
      };
      slot.setPointerCapture?.(e.pointerId);
      slot.addEventListener('pointermove', move);
      slot.addEventListener('pointerup', up);
      slot.addEventListener('pointercancel', up);
    });
  }
  return wrap;
}

// ---------- álbum para guardar en PDF ----------
async function openAlbum() {
  closeSheet();
  let al = $('#album');
  if (!al) {
    al = document.createElement('div');
    al.id = 'album';
    document.body.append(al);
  }
  const d = state.data;
  const parts = [];
  for (let day = 1; day <= state.pub.days; day++) {
    const x = d.days[day];
    if (!x?.blocks?.length) continue;
    const blocks = x.blocks.map((b) => {
      switch (b.t) {
        case 'text': return `<p class="al-text">${esc(b.text)}</p>`;
        case 'quote': return `<p class="al-quote">«${esc(b.text)}»</p>`;
        case 'img': return `<figure class="al-img"><img data-src="${esc(b.src)}" alt="">${b.caption ? `<figcaption>${esc(b.caption)}</figcaption>` : ''}</figure>`;
        case 'video': return b.poster ? `<figure class="al-img"><img data-src="${esc(b.poster)}" alt=""><figcaption>🎬 ${esc(b.caption || 'Vídeo')}</figcaption></figure>` : '<p class="al-note">🎬 Vídeo</p>';
        case 'audio': return `<p class="al-note">🎙️ ${esc(b.caption || `Nota de voz de ${d.from || ''}`)}</p>`;
        case 'song': return `<p class="al-note">🎵 ${esc(b.caption || 'Nuestra canción')}</p>`;
        case 'voucher': return `<div class="al-voucher"><small>VALE POR</small>${esc(b.text)}</div>`;
        case 'puzzle': return `<figure class="al-img"><img data-src="${esc(b.src)}" alt=""><figcaption>🧩 Puzzle</figcaption></figure>`;
        case 'memory': return `<div class="al-mem">${(b.cards || []).map((c) => `<img data-src="${esc(c.src)}" alt="">`).join('')}</div>`;
        case 'link': return `<p class="al-note">🔗 ${esc(b.text || b.url)}</p>`;
        default: return '';
      }
    }).join('');
    parts.push(`<section class="al-day"><header><span class="al-n">${day}</span><div><p class="al-date">${esc(dateLabel(day))}</p><h2>${esc(x.title || `Puerta ${day}`)}</h2></div></header>${blocks}</section>`);
  }
  al.innerHTML = `
    <div class="album-bar">
      <button class="btn-gold" id="al-print" type="button" disabled>Preparando…</button>
      <button class="al-close" type="button" aria-label="Cerrar">✕</button>
    </div>
    <div class="al-page">
      <div class="al-cover">
        <p class="al-eyebrow">Diciembre ${state.pub.year}</p>
        <h1>Nuestro <em>diciembre</em></h1>
        <p class="al-sub">${esc(d.to || '')} &amp; ${esc(d.from || '')} · ${state.pub.days} puertas, ${state.pub.days} recuerdos</p>
      </div>
      ${parts.join('')}
      ${d.finale ? `<section class="al-day al-final"><p class="al-text">${esc(d.finale)}</p><p class="al-sign">${esc(d.from || '')} ❤️</p></section>` : ''}
    </div>`;
  al.hidden = false;
  document.body.classList.add('no-scroll', 'album-open');
  $('.al-close', al).onclick = () => { al.hidden = true; document.body.classList.remove('no-scroll', 'album-open'); };
  const imgs = [...al.querySelectorAll('img[data-src]')];
  await Promise.all(imgs.map((im) => media(im.dataset.src, 'image/jpeg')
    .then((u) => new Promise((res) => { im.onload = im.onerror = res; im.src = u; }))
    .catch(() => im.remove())));
  const btn = $('#al-print', al);
  btn.disabled = false;
  btn.textContent = '📄 Guardar como PDF';
  btn.onclick = () => window.print();
}

// ---------- avisos diarios en el móvil ----------
const VAPID_PUBLIC = 'BOLrubivcq_OKL4G1woxWju3kf0vq0pMfc7hRUgn-_TGXZZstd47MhfDDt4n5tRy1_YLWEY-tU4J_SvRmxeYXQM';
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function setupNotifications() {
  const btn = $('#notify-btn');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (preview) { btn.hidden = true; return; }
  const on = store.get('adv-push') && typeof Notification !== 'undefined' && Notification.permission === 'granted';
  btn.hidden = false;
  btn.textContent = on ? '🔔 Avisos activados' : '🔔 Avísame cada mañana';
  btn.classList.toggle('on', !!on);
  btn.onclick = on ? () => toast('Ya te aviso cada mañana cuando se abra una puerta nueva ❤️') : enableNotifications;
}

async function enableNotifications() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
  if (isIOS && !isStandalone()) {
    $('#ios-tip').hidden = false;
    $('#ios-tip').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (!supported) { toast('Este navegador no permite avisos. Prueba desde Chrome o Safari.'); return; }
  const btn = $('#notify-btn');
  btn.disabled = true;
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Sin permiso no puedo avisarte. Puedes activarlo en los ajustes del móvil.'); return; }
    const reg = await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(VAPID_PUBLIC.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const id = store.get('adv-push') || randId();
    await ghPut(`push/subs/${id}.bin`, await encryptBytes(enc.encode(JSON.stringify(sub))), 'Activar avisos');
    store.set('adv-push', id);
    $('#ios-tip').hidden = true;
    toast('🔔 ¡Listo! Cada mañana te avisaré cuando se abra una puerta nueva');
    setupNotifications();
  } catch (err) {
    console.error(err);
    toast('No he podido activar los avisos. Inténtalo otra vez en un rato.');
  } finally {
    btn.disabled = false;
  }
}


main();
