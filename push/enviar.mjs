// Envía cada mañana el aviso «🎁 Ya puedes abrir la puerta N» a los móviles
// que lo han activado. Lo ejecuta GitHub Actions (.github/workflows/avisos.yml).
//
// Necesita el secreto CALENDARIO_PALABRA (la palabra secreta del calendario):
// con ella se descifran la clave de envío (push/vapid.bin) y los móviles
// suscritos (push/subs/*.bin), que en el repositorio están cifrados.

import { readFileSync, readdirSync } from 'node:fs';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://coqueferrer-cpu.github.io/testeos/';
const DRY = process.env.DRY_RUN === '1';

const password = process.env.CALENDARIO_PALABRA;
if (!password) {
  console.error('Falta el secreto CALENDARIO_PALABRA (Settings → Secrets and variables → Actions).');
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

// ¿Qué puerta se abre hoy (hora de España)?
const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: pub.tz, year: 'numeric', month: 'numeric', day: 'numeric' })
  .formatToParts(new Date(process.env.FECHA || Date.now())).map((x) => [x.type, x.value]));
const day = +p.day;
if (+p.year !== pub.year || +p.month !== 12 || day > pub.days) {
  console.log(`Hoy (${p.day}/${p.month}/${p.year}) no se abre ninguna puerta. Nada que enviar.`);
  process.exit(0);
}

const to = pub.to || '';
const from = pub.from || '';
const payload = JSON.stringify(day === pub.days
  ? { title: '🎄 ¡Hoy es el gran día!', body: `Ya puedes abrir la puerta ${day}, ${to} ❤️`, url: `${SITE}#puerta-${day}` }
  : { title: `🎁 Ya puedes abrir la puerta ${day}`, body: from ? `${from} te ha dejado algo nuevo ❤️` : 'Hay algo nuevo para ti ❤️', url: `${SITE}#puerta-${day}` });

const vapid = JSON.parse(decrypt(readFileSync(path.join(ROOT, 'push/vapid.bin'))));
const dir = path.join(ROOT, 'push/subs');
const subs = readdirSync(dir).filter((f) => f.endsWith('.bin'));
console.log(`Puerta ${day}: ${subs.length} móvil(es) suscrito(s).`);
if (DRY) { console.log('DRY_RUN:', payload); process.exit(0); }

const { default: webpush } = await import('web-push');
webpush.setVapidDetails(SITE, vapid.publicKey, vapid.privateKey);
let ok = 0;
for (const f of subs) {
  try {
    const sub = JSON.parse(decrypt(readFileSync(path.join(dir, f))));
    await webpush.sendNotification(sub, payload, { TTL: 12 * 3600, urgency: 'high' });
    ok++;
    console.log(`✔ ${f}`);
  } catch (err) {
    console.log(`✖ ${f}: ${err.statusCode || ''} ${err.body || err.message}`);
  }
}
console.log(`Enviados ${ok} de ${subs.length}.`);
