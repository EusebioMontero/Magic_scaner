// app.js — versión de prueba: el vídeo hace de búfer, se separan las cartas y cada una se busca
// a la vez por título (OCR) y por ilustración (índice de huellas).
import { buildIndex, norm } from '../matching.js';
import { Segmentador, miniatura, nitidez, MW, MH } from './segmentos.js';
import { titulosParecidos, decidir, ARTE_BAJO } from './fusion.js';
import { esquinas, RATIO } from './huellas.js';

const VERSION = 'prueba 2';
const MARGEN = 0.17; // lo que se guarda alrededor del marco, por si la carta no está bien encajada
const MUESTREO_MS = 110;
const TITULO = { x: 0.055, y: 0.034, w: 0.77, h: 0.066 }; // franja del título, en fracción de la carta
// Sin saber dónde está la carta se lee toda la parte alta del marco, línea a línea.
const FRANJA_ALTA = { x: -0.02, y: -0.02, w: 0.96, h: 0.24 };
const OCR_ANCHO = 640;

const $ = (id) => document.getElementById(id);
const video = $('video');
const escena = $('escena');
const COPIAR = { copiar: $('copiar').textContent, informe: $('informe').textContent };

const est = {
  grabando: false,
  tomas: [],
  cola: [],
  analizando: false,
  dic: null,
  arte: null, // { n, bytes, fecha } cuando el índice está listo
  arteFallo: null,
  ocr: null,
  t0: 0,
};
const decir = (t) => {
  $('estado').textContent = t;
};
const plural = (n, s, p = s + 's') => `${n} ${n === 1 ? s : p}`;

// ---- Marco -------------------------------------------------------------------
let marco = null;
function colocarMarco() {
  const cw = escena.clientWidth;
  const ch = escena.clientHeight;
  const w = Math.min(cw * 0.84, ch * 0.9 * RATIO);
  marco = { x: (cw - w) / 2, y: (ch - w / RATIO) / 2, w };
  Object.assign($('marco').style, { left: marco.x + 'px', top: marco.y + 'px', width: w + 'px', height: w / RATIO + 'px' });
}
addEventListener('resize', colocarMarco);
colocarMarco();

// El marco en píxeles del vídeo (que se ve con object-fit: cover).
function marcoEnVideo() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw) return null;
  const s = Math.max(escena.clientWidth / vw, escena.clientHeight / vh);
  const ox = (escena.clientWidth - vw * s) / 2;
  const oy = (escena.clientHeight - vh * s) / 2;
  return { x: (marco.x - ox) / s, y: (marco.y - oy) / s, w: marco.w / s, h: marco.w / RATIO / s, vw, vh };
}

// ---- Índice de ilustraciones, en segundo plano ---------------------------------
const trabajador = new Worker(new URL('trabajador.js', import.meta.url), { type: 'module' });
const esperas = new Map();
let nombresArte = [];
let numArte = new Map();
let idPeticion = 0;
const mb = (b) => (b / 1e6).toFixed(1).replace('.', ',') + ' MB';

