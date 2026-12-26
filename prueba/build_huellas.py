#!/usr/bin/env python3
"""Genera huellas.bin.gz, el índice de ilustraciones de la versión de prueba.

Descarga de Scryfall la lista de cartas y la miniatura de cada ilustración distinta, y guarda de cada
una solo su huella (unos bytes), nunca la imagen. Las cuentas son las mismas que en huellas.js.

Uso:  pip install numpy pillow
      python build_huellas.py CARPETA_CACHE [salida]
La carpeta de caché guarda las miniaturas (cientos de MB): no la subas al repositorio.
"""
import concurrent.futures as cf
import datetime
import gzip
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

HEADERS = {"User-Agent": "Magic_scaner-index-builder/0.1", "Accept": "*/*"}
X0, Y0, X1, Y1 = 0.07, 0.11, 0.93, 0.56
GX, GY = 24, 18
D = GX * GY + 2 * (GX // 3) * (GY // 3)
PESO_COLOR = 2.0
RADIO = 3  # celdas alrededor para el contraste local
DIMS = 96  # bytes por ilustración
CORTA = 32  # dimensiones del primer barrido (múltiplo de 4)
BLANQUEO = 1.0  # 0 = PCA normal, 1 = todas las dimensiones pesan igual
SIN_INTERES = {"token", "double_faced_token", "emblem", "art_series", "vanguard", "scheme", "planar"}


def bajar(url, intentos=5):
    for i in range(intentos):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=90) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404 or i == intentos - 1:
                raise
        except (urllib.error.URLError, OSError):
            if i == intentos - 1:
                raise
        time.sleep(2 * (i + 1))


def elegir(cartas):
    """Una entrada por ilustración y por diseño de carta (el marco cambia lo que se ve en la ventana)."""
    vistas = {}
    for c in cartas:
        if c.get("layout") in SIN_INTERES or c.get("digital"):
            continue
        caras = [c] if c.get("image_uris") else c.get("card_faces", [])
        for f in caras:
            uris, ilu = f.get("image_uris"), f.get("illustration_id") or c.get("illustration_id")
            if not uris or not ilu or c.get("image_status") in ("missing", "placeholder"):
                continue
            marco = "viejo" if c.get("frame") in ("1993", "1997") else "nuevo"
            especial = bool(c.get("full_art")) or c.get("border_color") == "borderless" or \
                "showcase" in (c.get("frame_effects") or []) or "extendedart" in (c.get("frame_effects") or [])
            vistas.setdefault((ilu, marco, especial, c["name"]), uris["small"])
    return [(k[3], u) for k, u in vistas.items()]


def caja(a):
    """Media de cada celda con las que tiene a RADIO o menos (menos vecinas en los bordes)."""
    for eje in (0, 1):
        n = a.shape[eje]
        ac = np.concatenate([np.zeros_like(a.take([0], eje)), a.cumsum(eje)], eje)
        lo, hi = np.maximum(np.arange(n) - RADIO, 0), np.minimum(np.arange(n) + RADIO + 1, n)
        a = (ac.take(hi, eje) - ac.take(lo, eje)) / (hi - lo).reshape((-1, 1) if eje == 0 else (1, -1))
    return a


