// Recupera content/calendario.json y los medios a partir de la versión cifrada
// publicada (útil en una sesión nueva, donde content/ no existe porque no se sube).
//
//   CAL_PASSWORD="palabra secreta" node tools/unpack.mjs

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'docs', 'data');
const SRC = path.join(ROOT, 'content');
const normalize = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');

const password = process.env.CAL_PASSWORD;
if (!password) throw new Error('Falta CAL_PASSWORD');
if (existsSync(path.join(SRC, 'calendario.json'))) throw new Error('content/calendario.json ya existe; no lo sobrescribo');

const pub = JSON.parse(await readFile(path.join(DATA, 'publico.json'), 'utf8'));
const key = pbkdf2Sync(normalize(password), Buffer.from(pub.salt, 'base64'), pub.iter, 32, 'sha256');
const decrypt = (buf) => {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
};
const data = JSON.parse(decrypt(await readFile(path.join(DATA, 'contenido.bin'))).toString());

await mkdir(path.join(SRC, 'media'), { recursive: true });
const save = async (src, name) => {
  await writeFile(path.join(SRC, 'media', name), decrypt(await readFile(path.join(DATA, src))));
  return `media/${name}`;
};

const dias = {};
for (const [d, day] of Object.entries(data.days)) {
  const contenido = [];
  let k = 0;
  for (const b of day.blocks) {
    k++;
    const base = `d${String(d).padStart(2, '0')}-${k}`;
    if (b.t === 'text') contenido.push({ texto: b.text });
    else if (b.t === 'quote') contenido.push({ frase: b.text });
    else if (b.t === 'img') contenido.push({ foto: await save(b.src, `${base}.jpg`), pie: b.caption });
    else if (b.t === 'audio') contenido.push({ audio: await save(b.src, `${base}.m4a`), pie: b.caption });
    else if (b.t === 'video') contenido.push({ video: await save(b.src, `${base}.mp4`), pie: b.caption });
    else if (b.t === 'song') contenido.push({ cancion: b.url, pie: b.caption });
    else if (b.t === 'voucher') contenido.push({ vale: b.text, ...(b.note ? { nota: b.note } : {}) });
    else if (b.t === 'link') contenido.push({ enlace: b.url, pie: b.text });
  }
  dias[d] = { titulo: day.title, contenido };
}

const cfg = { para: data.to, de: data.from, pista: pub.hint, año: pub.year, zona: pub.tz, intro: data.intro, final: data.finale, vacio: data.empty, dias };
await writeFile(path.join(SRC, 'calendario.json'), JSON.stringify(cfg, null, 2) + '\n');
console.log(`✔ Recuperados ${Object.keys(dias).length} días en content/`);