trabajador.onmessage = ({ data }) => {
  if (data.tipo === 'progreso') {
    $('indiceTxt').textContent = `Descargando el índice de ilustraciones: ${mb(data.van)}${data.total ? ' de ' + mb(data.total) : ''}. Ya puedes grabar.`;
    if (data.total) $('indiceBarra').value = data.van / data.total;
  } else if (data.tipo === 'listo') {
    nombresArte = data.nombres;
    numArte = new Map(nombresArte.map((n, i) => [n, i]));
    est.arte = data;
    $('indiceTxt').textContent = `Índice listo: ${data.n.toLocaleString('es')} ilustraciones (${mb(data.bytes)}${data.guardado ? ', ya guardado' : ''}).`;
    $('indiceBarra').hidden = true;
    // Lo que se analizó solo con el título se repasa ahora con la ilustración.
    for (const t of est.tomas) if (t.sinArte && !t.manual && t.res && t.res.estado !== 'segura') encolar(t);
  } else if (data.tipo === 'fallo') {
    falloArte(data.error);
  } else if (data.tipo === 'resultado') {
    esperas.get(data.id)?.(data);
    esperas.delete(data.id);
  }
};
trabajador.onerror = (e) => falloArte(e.message || 'el navegador no lo admite');
function falloArte(error) {
  est.arteFallo = error;
  $('indiceTxt').textContent = `No se ha podido cargar el índice (${error}). De momento se busca solo por título; recarga para reintentar.`;
  $('indiceBarra').hidden = true;
  for (const f of esperas.values()) f({ cartas: [], postura: null, ms: 0 });
  esperas.clear();
}
function pedirArte(foto, extra = {}) {
  return new Promise((ok) => {
    const id = ++idPeticion;
    esperas.set(id, ok);
    trabajador.postMessage({ id, foto: foto.blob, guia: foto.guia, ...extra });
  });
}

// ---- Diccionario y OCR ---------------------------------------------------------
const cargarDic = fetch('../names.json')
  .then((r) => {
    if (!r.ok) throw new Error('names.json: HTTP ' + r.status);
    return r.json();
  })
  .then((d) => {
    est.dic = buildIndex(d);
  });
cargarDic.catch(() => {});

let ocrListo = null;
function prepararOcr() {
  ocrListo ??= (async () => {
    const w = await Tesseract.createWorker(['eng'], 1);
    await w.setParameters({ preserve_interword_spaces: '1' });
    est.ocr = w;
  })().catch((e) => {
    ocrListo = null;
    throw e;
  });
  return ocrListo;
}

// Recorta el título enderezado según la postura de la carta, como texto oscuro sobre blanco.
function recortarTitulo(bmp, postura, invertir, T, W) {
  const e = esquinas(postura);
  const punto = (u, v) => [0, 1].map((k) => (1 - u) * (1 - v) * e[k] + u * (1 - v) * e[2 + k] + u * v * e[4 + k] + (1 - u) * v * e[6 + k]);
  const a = punto(T.x, T.y);
  const b = punto(T.x + T.w, T.y);
  const c = punto(T.x, T.y + T.h);
  const H = Math.round((W * T.h) / RATIO / T.w);
  const PAD = 14;
  // Transformación que lleva a→(0,0), b→(W,0), c→(0,H).
  const M = new DOMMatrix([(b[0] - a[0]) / W, (b[1] - a[1]) / W, (c[0] - a[0]) / H, (c[1] - a[1]) / H, a[0], a[1]]).inverse();
  const l = document.createElement('canvas');
  l.width = W;
  l.height = H;
  const x = l.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.setTransform(M);
  x.drawImage(bmp, 0, 0);
  const im = x.getImageData(0, 0, W, H);
  const d = im.data;
  const hist = new Uint32Array(256);
  let suma = 0;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    hist[d[i]]++;
    suma += d[i];
  }
  const corte = W * H * 0.02;
  let lo = 0;
  let hi = 255;
  for (let s = 0; lo < 255 && (s += hist[lo]) < corte; ) lo++;
  for (let s = 0; hi > 0 && (s += hist[hi]) < corte; ) hi--;
  const oscuro = (suma / (W * H) - lo) / Math.max(1, hi - lo) < 0.45;
  for (let i = 0; i < d.length; i += 4) {
    let g = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / Math.max(1, hi - lo)));
    if (oscuro !== invertir) g = 255 - g;
    d[i] = d[i + 1] = d[i + 2] = g;
    d[i + 3] = 255;
  }
  x.putImageData(im, 0, 0);
  const p = document.createElement('canvas');
  p.width = W + PAD * 2;
  p.height = H + PAD * 2;
  const px = p.getContext('2d');
  px.fillStyle = '#fff';
  px.fillRect(0, 0, p.width, p.height);
  px.drawImage(l, PAD, PAD);
  return p;
}

