// Construye la web cifrada a partir de content/calendario.json y content/media/.
//
//   CAL_PASSWORD="palabra secreta" node tools/build.mjs
//
// Todo lo personal (textos, fotos, audios) se cifra con AES-256-GCM usando una
// clave derivada de la contraseña (PBKDF2-SHA256). En docs/data/ solo queda
// publico.json (sal, pista y fechas) y ficheros .bin ilegibles sin la contraseña.

import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash, createHmac, createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'content');
const CACHE = path.join(SRC, '.cache');
const OUT = path.join(ROOT, 'docs', 'data');
const ITER = 250000;
const DAYS = 24;

export const normalizePassword = (s) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');

const die = (msg) => {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
};

const password = process.env.CAL_PASSWORD;
if (!password) die('Falta la contraseña: CAL_PASSWORD="..." node tools/build.mjs');

const cfg = JSON.parse(await readFile(path.join(SRC, 'calendario.json'), 'utf8'));

// La sal se conserva entre compilaciones para que los ficheros no cambien sin motivo.
let salt;
const pubPath = path.join(OUT, 'publico.json');
if (existsSync(pubPath)) {
  const prev = JSON.parse(await readFile(pubPath, 'utf8'));
  if (prev.iter === ITER) salt = Buffer.from(prev.salt, 'base64');
}
salt ??= randomBytes(16);
const key = pbkdf2Sync(normalizePassword(password), salt, ITER, 32, 'sha256');

// Cifrado determinista (IV = HMAC del contenido): mismo contenido → mismo fichero,
// así git solo ve cambios reales. Formato: IV(12) | ciphertext | tag(16).
function encrypt(buf) {
  const iv = createHmac('sha256', key).update(buf).digest().subarray(0, 12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([iv, c.update(buf), c.final(), c.getAuthTag()]);
}

const written = new Set();
async function emit(buf) {
  const name = createHmac('sha256', key).update('name').update(buf).digest('hex').slice(0, 20) + '.bin';
  if (!written.has(name)) {
    await writeFile(path.join(OUT, 'm', name), encrypt(buf));
    written.add(name);
  }
  return `m/${name}`;
}

// --- Procesado de medios (con caché por hash del original) -------------------

const sha = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 24);

async function processImage(file) {
  const raw = await readFile(file);
  const h = sha(raw);
  const big = path.join(CACHE, `${h}-1600.jpg`);
  const small = path.join(CACHE, `${h}-500.jpg`);
  const meta = path.join(CACHE, `${h}.json`);
  if (!existsSync(meta)) {
    const imgPy = path.join(ROOT, 'tools', 'img.py');
    const [w, hgt] = execFileSync('python3', ['-I', imgPy, file, big, '1600']).toString().trim().split(' ').map(Number);
    execFileSync('python3', ['-I', imgPy, file, small, '500']);
    await writeFile(meta, JSON.stringify({ w, h: hgt }));
  }
  const { w, h: hgt } = JSON.parse(await readFile(meta, 'utf8'));
  return { src: await emit(await readFile(big)), thumb: await emit(await readFile(small)), w, h: hgt };
}

async function processAudio(file) {
  const raw = await readFile(file);
  const out = path.join(CACHE, `${sha(raw)}.m4a`);
  if (!existsSync(out)) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vn', '-ac', '2', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
  }
  const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).toString());
  return { src: await emit(await readFile(out)), mime: 'audio/mp4', dur: Math.round(dur) };
}

async function processVideo(file) {
  const raw = await readFile(file);
  const h = sha(raw);
  const out = path.join(CACHE, `${h}.mp4`);
  const poster = path.join(CACHE, `${h}-poster.jpg`);
  if (!existsSync(out)) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-crf', '26',
      '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', out, '-frames:v', '1', '-q:v', '4', poster]);
  }
  return { src: await emit(await readFile(out)), mime: 'video/mp4', poster: await emit(await readFile(poster)) };
}

