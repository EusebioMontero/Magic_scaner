# Prueba: escanear con vídeo

Versión de prueba, separada de la web normal. Usa `../matching.js` y `../names.json` sin cambiarlos.

1. `segmentos.js` separa las cartas del vídeo y guarda hasta 3 fotos nítidas de cada una.
2. `trabajador.js` y `huellas.js` buscan la ilustración en `huellas.bin.gz`, que se descarga en segundo plano y se guarda en el móvil. Al encontrarla se sabe también dónde está el título.
3. `app.js` lee el título con OCR y `fusion.js` compara las dos pistas.

## Regenerar el índice (hace falta para reconocer ilustraciones nuevas)

    pip install numpy pillow
    python prueba/build_huellas.py /tmp/miniaturas

Descarga unas 58.000 miniaturas de Scryfall. Solo se guardan sus huellas, no las imágenes.

## Pruebas

    node prueba/test_prueba.mjs

Los umbrales se ajustaron con 200 imágenes de Scryfall deformadas (giro, desenfoque, luz, reflejos): la carta correcta
aparecía la primera en 195 y ninguna equivocada pasó de 0,77. No son fotos reales, así que hay que revisarlos con el
informe que copia la web.

Con fundas simuladas (borde, velo y reflejos) y la carta entre el 62 % y el 96 % del marco, la ilustración acierta 131 de 136.
