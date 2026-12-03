# Calendario de Adviento 🎁

Web privada con 24 puertas: cada día de diciembre, a las 00:00 (hora de España), se abre una nueva.

- `docs/`: la web que se publica con GitHub Pages. Todo el contenido personal está **cifrado**
  (AES-256-GCM): sin la palabra secreta, `docs/data/` es ilegible.
- `content/`: el contenido en claro (`calendario.json` + `media/`). **No se sube a GitHub** (.gitignore).
- `docs/editor/`: **el editor** (móvil y ordenador). Lee y escribe el contenido cifrado directamente en
  este repositorio con un token personal de GitHub (Contents: read & write) que solo se guarda en tu navegador.
  Cada «Publicar» es un commit; GitHub Pages lo publica en 1-2 minutos.
- `push/` y `.github/workflows/avisos.yml`: avisos al móvil. Por la mañana a ella («🎁 Ya puedes abrir la puerta N») y por la noche a ti, solo si la puerta de mañana está vacía («⚠️ La puerta N aún no tiene nada»; se activa en el editor → «Recordatorios para ti»). Necesitan el secreto `CALENDARIO_PALABRA` = la palabra secreta.
- `docs/data/o/`: cuándo abre cada puerta (cifrado). El editor lo enseña en cada día («👀 La abrió hoy a las 8:41»).
  Necesita el secreto de Actions `CALENDARIO_PALABRA` (la palabra secreta). La clave de envío y los móviles
  suscritos están cifrados con ella.
- `docs/data/r/`: respuestas de ella a cada puerta (cifradas). Se leen en el buzón del editor.
- `tools/build.mjs`: procesa fotos, audios y vídeos y genera `docs/data/` cifrado. ⚠️ Reescribe todo
  `docs/data/` desde `content/`: si ya has editado con el editor, ejecuta antes `tools/unpack.mjs`.
- `tools/unpack.mjs`: recupera `content/` a partir de `docs/data/` (para seguir editando en otra sesión).

```bash
CAL_PASSWORD="palabra secreta" node tools/build.mjs    # publicar cambios
CAL_PASSWORD="palabra secreta" node tools/unpack.mjs   # recuperar el contenido
```

## Formato de `content/calendario.json`

```json
{
  "para": "Nombre", "de": "Tu nombre", "pista": "Pista para la contraseña",
  "año": 2026, "zona": "Europe/Madrid",
  "intro": "Texto bajo el título", "final": "Mensaje del gran final (puerta 24)",
  "dias": {
    "1": { "titulo": "…", "contenido": [
      { "texto": "Carta…" },
      { "frase": "¡Buenos días, dormilona! ☀️" },
      { "foto": "media/foto.jpg", "pie": "…" },
      { "audio": "media/nota.ogg", "pie": "…" },
      { "video": "media/clip.mp4", "pie": "…" },
      { "cancion": "https://open.spotify.com/track/…" },
      { "vale": "Una cena donde tú elijas" },
      { "enlace": "https://…", "pie": "Texto del botón" }
    ]}
  }
}
```

## Probar en local

```bash
python3 -m http.server 8765 --directory docs
# http://localhost:8765/?simular=2026-12-05T09:00:00%2B01:00&reset
```

`?simular=` (fecha falsa) y `?reset` (olvidar puertas abiertas) solo funcionan en `localhost`.
El editor se puede probar sin GitHub en `http://localhost:8765/editor/?mock` (los cambios se quedan en memoria).
`?ver=N` abre una puerta aunque esté cerrada, solo en un navegador donde se haya entrado al editor (vista previa).