async function leerTitulo(foto, postura) {
  const bmp = await createImageBitmap(foto.blob);
  const g = foto.guia;
  const deMarco = [g.x + g.w / 2, g.y + g.w / RATIO / 2, g.w, 0, 0, 0];
  let mejor = { texto: '', lista: [] };
  await est.ocr.setParameters({ tessedit_pageseg_mode: postura ? '7' : '6' });
  for (const inv of [false, true]) {
    const recorte = postura
      ? recortarTitulo(bmp, postura, inv, TITULO, OCR_ANCHO)
      : recortarTitulo(bmp, deMarco, inv, FRANJA_ALTA, OCR_ANCHO * 1.4);
    const { data } = await est.ocr.recognize(recorte);
    for (const linea of (data.text || '').split('\n')) {
      const texto = linea.replace(/\s+/g, ' ').trim();
      const lista = titulosParecidos(est.dic, texto);
      if (!mejor.texto || (lista[0]?.s ?? 0) > (mejor.lista[0]?.s ?? 0)) mejor = { texto, lista };
    }
    if ((mejor.lista[0]?.s ?? 0) >= 0.85) break;
  }
  bmp.close();
  return mejor;
}

// ---- Análisis de una toma --------------------------------------------------------
async function analizar(toma) {
  if (toma.manual || toma.quitada) return; // ya la ha revisado la persona
  const t0 = performance.now();
  const arte = new Map();
  const titulos = new Map();
  const textos = [];
  const sumarArte = (r) => {
    for (const c of r.cartas) {
      const n = nombresArte[c.nombre];
      if (c.s > (arte.get(n) ?? 0)) arte.set(n, c.s);
    }
  };
  const conArte = !!est.arte;
  const fotos = (await Promise.all(toma.fotos.map((f) => f.imagen))).filter(Boolean).sort((a, b) => b.nit - a.nit);
  toma.foto = fotos[0] || null;
  let res = { estado: 'nada', nombre: null, via: null, opciones: [] };
  let msArte = 0;
  let msOcr = 0;

  const mirar = async (foto, vuelta) => {
    let postura = null;
    if (conArte) {
      const r = await pedirArte(foto, { vuelta });
      msArte += r.ms;
      sumarArte(r);
      if (r.cartas[0]?.s >= ARTE_BAJO) postura = r.postura;
    }
    const t1 = performance.now();
    const leido = await leerTitulo(foto, postura);
    msOcr += performance.now() - t1;
    textos.push(leido.texto);
    for (const x of leido.lista) {
      const n = est.dic.names[x.idx];
      if (x.s > (titulos.get(n)?.s ?? 0)) titulos.set(n, x);
    }
    // Lo que propone el título también se compara con la ilustración, aunque el barrido no lo encontrara.
    const porVer = leido.lista.map((x) => est.dic.names[x.idx]).filter((n) => numArte.has(n) && !(arte.get(n) >= ARTE_BAJO));
    if (conArte && porVer.length) {
      const r = await pedirArte(foto, { nombres: porVer.map((n) => numArte.get(n)), postura });
      msArte += r.ms;
      sumarArte(r);
    }
    res = decidir(arte, titulos);
  };
  for (const f of fotos) {
    await mirar(f, false);
    if (res.estado === 'segura') break;
  }
  if (conArte && fotos[0] && res.estado === 'nada') await mirar(fotos[0], true); // ¿carta del revés?

  toma.sinArte = !conArte;
  toma.res = res;
  toma.idioma = titulos.get(res.nombre)?.lang || null;
  toma.nombre = res.nombre;
  toma.detalle = {
    textos,
    arte: [...arte].sort((a, b) => b[1] - a[1]).slice(0, 3),
    titulo: [...titulos].sort((a, b) => b[1].s - a[1].s).slice(0, 2).map(([n, x]) => [n, x.s]),
    msArte: Math.round(msArte),
    msOcr: Math.round(msOcr),
    ms: Math.round(performance.now() - t0),
  };
}

