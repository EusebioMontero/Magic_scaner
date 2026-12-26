// segmentos.js — separa las cartas de un vídeo a partir de miniaturas del marco. Sin DOM.
//
// Una "toma" empieza cuando la imagen se queda quieta y termina cuando cambia. De cada toma se
// guardan las imágenes más nítidas; reconocerlas es trabajo de después.

export const MW = 24;
export const MH = 34;

const QUIETO = 9; // diferencia (0-255) entre miniaturas seguidas para dar la imagen por quieta
const CAMBIO = 20; // diferencia con el inicio de la toma que indica que ya es otra carta
const FOTOS = 3;
const SEPARACION = 250; // ms mínimos entre dos fotos de la misma toma

// Miniatura en grises sin el brillo medio, para que un cambio de exposición no cuente como carta nueva.
export function miniatura(rgba) {
  const g = new Float32Array(MW * MH);
  let m = 0;
  for (let i = 0; i < g.length; i++) {
    g[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    m += g[i];
  }
  m /= g.length;
  for (let i = 0; i < g.length; i++) g[i] -= m;
  return g;
}

export function diferencia(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

// Nitidez: energía de los detalles finos en un recorte RGBA.
export function nitidez(rgba, w, h) {
  let s = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4 + 1;
      const l = 4 * rgba[i] - rgba[i - 4] - rgba[i + 4] - rgba[i - w * 4] - rgba[i + w * 4];
      s += l * l;
      n++;
    }
  }
  return s / n;
}

export class Segmentador {
  constructor() {
    this.previa = null;
    this.toma = null;
    this.ultima = null;
    this.quietas = 0;
    this.maxCambio = 0;
    this.num = 0;
  }

  // Devuelve { foto, cerrada }: `foto` = { toma, hueco } si conviene guardar esta imagen (en la posición
  // `hueco` de toma.fotos) y `cerrada` = la toma que acaba de terminar, si la hay.
  paso(t, mini, nit) {
    const mov = this.previa ? diferencia(mini, this.previa) : 99;
    this.previa = mini;
    this.quietas = mov < QUIETO ? this.quietas + 1 : 0;
    let cerrada = null;

    if (this.toma) {
      const d = diferencia(mini, this.toma.ref);
      if (mov > CAMBIO || d > CAMBIO) {
        cerrada = this.cerrar();
        this.maxCambio = d;
      } else if (mov < QUIETO) {
        // La referencia sigue despacio el temblor de la mano.
        for (let i = 0; i < mini.length; i++) this.toma.ref[i] += 0.1 * (mini[i] - this.toma.ref[i]);
      }
    } else if (this.ultima) {
      this.maxCambio = Math.max(this.maxCambio, diferencia(mini, this.ultima.ref));
    }

    if (!this.toma && this.quietas >= 2) {
      this.toma = { id: ++this.num, t0: t, ref: Float32Array.from(mini), fotos: [], cambio: this.maxCambio };
    }

    let foto = null;
    if (this.toma) {
      this.toma.t1 = t;
      if (mov < QUIETO) foto = this.elegirFoto(t, nit);
    }
    return { foto, cerrada };
  }

  elegirFoto(t, nit) {
    const { fotos } = this.toma;
    const cerca = fotos.findIndex((f) => Math.abs(f.t - t) < SEPARACION);
    let hueco;
    if (cerca >= 0) hueco = cerca;
    else if (fotos.length < FOTOS) hueco = fotos.length;
    else hueco = fotos.reduce((m, f, i) => (f.nit < fotos[m].nit ? i : m), 0);
    if (fotos[hueco] && nit < fotos[hueco].nit * 1.1) return null;
    fotos[hueco] = { t, nit, imagen: null };
    return { toma: this.toma, hueco };
  }

  cerrar() {
    const c = this.toma;
    if (!c) return null;
    this.ultima = c;
    this.toma = null;
    return c;
  }
}
