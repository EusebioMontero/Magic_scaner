// trabajador.js — descarga el índice y busca ilustraciones fuera del hilo principal,
// para que la cámara no se pare mientras se analiza.
import { leerIndice, reconocer, verificar } from './huellas.js';

const URL_INDICE = new URL('huellas.bin.gz', import.meta.url).href;
const CACHE = 'escaner-huellas';
const ANCHO = 56; // ancho en px al que se reduce la carta antes de comparar
let ind = null;

async function descargar() {
  let cache = null;
  let res = null;
  try {
    cache = await caches.open(CACHE);
    res = await cache.match(URL_INDICE);
    if (res) {
      // ¿Hay una versión más nueva? Sin conexión se sigue con la guardada.
      const etiqueta = (r) => r.headers.get('etag') || r.headers.get('last-modified');
      const cab = await fetch(URL_INDICE, { method: 'HEAD', cache: 'no-cache' }).catch(() => null);
      if (cab && cab.ok && etiqueta(cab) && etiqueta(cab) !== etiqueta(res)) res = null;
    }
  } catch (_) {
    /* sin caché: se descarga cada vez */
  }
  const guardado = !!res;
  let datos;
  if (res) datos = await res.arrayBuffer();
  else {
    res = await fetch(URL_INDICE, { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const total = Number(res.headers.get('content-length')) || 0;
    const trozos = [];
    let van = 0;
    const lector = res.body.getReader();
    for (;;) {
      const { done, value } = await lector.read();
      if (done) break;
      trozos.push(value);
      van += value.length;
      postMessage({ tipo: 'progreso', van, total });
    }
    const blob = new Blob(trozos);
    datos = await blob.arrayBuffer();
    try {
      if (cache) await cache.put(URL_INDICE, new Response(blob, { headers: res.headers }));
    } catch (_) {
      /* sin espacio: no pasa nada */
    }
  }
  const bytes = datos.byteLength;
  // Según el servidor, el navegador puede haberlo descomprimido ya.
  if (new Uint8Array(datos, 0, 1)[0] === 0x1f) {
    datos = await new Response(new Blob([datos]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  ind = leerIndice(datos);
  postMessage({ tipo: 'listo', nombres: ind.nombres, n: ind.n, fecha: ind.fecha, bytes, guardado });
}

const bajando = descargar().catch((e) => postMessage({ tipo: 'fallo', error: String((e && e.message) || e) }));

async function reducir(blob, guia) {
  const bmp = await createImageBitmap(blob);
  const k = ANCHO / (guia.w * 0.9);
  // Reducción por mitades: evita el muaré de los puntos de impresión.
  let fuente = bmp;
  let w = bmp.width;
  let h = bmp.height;
  const fw = Math.round(w * k);
  const fh = Math.round(h * k);
  let ctx;
  do {
    w = Math.max(fw, Math.round(w / 2));
    h = Math.max(fh, Math.round(h / 2));
    const c = new OffscreenCanvas(w, h);
    ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(fuente, 0, 0, w, h);
    fuente = c;
  } while (w > fw || h > fh);
  const k2 = fw / bmp.width;
  bmp.close();
  return { img: { data: ctx.getImageData(0, 0, w, h).data, w, h }, k: k2, g: { x: guia.x * k2, y: guia.y * k2, w: guia.w * k2 } };
}

const escalar = (p, k) => p && [p[0] * k, p[1] * k, p[2] * k, p[3], p[4], p[5]];

onmessage = async ({ data }) => {
  const { id, foto, guia, nombres, postura, vuelta } = data;
  try {
    await bajando;
    if (!ind) throw new Error('sin índice');
    const t0 = performance.now();
    const { img, k, g } = await reducir(foto, guia);
    const r = nombres ? verificar(ind, img, g, nombres, escalar(postura, k)) : reconocer(ind, img, g, { vuelta });
    postMessage({ tipo: 'resultado', id, cartas: r.cartas, postura: escalar(r.postura, 1 / k), ms: Math.round(performance.now() - t0) });
  } catch (e) {
    postMessage({ tipo: 'resultado', id, cartas: [], postura: null, error: String((e && e.message) || e), ms: 0 });
  }
};