function encolar(toma) {
  if (!est.cola.includes(toma)) est.cola.push(toma);
  if (!est.grabando) pintar();
  vaciarCola();
}
async function vaciarCola() {
  if (est.analizando) return;
  est.analizando = true;
  try {
    await cargarDic;
    await prepararOcr();
    while (est.cola.length) {
      const toma = est.cola[0];
      // Un fallo con una carta no debe dejar sin analizar las demás.
      try {
        await analizar(toma);
      } catch (e) {
        toma.res ??= { estado: 'nada', nombre: null, via: null, opciones: [] };
        toma.detalle = { error: String((e && e.message) || e) };
      }
      est.cola.shift();
      pintar();
    }
  } catch (e) {
    est.falloOcr = e;
    decir(`No se ha podido cargar el lector de títulos (${(e && e.message) || e}). Comprueba la conexión y pulsa «Reintentar el análisis».`);
  }
  est.analizando = false;
  pintar();
}

// ---- Grabación ---------------------------------------------------------------------
const lienzo = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c.getContext('2d', { willReadFrequently: true });
};
const cMini = lienzo(MW, MH);
const cNit = lienzo(240, 200);
let seg = null;

function guardarFoto(m, nit) {
  const x = Math.max(0, m.x - m.w * MARGEN);
  const y = Math.max(0, m.y - m.w * MARGEN);
  const w = Math.min(m.vw, m.x + m.w * (1 + MARGEN)) - x;
  const h = Math.min(m.vh, m.y + m.h + m.w * MARGEN) - y;
  const k = Math.min(1, 1400 / w);
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d').drawImage(video, x, y, w, h, 0, 0, c.width, c.height);
  return new Promise((ok) =>
    c.toBlob((blob) => ok(blob && { blob, nit, guia: { x: (m.x - x) * k, y: (m.y - y) * k, w: m.w * k } }), 'image/jpeg', 0.92)
  );
}

function muestrear() {
  const m = marcoEnVideo();
  if (!m || video.readyState < 2) return;
  cMini.imageSmoothingQuality = 'high';
  cMini.drawImage(video, m.x, m.y, m.w, m.h, 0, 0, MW, MH);
  // La nitidez se mide a resolución casi nativa, en la parte alta de la carta (título e ilustración).
  cNit.drawImage(video, m.x + m.w * 0.12, m.y + m.h * 0.05, m.w * 0.5, m.w * 0.42, 0, 0, 240, 200);
  const nit = nitidez(cNit.getImageData(0, 0, 240, 200).data, 240, 200);
  const { foto, cerrada } = seg.paso(performance.now(), miniatura(cMini.getImageData(0, 0, MW, MH).data), nit);
  if (foto) {
    foto.toma.fotos[foto.hueco].imagen = guardarFoto(m, nit);
    if (!est.tomas.includes(foto.toma)) {
      est.tomas.push(foto.toma);
      navigator.vibrate?.(30);
    }
  }
  if (cerrada) encolar(cerrada);
  $('marco').classList.toggle('lista', !!seg.toma && seg.toma.fotos.length > 0);
  $('aviso').textContent = `${plural(est.tomas.length, 'toma')} · ${seg.toma ? 'capturada, pasa la siguiente' : 'esperando a que esté quieta'}`;
}

let reloj = null;
function empezar() {
  seg = new Segmentador();
  est.grabando = true;
  est.t0 = performance.now();
  reloj = setInterval(muestrear, MUESTREO_MS);
  $('aviso').hidden = false;
  $('grabar').textContent = 'Terminar';
  $('grabar').classList.add('grabando');
  $('grabar').disabled = false;
  $('archivoBtn').hidden = true;
  decir('Pasa las cartas una a una. Cuando el marco se ponga verde, la carta está capturada.');
}
let pantalla = null;
function terminar() {
  if (!est.grabando) return;
  est.grabando = false;
  clearInterval(reloj);
  const c = seg.cerrar();
  if (c) encolar(c);
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  pantalla?.release().catch(() => {});
  $('marco').classList.remove('lista');
  $('aviso').hidden = true;
  $('grabar').textContent = 'Grabar más cartas';
  $('grabar').classList.remove('grabando');
  $('archivoBtn').hidden = false;
  pintar();
}

