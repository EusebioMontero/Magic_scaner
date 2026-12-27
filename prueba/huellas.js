// huellas.js — huella de la ilustración y búsqueda en el índice. Sin DOM: se prueba con Node.
//
// La huella es la zona de la ilustración reducida a 24×18 celdas de brillo y 8×6 de color, normalizada
// para que no dependa de la luz y comprimida con PCA a unos pocos bytes. build_huellas.py hace
// exactamente las mismas cuentas al generar el índice: si cambias algo aquí, cámbialo también allí.

export const VENTANA = { x0: 0.07, y0: 0.11, x1: 0.93, y1: 0.56 }; // fracción de la carta
export const GX = 24;
export const GY = 18;
export const D = GX * GY + 2 * (GX / 3) * (GY / 3);
const PESO_COLOR = 2;
export const RATIO = 63 / 88;

// ---- Lectura del índice ------------------------------------------------------
// Formato: 'HUE1' · u32 longitud del JSON · JSON · (relleno a 4) · media f32[D] · base f32[dims·D]
//          · nombre de cada huella u16[n] · huellas i8[n·dims]
export function leerIndice(buffer) {
  const dv = new DataView(buffer);
  if (dv.getUint32(0, false) !== 0x48554531) throw new Error('índice de huellas no válido');
  const largo = dv.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, largo)));
  if (meta.D !== D) throw new Error('índice de huellas de otra versión');
  const { n, dims, corta } = meta;
  let p = (8 + largo + 3) & ~3;
  const media = new Float32Array(buffer, p, D);
  p += D * 4;
  const base = new Float32Array(buffer, p, dims * D);
  p += dims * D * 4;
  const nombre = new Uint16Array(buffer, p, n);
  p += n * 2;
  const datos = new Int8Array(buffer, p, n * dims);
  // Copia compacta de las primeras dimensiones, para el primer barrido.
  const cortos = new Int8Array(n * corta);
  const invCorta = new Float32Array(n);
  const inv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < dims; k++) {
      const v = datos[i * dims + k];
      s += v * v;
      if (k < corta) cortos[i * corta + k] = v;
      if (k === corta - 1) invCorta[i] = 1 / Math.sqrt(s || 1);
    }
    inv[i] = 1 / Math.sqrt(s || 1);
  }
  const porNombre = new Map();
  for (let i = 0; i < n; i++) {
    const l = porNombre.get(nombre[i]);
    if (l) l.push(i);
    else porNombre.set(nombre[i], [i]);
  }
  return { ...meta, media, base, nombre, datos, cortos, inv, invCorta, porNombre };
}

// ---- Huella ------------------------------------------------------------------
const crudo = new Float32Array(D);

const RADIO = 3; // celdas alrededor para el contraste local
const blur = new Float32Array(GX * GY);
const dif2 = new Float32Array(GX * GY);
const paso1 = new Float32Array(GX * GY);
// Media de cada celda con las que tiene a RADIO o menos (menos vecinas en los bordes).
function caja(a, out) {
  for (let i = 0; i < GX; i++) {
    let s = 0;
    let n = 0;
    for (let j = -RADIO; j < GY; j++) {
      if (j + RADIO < GY) { s += a[(j + RADIO) * GX + i]; n++; }
      if (j - RADIO - 1 >= 0) { s -= a[(j - RADIO - 1) * GX + i]; n--; }
      if (j >= 0) paso1[j * GX + i] = s / n;
    }
  }
  for (let j = 0; j < GY; j++) {
    let s = 0;
    let n = 0;
    for (let i = -RADIO; i < GX; i++) {
      if (i + RADIO < GX) { s += paso1[j * GX + i + RADIO]; n++; }
      if (i - RADIO - 1 >= 0) { s -= paso1[j * GX + i - RADIO - 1]; n--; }
      if (i >= 0) out[j * GX + i] = s / n;
    }
  }
}