def describir(im):
    """im: miniatura RGB de la carta recta. Devuelve el vector de D valores, sin comprimir."""
    w, h = im.size
    # La webcam reduce la carta a unos 56 px de ancho antes de muestrear: aquí se hace lo mismo.
    w2, h2 = 56, 78
    a = np.asarray(im.resize((w2, h2), Image.BOX if w % w2 == 0 else Image.LANCZOS), dtype=np.float32)
    u = X0 + (np.arange(GX * 2) * 0.5 + 0.25) / GX * (X1 - X0)
    v = Y0 + (np.arange(GY * 2) * 0.5 + 0.25) / GY * (Y1 - Y0)
    x, y = u * w2 - 0.5, v * h2 - 0.5
    xi, yi = x.astype(int), y.astype(int)
    fx, fy = (x - xi)[None, :, None], (y - yi)[:, None, None]
    s = (a[yi][:, xi] * (1 - fx) + a[yi][:, xi + 1] * fx) * (1 - fy) + \
        (a[yi + 1][:, xi] * (1 - fx) + a[yi + 1][:, xi + 1] * fx) * fy
    c = s.reshape(GY, 2, GX, 2, 3).mean((1, 3))
    Y = c @ np.array([0.299, 0.587, 0.114], np.float32)
    col = np.stack([c[..., 2] - Y, c[..., 0] - Y])
    col = col.reshape(2, GY // 3, 3, GX // 3, 3).mean((2, 4)).reshape(2, -1)
    # Contraste local: un reflejo o una sombra solo estropean su zona, no toda la huella.
    dif = Y - caja(Y)
    Y = dif / (np.sqrt(caja(dif ** 2)) + 6)
    col = (col - col.mean(1, keepdims=True)) * PESO_COLOR
    f = np.concatenate([Y.ravel(), col.ravel() / 30])
    return (f / (np.linalg.norm(f) or 1)).astype(np.float32)


def construir(vectores, nombres_fila, dims=DIMS, blanqueo=BLANQUEO):
    X = np.asarray(vectores, np.float32)
    media = X.mean(0)
    Z = X - media
    val, vec = np.linalg.eigh(Z.T @ Z / len(Z))
    orden = np.argsort(val)[::-1][:dims]
    base = (vec[:, orden] / np.maximum(val[orden], 1e-9) ** (blanqueo / 2)).T.astype(np.float32)
    P = Z @ base.T
    P /= np.maximum(np.linalg.norm(P, axis=1, keepdims=True), 1e-9)
    P = np.clip(np.round(P * 300), -127, 127).astype(np.int8)
    unicos = sorted(set(nombres_fila))
    pos = {n: i for i, n in enumerate(unicos)}
    assert len(unicos) < 65536
    fila = np.array([pos[n] for n in nombres_fila], np.uint16)
    meta = {"n": len(P), "dims": dims, "corta": CORTA, "D": D, "fecha": datetime.date.today().isoformat(), "nombres": unicos}
    j = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode()
    j += b" " * (-len(j) % 4)
    return b"HUE1" + np.uint32(len(j)).tobytes() + j + media.astype(np.float32).tobytes() + \
        base.tobytes() + fila.tobytes() + P.tobytes()


def main():
    cache = sys.argv[1]
    salida = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "huellas.bin.gz")
    os.makedirs(cache, exist_ok=True)
    lista = os.path.join(cache, "cartas.json")
    if not os.path.exists(lista):
        info = json.loads(bajar("https://api.scryfall.com/bulk-data"))
        url = next(d["jsonl_download_uri"] for d in info["data"] if d["type"] == "default_cards")
        print("Lista de cartas…", file=sys.stderr)
        crudo = bajar(url)
        if crudo[:2] == b"\x1f\x8b":
            crudo = gzip.decompress(crudo)
        elegidas = elegir(json.loads(l.rstrip(b",\r")) for l in crudo.split(b"\n") if l.startswith(b"{"))
        with open(lista, "w") as f:
            json.dump(elegidas, f)
    with open(lista) as f:
        elegidas = json.load(f)
    print(len(elegidas), "ilustraciones", file=sys.stderr)

    def una(par):
        nombre, url = par
        ruta = os.path.join(cache, url.split("?")[0].split("scryfall.io/")[-1].replace("/", "_"))
        try:
            if not os.path.exists(ruta):
                datos = bajar(url)
                with open(ruta + ".tmp", "wb") as f:
                    f.write(datos)
                os.replace(ruta + ".tmp", ruta)
            with open(ruta, "rb") as f:
                return nombre, describir(Image.open(io.BytesIO(f.read())).convert("RGB"))
        except Exception as e:  # una imagen rota no debe parar las demás
            print("omitida", url, e, file=sys.stderr)
            return None

    filas = []
    with cf.ThreadPoolExecutor(8) as ex:
        for i, r in enumerate(ex.map(una, elegidas)):
            if r:
                filas.append(r)
            if i % 5000 == 0:
                print(i, file=sys.stderr)
    bruto = construir([v for _, v in filas], [n for n, _ in filas])
    with open(salida, "wb") as f:
        f.write(gzip.compress(bruto, 9, mtime=0))
    print(f"{salida}: {len(filas)} huellas, {os.path.getsize(salida) / 1e6:.2f} MB", file=sys.stderr)


if __name__ == "__main__":
    main()
