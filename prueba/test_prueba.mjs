// node prueba/test_prueba.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildIndex } from '../matching.js';
import { titulosParecidos, decidir } from './fusion.js';
import { Segmentador, MW, MH } from './segmentos.js';
import { leerIndice, D, describir, esquinas } from './huellas.js';

// Títulos: los cortos solo cuentan si coinciden exactamente, y un nombre español ambiguo da varias cartas.
const ind = buildIndex({ names: ['Opt', 'Fog', 'Lightning Bolt', 'Uno', 'Dos'], es: [['Relámpago', 2], ['Mismo nombre', 3], ['Mismo nombre', 4]] });
assert.equal(ind.names[titulosParecidos(ind, 'Opt')[0].idx], 'Opt');
assert.equal(titulosParecidos(ind, 'Oqt').length, 0);
assert.equal(titulosParecidos(ind, 'Relampago').at(0).lang, 'es');
assert.equal(titulosParecidos(ind, 'Mismo nombre').length, 2);

// Decisión.
const ti = (o) => new Map(Object.entries(o).map(([n, s]) => [n, { s, letras: 14, lang: 'en' }]));
const ar = (o) => new Map(Object.entries(o));
assert.deepEqual([decidir(ar({ A: 0.95, B: 0.6 }), ti({ A: 0.9 }))].map((r) => [r.nombre, r.estado])[0], ['A', 'segura']);
assert.equal(decidir(ar({ A: 0.95, B: 0.6 }), ti({})).estado, 'segura');
assert.equal(decidir(ar({ A: 0.7, B: 0.68 }), ti({})).estado === 'segura', false);
assert.equal(decidir(ar({ A: 0.95 }), ti({ B: 1 })).estado, 'dudosa'); // se contradicen
assert.equal(decidir(ar({ A: 0.8, B: 0.8 }), ti({ B: 1 })).nombre, 'B');
assert.equal(decidir(ar({ A: 0.5 }), ti({})).estado, 'nada');

// Segmentos: quieta, cambio, quieta → dos tomas; un cambio leve no parte la toma.
const s = new Segmentador();
const m = (v) => Float32Array.from({ length: MW * MH }, (_, i) => (i % 2 ? v : -v));
const tomas = [];
let t = 0;
const dar = (v, n) => {
  for (let i = 0; i < n; i++) {
    const r = s.paso((t += 110), m(v), 100 + i);
    if (r.cerrada) tomas.push(r.cerrada);
  }
};
dar(60, 6);
dar(65, 4);
dar(10, 1);
dar(-40, 6);
tomas.push(s.cerrar());
assert.equal(tomas.length, 2);
assert.ok(tomas.every((x) => x.fotos.length >= 1));

// El índice publicado se puede leer y sus nombres son los del diccionario.
const gz = gunzipSync(readFileSync(new URL('huellas.bin.gz', import.meta.url)));
const h = leerIndice(gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.length));
assert.ok(h.n > 50000);
const dic = new Set(JSON.parse(readFileSync(new URL('../names.json', import.meta.url))).names);
assert.ok(h.nombres.filter((n) => dic.has(n)).length / h.nombres.length > 0.9);
// La huella no depende del brillo general.
const img = (k) => ({ w: 60, h: 84, data: Uint8ClampedArray.from({ length: 60 * 84 * 4 }, (_, i) => k * (60 + 50 * Math.sin(i / 97) + 40 * Math.cos(i / 1009))) });
const e = esquinas([30, 42, 56, 0]);
const a = describir(img(1), e, new Float32Array(D));
const b = describir(img(1.3), e, new Float32Array(D));
assert.ok(a.reduce((x, v, i) => x + v * b[i], 0) > 0.98);
console.log('ok');