// img: { data RGBA, w, h }. esq: esquinas de la carta [x,y]×4 (sup. izq., sup. der., inf. der., inf. izq.).
export function describir(img, esq, out = crudo) {
  const { data, w, h } = img;
  const nY = GX * GY;
  const cx = GX / 3;
  const nC = cx * (GY / 3);
  out.fill(0);
  for (let j = 0; j < GY; j++) {
    for (let i = 0; i < GX; i++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let s = 0; s < 4; s++) {
        const u = VENTANA.x0 + ((i + 0.25 + 0.5 * (s & 1)) / GX) * (VENTANA.x1 - VENTANA.x0);
        const v = VENTANA.y0 + ((j + 0.25 + 0.5 * (s >> 1)) / GY) * (VENTANA.y1 - VENTANA.y0);
        const a0 = (1 - u) * (1 - v);
        const a1 = u * (1 - v);
        const a2 = u * v;
        const a3 = (1 - u) * v;
        let x = a0 * esq[0] + a1 * esq[2] + a2 * esq[4] + a3 * esq[6] - 0.5;
        let y = a0 * esq[1] + a1 * esq[3] + a2 * esq[5] + a3 * esq[7] - 0.5;
        x = x < 0 ? 0 : x > w - 1.001 ? w - 1.001 : x;
        y = y < 0 ? 0 : y > h - 1.001 ? h - 1.001 : y;
        const xi = x | 0;
        const yi = y | 0;
        const fx = x - xi;
        const fy = y - yi;
        const o = (yi * w + xi) * 4;
        const q = o + w * 4;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        r += data[o] * w00 + data[o + 4] * w10 + data[q] * w01 + data[q + 4] * w11;
        g += data[o + 1] * w00 + data[o + 5] * w10 + data[q + 1] * w01 + data[q + 5] * w11;
        b += data[o + 2] * w00 + data[o + 6] * w10 + data[q + 2] * w01 + data[q + 6] * w11;
      }
      const Y = (0.299 * r + 0.587 * g + 0.114 * b) / 4;
      out[j * GX + i] = Y;
      const c = ((j / 3) | 0) * cx + ((i / 3) | 0);
      out[nY + c] += (b / 4 - Y) / 9;
      out[nY + nC + c] += (r / 4 - Y) / 9;
    }
  }
  // Contraste local: un reflejo o una sombra solo estropean su zona, no toda la huella.
  caja(out, blur);
  for (let i = 0; i < nY; i++) {
    out[i] -= blur[i];
    dif2[i] = out[i] * out[i];
  }
  caja(dif2, blur);
  for (let i = 0; i < nY; i++) out[i] /= Math.sqrt(Math.max(0, blur[i])) + 6;
  let norma = 0;
  for (let c = 0; c < 2; c++) {
    let m = 0;
    for (let i = 0; i < nC; i++) m += out[nY + c * nC + i];
    m /= nC;
    for (let i = 0; i < nC; i++) out[nY + c * nC + i] = (out[nY + c * nC + i] - m) * (PESO_COLOR / 30);
  }
  for (let i = 0; i < D; i++) {
    norma += out[i] * out[i];
  }
  norma = 1 / Math.sqrt(norma || 1);
  for (let i = 0; i < D; i++) out[i] *= norma;
  return out;
}

function proyectar(ind, x, dims, out) {
  const { base, media } = ind;
  let s = 0;
  for (let k = 0; k < dims; k++) {
    let v = 0;
    const o = k * D;
    for (let i = 0; i < D; i++) v += base[o + i] * (x[i] - media[i]);
    out[k] = v;
    s += v * v;
  }
  s = 1 / Math.sqrt(s || 1);
  for (let k = 0; k < dims; k++) out[k] *= s;
  return out;
}

// ---- Postura de la carta: centro, ancho, giro y 4 correcciones de esquina ------
export function esquinas(p, out = new Float64Array(8)) {
  const [cx, cy, w, giro] = p;
  const c = Math.cos(giro);
  const s = Math.sin(giro);
  const h = w / RATIO;
  for (let i = 0; i < 4; i++) {
    const x = ((i === 1 || i === 2 ? 0.5 : -0.5) + (p[4] || 0) * (i === 1 || i === 2 ? 1 : -1) * (i > 1 ? 1 : -1)) * w;
    const y = ((i > 1 ? 0.5 : -0.5) + (p[5] || 0) * (i > 1 ? 1 : -1) * (i === 1 || i === 2 ? 1 : -1)) * h;
    out[i * 2] = cx + x * c - y * s;
    out[i * 2 + 1] = cy + x * s + y * c;
  }
  return out;
}

function barrer(datos, dims, inv, n, q, k) {
  // Devuelve los k mejores [índice, coseno], de mayor a menor.
  const idx = new Int32Array(k).fill(-1);
  const val = new Float32Array(k).fill(-2);
  for (let i = 0, o = 0; i < n; i++, o += dims) {
    let s = 0;
    for (let d = 0; d < dims; d += 4) {
      s += q[d] * datos[o + d] + q[d + 1] * datos[o + d + 1] + q[d + 2] * datos[o + d + 2] + q[d + 3] * datos[o + d + 3];
    }
    s *= inv[i];
    if (s > val[k - 1]) {
      let j = k - 1;
      while (j > 0 && val[j - 1] < s) {
        val[j] = val[j - 1];
        idx[j] = idx[j - 1];
        j--;
      }
      val[j] = s;
      idx[j] = i;
    }
  }
  return { idx, val };
}

const tmpEsq = new Float64Array(8);

// Ajusta la postura para que la carta se parezca lo máximo posible a la huella `e`.
function ajustar(ind, img, e, p0, rondas = 4) {
  const { dims, datos, inv } = ind;
  const q = new Float32Array(dims);
  const puntuar = (p) => {
    proyectar(ind, describir(img, esquinas(p, tmpEsq)), dims, q);
    let s = 0;
    const o = e * dims;
    for (let d = 0; d < dims; d++) s += q[d] * datos[o + d];
    return s * inv[e];
  };
  let p = [...p0];
  while (p.length < 6) p.push(0);
  let mejor = puntuar(p);
  const paso = [p[2] * 0.03, p[2] * 0.03, p[2] * 0.03, 0.03, 0.012, 0.012];
  for (let r = 0; r < rondas; r++) {
    for (let k = 0; k < 6; k++) {
      let mejora = false;
      for (const signo of [1, -1]) {
        for (let v = 0; v < 3; v++) {
          const t = [...p];
          t[k] += signo * paso[k];
          if (Math.abs(t[4]) > 0.06 || Math.abs(t[5]) > 0.06) break;
          const s = puntuar(t);
          if (s <= mejor) break;
          mejor = s;
          p = t;
          mejora = true;
        }
        if (mejora) break;
      }
      if (!mejora) paso[k] *= 0.5;
    }
  }
  return { s: mejor, p };
}