$('grabar').addEventListener('click', async () => {
  if (est.grabando) return terminar();
  $('grabar').disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('el navegador no da acceso a la cámara');
    const s = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    video.removeAttribute('src');
    video.srcObject = s;
    await video.play();
    s.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    pantalla = (await navigator.wakeLock?.request('screen').catch(() => null)) || null;
    empezar();
  } catch (e) {
    $('grabar').disabled = false;
    decir(e.name === 'NotAllowedError' ? 'Permiso de cámara denegado. Actívalo en los ajustes del sitio.' : 'No se ha podido abrir la cámara: ' + e.message);
  }
});
$('archivo').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  try {
    video.srcObject = null;
    video.src = URL.createObjectURL(f);
    await video.play();
    empezar();
    decir('Recorriendo el vídeo…');
  } catch (e) {
    decir('El navegador no puede abrir ese vídeo: ' + e.message);
  }
});
video.addEventListener('ended', terminar);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) terminar(); // al salir de la página la cámara se detiene
});

// ---- Resultados ----------------------------------------------------------------------
// Dos tomas seguidas de la misma carta pueden ser otra copia o un temblor de la cámara: se pregunta,
// porque juntarlas sin avisar haría perder copias.
function clasificar() {
  const listas = { dudosas: [], seguras: [], vacias: [] };
  let previa = null;
  for (const t of est.tomas) {
    if (!t.res || t.quitada) continue;
    t.repetida = false;
    if (!t.manual) {
      if (t.res.estado === 'nada') {
        listas.vacias.push(t);
        continue;
      }
      t.repetida = !!previa && previa.nombre === t.nombre;
    }
    previa = t;
    (t.manual || (t.res.estado === 'segura' && !t.repetida) ? listas.seguras : listas.dudosas).push(t);
  }
  return listas;
}

const nombreEs = (en) => {
  const i = est.dic ? est.dic.names.indexOf(en) : -1;
  return i >= 0 ? est.dic.esByIdx.get(i) || null : null;
};
const visible = (t) => (t.idioma === 'es' && nombreEs(t.nombre)) || t.nombre;

const urls = new Map();
const urlFoto = (t) => {
  if (!t.foto) return '';
  if (!urls.has(t.foto)) urls.set(t.foto, URL.createObjectURL(t.foto.blob));
  return urls.get(t.foto);
};

function fila(t, clase) {
  const li = document.createElement('li');
  li.className = clase;
  const b = document.createElement('button');
  b.type = 'button';
  const img = document.createElement('img');
  img.alt = '';
  img.src = urlFoto(t);
  const caja = document.createElement('span');
  const nom = document.createElement('b');
  nom.textContent = clase === 'vacia' ? 'Sin reconocer' : visible(t);
  const sub = document.createElement('small');
  sub.textContent =
    clase === 'vacia'
      ? 'Toca para buscarla'
      : t.repetida
        ? 'Igual que la anterior: ¿es otra copia?'
        : t.manual
          ? 'Revisada por ti'
          : (clase === 'dudosa' ? 'Revísala · por ' : 'Por ') + t.res.via;
  caja.append(nom, sub);
  b.append(img, caja);
  b.addEventListener('click', () => abrirFicha(t));
  li.append(b);
  return li;
}