function songEmbed(url) {
  let m = url.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?(track|album|playlist|episode)\/([A-Za-z0-9]+)/);
  if (m) return { embed: `https://open.spotify.com/embed/${m[1]}/${m[2]}?utm_source=generator&theme=0`, kind: 'spotify', h: m[1] === 'track' ? 152 : 352 };
  m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/|music\.youtube\.com\/watch\?v=)([\w-]{11})/);
  if (m) return { embed: `https://www.youtube-nocookie.com/embed/${m[1]}`, kind: 'youtube' };
  return { kind: 'link' };
}

const mediaPath = (p) => {
  const full = path.join(SRC, p);
  if (!existsSync(full)) die(`No encuentro el fichero ${p}`);
  return full;
};

async function block(b, where) {
  if (b.texto != null) return { t: 'text', text: String(b.texto) };
  if (b.frase != null) return { t: 'quote', text: String(b.frase) };
  if (b.foto) return { t: 'img', ...(await processImage(mediaPath(b.foto))), caption: b.pie ?? '' };
  if (b.audio) return { t: 'audio', ...(await processAudio(mediaPath(b.audio))), caption: b.pie ?? '' };
  if (b.video) return { t: 'video', ...(await processVideo(mediaPath(b.video))), caption: b.pie ?? '' };
  if (b.cancion) return { t: 'song', url: b.cancion, caption: b.pie ?? '', ...songEmbed(b.cancion) };
  if (b.vale) return { t: 'voucher', text: String(b.vale), note: b.nota ?? '' };
  if (b.enlace) return { t: 'link', url: b.enlace, text: b.pie ?? b.enlace };
  die(`Bloque desconocido en ${where}: ${JSON.stringify(b)}`);
}

// --- Compilación ---------------------------------------------------------------

await mkdir(CACHE, { recursive: true });
await rm(path.join(OUT, 'm'), { recursive: true, force: true });
await mkdir(path.join(OUT, 'm'), { recursive: true });

const days = {};
const missing = [];
for (let d = 1; d <= DAYS; d++) {
  const src = cfg.dias?.[d];
  if (!src || !src.contenido?.length) {
    missing.push(d);
    continue;
  }
  const blocks = [];
  for (const b of src.contenido) blocks.push(await block(b, `día ${d}`));
  days[d] = { title: src.titulo ?? '', blocks };
}

const content = {
  to: cfg.para,
  from: cfg.de,
  intro: cfg.intro ?? '',
  finale: cfg.final ?? '',
  empty: cfg.vacio ?? 'Este regalo todavía se está envolviendo… vuelve en un ratito ❤️',
  days,
};
await writeFile(path.join(OUT, 'contenido.bin'), encrypt(Buffer.from(JSON.stringify(content))));
await writeFile(
  pubPath,
  JSON.stringify({ v: 1, salt: salt.toString('base64'), iter: ITER, to: cfg.para ?? '', from: cfg.de ?? '', hint: cfg.pista ?? '', year: cfg.año, tz: cfg.zona ?? 'Europe/Madrid', days: DAYS }, null, 2) + '\n',
);

// Título y vista previa de WhatsApp: «Para Nombre ❤️ · Ábrelo cada mañana 🎁»
const htmlPath = path.join(ROOT, 'docs', 'index.html');
const attr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const title = cfg.para ? `Para ${cfg.para} ❤️` : 'Un regalo para ti 🎁';
const desc = cfg.de ? `${cfg.de} te ha hecho un calendario. Ábrelo cada mañana 🎁` : 'Ábrelo cada mañana 🎁';
let html = await readFile(htmlPath, 'utf8');
html = html
  .replace(/<title>[^<]*<\/title>/, `<title>${attr(title)}</title>`)
  .replace(/(<meta property="og:title" content=")[^"]*/, `$1${attr(title)}`)
  .replace(/(<meta property="og:description" content=")[^"]*/, `$1${attr(desc)}`)
  .replace(/(<meta name="description" content=")[^"]*/, `$1${attr(desc)}`);
await writeFile(htmlPath, html);

console.log(`✔ Calendario cifrado en docs/data/ (${written.size} ficheros de medios)`);
console.log(missing.length ? `  Días sin contenido todavía: ${missing.join(', ')}` : '  ¡Los 24 días tienen contenido!');