// guia: { x, y, w } del marco dentro de img. Devuelve
// { cartas: [{ nombre, s }] (la mejor primero, un solo elemento por nombre), postura }.
export function reconocer(ind, img, guia, { vuelta = false } = {}) {
  const cerca = barridoDePosturas(ind, img, guia, vuelta, [0.8, 0.89, 0.98], [-0.075, -0.025, 0.025, 0.075]);
  if (cerca.cartas[0]?.s >= SUFICIENTE) return cerca;
  // Con funda se suele encajar la funda en el marco, o alejar el móvil: la carta queda más pequeña y descentrada.
  const lejos = barridoDePosturas(ind, img, guia, vuelta, [0.56, 0.64, 0.72], [-0.12, -0.072, -0.024, 0.024, 0.072, 0.12]);
  return (lejos.cartas[0]?.s ?? 0) > (cerca.cartas[0]?.s ?? 0) ? lejos : cerca;
}

const SUFICIENTE = 0.8; // parecido con el que ya no hace falta buscar más

function barridoDePosturas(ind, img, guia, vuelta, escalas, T) {
  const { n, corta, cortos, invCorta, dims, datos, inv, nombre } = ind;
  const cx = guia.x + guia.w / 2;
  const cy = guia.y + guia.w / RATIO / 2;
  const q = new Float32Array(dims);
  const golpes = new Map(); // huella → { s, p }
  for (const esc of escalas) {
    for (const giro of [-0.1, -0.05, 0, 0.05, 0.1]) {
      for (const dx of T) {
        for (const dy of T) {
          const p = [cx + dx * guia.w, cy + dy * guia.w, guia.w * esc, giro + (vuelta ? Math.PI : 0)];
          proyectar(ind, describir(img, esquinas(p, tmpEsq)), corta, q);
          const { idx, val } = barrer(cortos, corta, invCorta, n, q, 6);
          for (let i = 0; i < 6; i++) {
            const g = golpes.get(idx[i]);
            if (!g || val[i] > g.s) golpes.set(idx[i], { s: val[i], p });
          }
        }
      }
    }
  }
  const lista = [...golpes].sort((a, b) => b[1].s - a[1].s).slice(0, 64);
  let res = lista.map(([e, g]) => ({ e, ...ajustar(ind, img, e, g.p, 1) }));
  res.sort((a, b) => b.s - a.s);
  res = res.slice(0, 20).map((r) => ({ e: r.e, ...ajustar(ind, img, r.e, r.p, 2) }));
  res.sort((a, b) => b.s - a.s);
  // Con la postura ya ajustada, un barrido completo recupera lo que el primero dejó fuera.
  const vistos = new Set(res.map((r) => r.e));
  for (const r of res.slice(0, 3)) {
    proyectar(ind, describir(img, esquinas(r.p, tmpEsq)), dims, q);
    for (const e of barrer(datos, dims, inv, n, q, 8).idx) {
      if (e < 0 || vistos.has(e)) continue;
      vistos.add(e);
      res.push({ e, ...ajustar(ind, img, e, r.p, 2) });
    }
  }
  res.sort((a, b) => b.s - a.s);
  res = res.slice(0, 12).map((r) => ({ e: r.e, ...ajustar(ind, img, r.e, r.p, 4) }));
  return resumir(ind, res);
}

function resumir(ind, res) {
  res.sort((a, b) => b.s - a.s);
  const cartas = [];
  const ya = new Set();
  for (const r of res) {
    const nom = ind.nombre[r.e];
    if (ya.has(nom)) continue;
    ya.add(nom);
    cartas.push({ nombre: nom, s: r.s });
  }
  return { cartas, postura: res.length ? res[0].p : null };
}

// Comprueba solo unas cartas concretas (las que propone el título).
export function verificar(ind, img, guia, nombres, postura) {
  const inicios = [];
  if (postura) inicios.push(postura);
  for (const esc of [0.66, 0.76, 0.86, 0.96]) {
    inicios.push([guia.x + guia.w / 2, guia.y + guia.w / RATIO / 2, guia.w * esc, 0]);
  }
  const res = [];
  for (const nom of nombres) {
    let mejor = null;
    // Una tierra básica tiene cientos de ilustraciones: se comprueban unas pocas.
    for (const e of (ind.porNombre.get(nom) || []).slice(0, 12)) {
      for (const p of inicios) {
        const r = ajustar(ind, img, e, p, 4);
        if (!mejor || r.s > mejor.s) mejor = { e, ...r };
      }
    }
    if (mejor) res.push(mejor);
  }
  return resumir(ind, res);
}