function pintar() {
  const l = clasificar();
  const caja = $('listas');
  caja.replaceChildren();
  for (const [titulo, tomas, clase] of [
    ['Dudosas', l.dudosas, 'dudosa'],
    ['Reconocidas', l.seguras, 'segura'],
    ['Sin reconocer', l.vacias, 'vacia'],
  ]) {
    if (!tomas.length) continue;
    const h = document.createElement('h2');
    h.textContent = `${titulo} (${tomas.length})`;
    const ul = document.createElement('ul');
    ul.append(...tomas.map((t) => fila(t, clase)));
    caja.append(h, ul);
  }
  if (est.falloOcr && !est.analizando && est.cola.length) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Reintentar el análisis';
    b.addEventListener('click', () => {
      est.falloOcr = null;
      vaciarCola();
    });
    caja.prepend(b);
  }
  $('copiar').hidden = !(l.dudosas.length + l.seguras.length);
  $('informe').hidden = !est.tomas.length;
  $('fotos').hidden = !est.tomas.some((t) => t.foto);
  if (est.grabando || est.falloOcr) return;
  if (est.cola.length) decir(`Analizando: ${plural(est.cola.length, 'carta')} por mirar…`);
  else if (est.tomas.length) {
    const partes = [plural(l.seguras.length, 'reconocida')];
    if (l.dudosas.length) partes.push(`${plural(l.dudosas.length, 'dudosa')} por revisar`);
    if (l.vacias.length) partes.push(`${l.vacias.length} sin reconocer`);
    decir(`Terminado: ${partes.join(', ')}.`);
  } else decir('No se ha capturado ninguna carta. Déjalas quietas un segundo dentro del marco.');
}

// ---- Ficha para revisar -----------------------------------------------------------------
let abierta = null;
function boton(texto, f) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'sec';
  b.textContent = texto;
  b.addEventListener('click', f);
  return b;
}
const etiqueta = (en) => {
  const es = nombreEs(en);
  return es ? `${en} · ${es}` : en;
};
function elegir(nombre) {
  Object.assign(abierta, { nombre, manual: true });
  $('ficha').close();
  pintar();
}
function abrirFicha(t) {
  abierta = t;
  $('fichaTit').textContent = t.nombre ? etiqueta(t.nombre) : 'Sin reconocer';
  $('fichaFoto').src = urlFoto(t);
  $('fichaRefFig').hidden = !t.nombre;
  $('fichaRef').removeAttribute('src');
  if (t.nombre) {
    $('fichaRef').alt = t.nombre;
    $('fichaRef').src = 'https://api.scryfall.com/cards/named?format=image&version=normal&exact=' + encodeURIComponent(t.nombre);
  }
  $('fichaOk').hidden = !t.nombre;
  $('fichaOk').textContent = t.repetida ? 'Sí, es otra copia' : 'Es correcta';
  $('fichaOpc').replaceChildren(
    ...t.res.opciones.filter((n) => n !== t.nombre).map((n) => boton('Es ' + etiqueta(n), () => elegir(n)))
  );
  $('buscar').value = '';
  $('sugerencias').replaceChildren();
  $('ficha').showModal();
}
$('fichaOk').addEventListener('click', () => elegir(abierta.nombre));
$('fichaCerrar').addEventListener('click', () => $('ficha').close());
$('fichaQuitar').addEventListener('click', () => {
  abierta.quitada = true;
  $('ficha').close();
  pintar();
});
$('buscar').addEventListener('input', () => {
  const q = norm($('buscar').value);
  const nombres = new Set();
  if (q.length >= 2 && est.dic) {
    const puestos = [];
    for (const cubo of est.dic.byLen.values()) {
      for (const e of cubo) {
        const p = e.key.indexOf(q);
        if (p >= 0) puestos.push([p === 0 ? 0 : 1, e.key.length, e.idx]);
      }
    }
    puestos.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const p of puestos) {
      if (nombres.size >= 6) break;
      nombres.add(est.dic.names[p[2]]);
    }
    if (!nombres.size) titulosParecidos(est.dic, $('buscar').value, 6).forEach((x) => nombres.add(est.dic.names[x.idx]));
  }
  $('sugerencias').replaceChildren(...[...nombres].map((n) => boton(etiqueta(n), () => elegir(n))));
});

