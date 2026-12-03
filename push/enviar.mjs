// Avisos al móvil. Lo ejecuta GitHub Actions (.github/workflows/avisos.yml):
//   · MODO=aviso (por la mañana): «🎁 Ya puedes abrir la puerta N» a ella (push/subs).
//   · MODO=recordatorio (por la noche): si la puerta de mañana está vacía,
//     «⚠️ La puerta N aún no tiene nada» a ti (push/admin, se activa en el editor).
//
// Necesita el secreto CALENDARIO_PALABRA (la palabra secreta del calendario):
// con ella se descifran la clave de envío (push/vapid.bin), el contenido y los
// móviles suscritos, que en el repositorio están cifrados.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://coqueferrer-cpu.github.io/testeos/';
const DRY = process.env.DRY_RUN === '1';
const MODO = process.env.MODO || 'aviso';

const password = process.env.CALENDARIO_PALABRA;
if (!password) {
  console.error('❌ Falta el secreto CALENDARIO_PALABRA (Settings → Secrets and variables → Actions).');
  process.exit(1);
}

const normalize = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');
const pub = JSON.parse(readFileSync(path.join(ROOT, 'docs/data/publico.json'), 'utf8'));
const key = pbkdf2Sync(normalize(password), Buffer.from(pub.salt, 'base64'), pub.iter, 32, 'sha256');
const decrypt = (buf) => {
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
};

let vapid;
try {
  vapid = JSON.parse(decrypt(readFileSync(path.join(ROOT, 'push/vapid.bin'))));
} catch {
  console.error([
    '❌ El secreto CALENDARIO_PALABRA no es la palabra secreta del calendario.',
    '   Ve a Settings → Secrets and variables → Actions, edita CALENDARIO_PALABRA',
    '   y escribe solo la palabra (sin comillas ni espacios). Luego vuelve a lanzar el aviso.',
  ].join('\n'));
  process.exit(1);
}

// Fecha de hoy en España (FECHA permite probar otro día)
const now = new Date(process.env.FECHA || Date.now());
const parts = (d) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: pub.tz, year: 'numeric', month: 'numeric', day: 'numeric' })
  .formatToParts(d).map((x) => [x.type, +x.value]));
const doorOf = (d) => {
  const p = parts(d);
  return p.year === pub.year && p.month === 12 && p.day <= pub.days ? p.day : 0;
};

const readSubs = (folder) => {
  const dir = path.join(ROOT, 'push', folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.bin')).map((f) => ({ f, file: path.join(dir, f) }));
};

async function send(subs, payload) {
  console.log(`${subs.length} móvil(es) suscrito(s).`);
  if (DRY) { console.log('DRY_RUN:', payload); return; }
  if (!subs.length) return;
  const { default: webpush } = await import('web-push');
  webpush.setVapidDetails(SITE, vapid.publicKey, vapid.privateKey);
  let ok = 0;
  for (const { f, file } of subs) {
    try {
      const sub = JSON.parse(decrypt(readFileSync(file)));
      await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 12 * 3600, urgency: 'high' });
      ok++;
      console.log(`✔ ${f}`);
    } catch (err) {
      console.log(`✖ ${f}: ${err.statusCode || ''} ${err.body || err.message}`);
    }
  }
  console.log(`Enviados ${ok} de ${subs.length}.`);
}

if (MODO === 'recordatorio') {
  // ¿Qué puerta se abre mañana? ¿Está vacía?
  const tomorrow = doorOf(new Date(now.getTime() + 24 * 3600 * 1000));
  if (!tomorrow) { console.log('Mañana no se abre ninguna puerta. Nada que recordar.'); process.exit(0); }
  const data = JSON.parse(decrypt(readFileSync(path.join(ROOT, 'docs/data/contenido.bin'))));
  const empty = (n) => !(data.days?.[n]?.blocks || []).length;
  if (!empty(tomorrow)) { console.log(`La puerta ${tomorrow} ya tiene contenido. Todo en orden ✔`); process.exit(0); }
  const more = [];
  for (let n = tomorrow + 1; n <= Math.min(pub.days, tomorrow + 3); n++) if (empty(n)) more.push(n);
  const body = `Se abre esta noche a las 00:00 y todavía está vacía.${more.length ? ` Después también están vacías: ${more.join(', ')}.` : ''} Toca para rellenarla ✍️`;
  console.log(`Recordatorio: la puerta ${tomorrow} está vacía.`);
  await send(readSubs('admin'), { title: `⚠️ La puerta ${tomorrow} aún no tiene nada`, body, url: `${SITE}editor/#puerta-${tomorrow}`, tag: 'editor' });
} else {
  const day = doorOf(now);
  if (!day) { console.log('Hoy no se abre ninguna puerta. Nada que enviar.'); process.exit(0); }
  const to = pub.to || '';
  const from = pub.from || '';
  console.log(`Puerta ${day}.`);
  await send(readSubs('subs'), day === pub.days
    ? { title: '🎄 ¡Hoy es el gran día!', body: `Ya puedes abrir la puerta ${day}, ${to} ❤️`, url: `${SITE}#puerta-${day}` }
    : { title: `🎁 Ya puedes abrir la puerta ${day}`, body: from ? `${from} te ha dejado algo nuevo ❤️` : 'Hay algo nuevo para ti ❤️', url: `${SITE}#puerta-${day}` });
}
