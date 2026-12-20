"""Miniaturas WebP de las fotos de productos, para las galerías de las fichas.

Lee img/products/**/*.{jpg,jpeg,png,webp} y escribe img/thumbs/products/<misma ruta>.webp, de 400 px de ancho como mucho.
Las rehace todas en cada ejecución: con la misma foto y la misma versión de Pillow salen los mismos bytes, así que git
solo ve las nuevas o cambiadas. Borra las miniaturas que ya no tienen foto.

Lo ejecuta la Action .github/workflows/thumbnails.yml al cambiar fotos (también desde Pages CMS).
A mano, desde la raíz de la web: uv run --no-project --with pillow==11.3.0 python tools/thumbnails.py
"""
from pathlib import Path

from PIL import Image, ImageOps

SOURCE = Path('img/products')
TARGET = Path('img/thumbs/products')
WIDTH = 400  # La galería tiene 3 columnas de unos 110 px en el móvil y 200 en el escritorio; por 2 en pantallas retina.


def main():
    wanted = set()
    for photo in sorted(SOURCE.rglob('*')):
        if photo.suffix.lower() not in {'.jpg', '.jpeg', '.png', '.webp'}:
            continue
        thumb = TARGET / photo.relative_to(SOURCE).with_suffix('.webp')
        wanted.add(thumb)
        thumb.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(photo) as original:
            image = ImageOps.exif_transpose(original)  # El giro del móvil, como lo aplica el navegador.
            if image.width > WIDTH:
                image = image.resize((WIDTH, round(image.height * WIDTH / image.width)), Image.LANCZOS)
            image.convert('RGB').save(thumb, 'WEBP', quality=70, method=6)
    for thumb in TARGET.rglob('*.webp'):
        if thumb not in wanted:
            thumb.unlink()
    print(f'{len(wanted)} miniaturas')


if __name__ == '__main__':
    main()