// ---- Copiar ------------------------------------------------------------------------------
async function copiar(id, texto) {
  let ok = true;
  try {
    await navigator.clipboard.writeText(texto);
  } catch (_) {
    ok = false;
  }
  $(id).textContent = ok ? 'Copiado ✔' : 'No se pudo copiar';
  setTimeout(() => {
    $(id).textContent = COPIAR[id];
  }, 2000);
}
$('copiar').addEventListener('click', () => {
  const l = clasificar();
  const n = new Map();
  for (const t of est.tomas) if (l.seguras.includes(t) || l.dudosas.includes(t)) n.set(t.nombre, (n.get(t.nombre) || 0) + 1);
  copiar('copiar', [...n].map(([k, v]) => `${v} ${k}`).join('\n'));
});
function informe() {
  const l = clasificar();
  const f = (x) => x.map(([n, s]) => `${n} ${s.toFixed(2)}`).join(', ') || '—';
  return [
    `Escáner MTG ${VERSION} — informe`,
    `Navegador: ${navigator.userAgent}`,
    `Índice: ${est.arte ? `${est.arte.n} ilustraciones, ${est.arte.fecha}` : est.arteFallo || 'sin descargar'}`,
    `Tomas: ${est.tomas.length} · reconocidas ${l.seguras.length} · dudosas ${l.dudosas.length} · sin reconocer ${l.vacias.length}`,
    ...est.tomas.map((t, i) => {
      const d = t.detalle || {};
      if (d.error) return `${i + 1}. ERROR ${d.error}`;
      const auto = t.res ? `${t.res.nombre || '—'} (${t.res.estado}, ${t.res.via || '—'})` : 'sin analizar';
      const mano = t.quitada ? ' → quitada a mano' : t.manual ? (t.nombre === t.res.nombre ? ' → confirmada' : ` → corregida: ${t.nombre}`) : '';
      return `${i + 1}. ${auto}${mano} · leído ${JSON.stringify(d.textos)} · título: ${f(d.titulo || [])} · ilustración: ${f(d.arte || [])} · ${t.fotos.length} fotos · cambio ${Math.round(t.cambio)} · ${d.msArte}+${d.msOcr} ms`;
    }),
  ].join('\n');
}
$('informe').addEventListener('click', () => copiar('informe', informe()));

// Una sola imagen con las fotos numeradas como en el informe, para ver por qué falla una carta.
$('fotos').addEventListener('click', async () => {
  const con = est.tomas.map((t, i) => [t, i + 1]).filter(([t]) => t.foto).slice(-24);
  const W = 420;
  const H = 590;
  const cols = Math.min(4, con.length);
  const c = document.createElement('canvas');
  c.width = cols * W;
  c.height = Math.ceil(con.length / cols) * H;
  const x = c.getContext('2d');
  x.font = 'bold 34px sans-serif';
  x.lineWidth = 3;
  for (const [k, [t, num]] of con.entries()) {
    const bmp = await createImageBitmap(t.foto.blob);
    const e = Math.min(W / bmp.width, H / bmp.height);
    const px = (k % cols) * W;
    const py = Math.floor(k / cols) * H;
    x.drawImage(bmp, px, py, bmp.width * e, bmp.height * e);
    const g = t.foto.guia;
    x.strokeStyle = '#ffd23f';
    x.strokeRect(px + g.x * e, py + g.y * e, g.w * e, (g.w / RATIO) * e);
    x.fillStyle = '#ffd23f';
    x.fillText(String(num), px + 10, py + 38);
    bmp.close();
  }
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'escaner-fotos.jpg';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

// La primera carta no debería esperar a que baje el lector de títulos.
prepararOcr().catch(() => {});
