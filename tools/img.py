"""Redimensiona una foto respetando la orientación EXIF y la guarda como JPEG.

Uso: python3 img.py <entrada> <salida.jpg> <lado_max>
Imprime "ancho alto" de la imagen resultante.
"""
import sys

from PIL import Image, ImageOps

try:  # fotos HEIC de iPhone, si pillow-heif está instalado
    import pillow_heif  # type: ignore

    pillow_heif.register_heif_opener()
except ImportError:
    pass

src, dst, size = sys.argv[1], sys.argv[2], int(sys.argv[3])
im = ImageOps.exif_transpose(Image.open(src))
if im.mode not in ("RGB", "L"):
    bg = Image.new("RGB", im.size, (255, 255, 255))
    im = im.convert("RGBA")
    bg.paste(im, mask=im.split()[3])
    im = bg
im.thumbnail((size, size), Image.LANCZOS)
im.convert("RGB").save(dst, "JPEG", quality=84, optimize=True, progressive=True)
print(im.width, im.height)
