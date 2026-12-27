// fusion.js — junta lo que dice el título con lo que dice la ilustración. Sin DOM.
import { norm, boundedLevenshtein, nameCandidates, cleanOcr } from '../matching.js';

// Los `max` nombres del diccionario más parecidos al texto leído, sin repetir carta.
// A diferencia de lookup(), admite títulos de 3 letras (Opt, Fog…) y devuelve varios.
export function titulosParecidos(index, textoOcr, max = 12, minimo = 0.55) {
  const mejores = new Map(); // idx → { idx, s, lang, clave }
  for (const cand of nameCandidates(cleanOcr(textoOcr))) {
    const q = norm(cand);
    if (q.length < 3) continue;
    const min = q.length < 5 ? 0.99 : minimo; // con tan pocas letras solo vale la coincidencia exacta
    for (let l = Math.max(1, Math.ceil(min * q.length)); l <= Math.floor(q.length / min); l++) {
      const largo = Math.max(q.length, l);
      const k = Math.floor((1 - min) * largo + 1e-9);
      for (const e of index.byLen.get(l) || []) {
        const d = boundedLevenshtein(q, e.key, k);
        if (d > k) continue;
        const s = 1 - d / largo;
        const previo = mejores.get(e.idx);
        if (!previo || s > previo.s) mejores.set(e.idx, { idx: e.idx, s, lang: e.lang, letras: e.key.length });
      }
    }
  }
  return [...mejores.values()].sort((a, b) => b.s - a.s).slice(0, max);
}

const tramo = (x, a, b) => Math.max(0, Math.min(1, (x - a) / (b - a)));

// Umbrales de la ilustración (coseno). Calibrados con vídeos simulados: ver prueba/README.md.
export const ARTE_BAJO = 0.65;
export const ARTE_ALTO = 0.85;

// arte: Map nombre → coseno. titulos: Map nombre → { s, letras, lang }.
// Devuelve { estado: 'segura' | 'dudosa' | 'nada', nombre, via, opciones: [nombre…] }.
export function decidir(arte, titulos) {
  const lista = [];
  for (const nombre of new Set([...arte.keys(), ...titulos.keys()])) {
    const a = tramo(arte.get(nombre) ?? 0, ARTE_BAJO, ARTE_ALTO);
    const ti = titulos.get(nombre);
    // Un título corto se parece a cualquier cosa: pesa menos.
    const t = ti ? tramo(ti.s, 0.55, 0.95) * Math.min(1, ti.letras / 7) : 0;
    lista.push({ nombre, a, t, total: a + t });
  }
  lista.sort((x, y) => y.total - x.total);
  const [m, seg] = lista;
  const opciones = lista.slice(0, 5).filter((x) => x.total > 0.15).map((x) => x.nombre);
  if (!m || m.total < 0.25) return { estado: 'nada', nombre: null, via: null, opciones };
  const margen = m.total - (seg ? seg.total : 0);
  const via = m.a > 0.15 && m.t > 0.3 ? 'título + ilustración' : m.a >= m.t ? 'ilustración' : 'título';
  let segura;
  if (via === 'título + ilustración') segura = m.total >= 0.7 && margen >= 0.2;
  else if (via === 'ilustración') segura = m.a >= 0.6 && margen >= 0.35;
  else segura = m.t >= 0.8 && margen >= 0.3;
  return { estado: segura ? 'segura' : 'dudosa', nombre: m.nombre, via, opciones };
}
