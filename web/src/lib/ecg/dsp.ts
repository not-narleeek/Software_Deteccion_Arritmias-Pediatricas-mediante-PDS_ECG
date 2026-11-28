/* ============================================================
   Preprocesamiento DSP en el navegador — portal de demostración.

   Réplica semántica de la cadena del proyecto (F6,
   src/ecg_pipeline/preprocess.py §3.1): paso alto Butterworth de
   orden 4 a 0,5 Hz → notch IIR a 50 Hz (Q 35) → paso bajo
   Butterworth de orden 4 a 40 Hz, aplicada en fase cero (pasada
   directa + inversa, equivalente a sosfiltfilt).

   Los registros WFDB suelen venir a frecuencias distintas de la
   del corpus ZZU pECG y del modelo DL (500 Hz): antes de filtrar
   se remuestrea a 500 Hz (filtro anti-alias previo cuando se
   reduce la tasa + interpolación lineal entre muestras), de modo
   que toda señal que llega al análisis entra en la ventana del
   modelo (10 s @ 500 Hz) ya procesada, como en el pipeline.
   ============================================================ */

import { fmt } from "./signal";

/** Frecuencia de trabajo del corpus ZZU pECG y del modelo DL (Hz). */
export const FS_MODELO = 500;

/** Ventana de análisis del proyecto (s): el modelo consume 10 s @ 500 Hz. */
export const MAX_SEG = 10;

/** Sección biquad (SOS): y[i] = b0·x[i] + b1·x[i-1] + b2·x[i-2] − a1·y[i-1] − a2·y[i-2] */
interface SeccionBiquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/* Factores Q de las dos secciones de un Butterworth de orden 4
   (polos del prototipo analógico a ±22,5° y ±67,5°). */
const Q_BUTTER4 = [0.54119610, 1.30656296];

/** Biquad Butterworth de 2.º orden (forma RBJ, transformación bilineal). */
function biquadPaso(
  tipo: "pasoAlto" | "pasoBajo",
  f0: number,
  q: number,
  fs: number,
): SeccionBiquad {
  const w0 = (2 * Math.PI * f0) / fs;
  const c = Math.cos(w0);
  const alfa = Math.sin(w0) / (2 * q);
  const a0 = 1 + alfa;
  const k = tipo === "pasoBajo" ? 1 - c : 1 + c;
  return {
    b0: k / 2 / a0,
    b1: (tipo === "pasoBajo" ? k : -k) / a0,
    b2: k / 2 / a0,
    a1: (-2 * c) / a0,
    a2: (1 - alfa) / a0,
  };
}

/** Biquad notch IIR a f0 con factor Q: formulación de Orfanidis, idéntica
    a scipy.signal.iirnotch (referencia [1], ecs. 11.3.4/11.3.7). */
function biquadNotch(f0: number, q: number, fs: number): SeccionBiquad {
  const w0 = (2 * Math.PI * f0) / fs;
  const beta = Math.tan(w0 / (2 * q));
  const ganancia = 1 / (1 + beta);
  const c = Math.cos(w0);
  return {
    b0: ganancia,
    b1: -2 * ganancia * c,
    b2: ganancia,
    a1: -2 * ganancia * c,
    a2: 2 * ganancia - 1,
  };
}

/** Cadena F6 adaptada a la frecuencia de muestreo dada, con notas si
    algún tramo debió ajustarse (Nyquist). */
function seccionesF6(fs: number): { secciones: SeccionBiquad[]; notas: string[] } {
  const secciones: SeccionBiquad[] = [];
  const notas: string[] = [];
  /* paso alto 0,5 Hz, Butterworth orden 4 (2 secciones) */
  for (const q of Q_BUTTER4) secciones.push(biquadPaso("pasoAlto", 0.5, q, fs));
  /* notch 50 Hz solo si está bien por debajo de Nyquist */
  if (50 < 0.45 * fs) {
    secciones.push(biquadNotch(50, 35, fs));
  } else {
    notas.push(
      `Notch de 50 Hz omitido: la frecuencia de muestreo (${fmt(fs, 1)} Hz) no lo permite.`,
    );
  }
  /* paso bajo 40 Hz, Butterworth orden 4; limitado por Nyquist si hace falta */
  const lp = Math.min(40, 0.45 * fs);
  if (lp < 40) {
    notas.push(
      `Paso bajo limitado a ${fmt(lp, 1)} Hz por la frecuencia de muestreo.`,
    );
  }
  for (const q of Q_BUTTER4) secciones.push(biquadPaso("pasoBajo", lp, q, fs));
  return { secciones, notas };
}

/** Ganancia en continua de una sección normalizada (Σb/Σa). */
function gananciaDC(s: SeccionBiquad): number {
  return (s.b0 + s.b1 + s.b2) / (1 + s.a1 + s.a2);
}

/** Aplica una sección biquad en sitio (forma directa 1) con estados
    iniciales en régimen permanente para una entrada constante x0
    (equivalente a lfilter_zi de scipy: evita el transitorio de escalón
    al arrancar, crítico con cortes bajos como el HP de 0,5 Hz). */
function aplicarSeccion(s: SeccionBiquad, x: Float64Array, x0: number): void {
  const y0 = x0 * gananciaDC(s);
  let x1 = x0;
  let x2 = x0;
  let y1 = y0;
  let y2 = y0;
  const n = x.length;
  for (let i = 0; i < n; i++) {
    const xi = x[i];
    const yi = s.b0 * xi + s.b1 * x1 + s.b2 * x2 - s.a1 * y1 - s.a2 * y2;
    x2 = x1;
    x1 = xi;
    y2 = y1;
    y1 = yi;
    x[i] = yi;
  }
}

/** Aplica la cadena completa; la entrada en régimen de cada sección es
    la salida en régimen de la anterior (como sosfilt_zi de scipy). */
function aplicarCascada(secciones: SeccionBiquad[], x: Float64Array): void {
  let x0 = x[0];
  for (const s of secciones) {
    aplicarSeccion(s, x, x0);
    x0 *= gananciaDC(s);
  }
}

function invertir(x: Float64Array): Float64Array {
  const y = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = x[x.length - 1 - i];
  return y;
}

/** Extensión impar en ambos extremos: rotación de 180° alrededor de las
    muestras de borde (idéntica a odd_ext de scipy filtfilt). */
function reflejarExtremos(x: Float64Array, pad: number): Float64Array {
  const n = x.length;
  const ext = new Float64Array(n + 2 * pad);
  const ini = x[0];
  for (let i = 0; i < pad; i++) ext[i] = 2 * ini - x[pad - i];
  ext.set(x, pad);
  const fin = x[n - 1];
  for (let i = 0; i < pad; i++) ext[pad + n + i] = 2 * fin - x[n - 2 - i];
  return ext;
}

/** Filtro en fase cero: pasada directa + pasada inversa sobre la señal
    con relleno reflejado, recortando el relleno al final. */
function filtrarFaseCero(
  x: Float64Array,
  secciones: SeccionBiquad[],
  fs: number,
): Float64Array {
  const n = x.length;
  const pad = Math.min(Math.round(fs), Math.floor((n - 2) / 2));
  if (pad < 8) {
    /* señal demasiado corta para relleno: se filtra igual, sin recorte */
    const y = Float64Array.from(x);
    aplicarCascada(secciones, y);
    const inv = invertir(y);
    aplicarCascada(secciones, inv);
    return invertir(inv);
  }
  const ext = reflejarExtremos(x, pad);
  aplicarCascada(secciones, ext);
  const inv = invertir(ext);
  aplicarCascada(secciones, inv);
  return invertir(inv).subarray(pad, pad + n);
}

/** Remuestrea a fsDestino: anti-alias Butterworth 4 antes de decimar e
    interpolación lineal entre muestras. Devuelve nota si cambió la tasa. */
function remuestrear(
  x: Float64Array,
  fsOrigen: number,
  fsDestino: number,
): { senal: Float64Array; nota: string | null } {
  if (Math.abs(fsOrigen - fsDestino) <= 0.5) {
    return { senal: Float64Array.from(x), nota: null };
  }
  const nDest = Math.max(1, Math.round((x.length * fsDestino) / fsOrigen));
  let src = x;
  let detalle = "interpolación lineal";
  if (fsOrigen > fsDestino) {
    const fAA = Math.min(0.45 * fsDestino, 0.45 * fsOrigen);
    src = filtrarFaseCero(
      x,
      Q_BUTTER4.map((q) => biquadPaso("pasoBajo", fAA, q, fsOrigen)),
      fsOrigen,
    );
    detalle = `anti-alias ${fmt(fAA, 0)} Hz + interpolación lineal`;
  }
  const out = new Float64Array(nDest);
  const paso = fsOrigen / fsDestino;
  for (let i = 0; i < nDest; i++) {
    const pos = i * paso;
    const ent = Math.floor(pos);
    const i0 = Math.min(src.length - 1, ent);
    const i1 = Math.min(src.length - 1, ent + 1);
    const f = pos - ent;
    out[i] = src[i0] * (1 - f) + src[i1] * f;
  }
  return {
    senal: out,
    nota: `Remuestreo ${fmt(fsOrigen, 1)} → ${fmt(fsDestino, 0)} Hz (${detalle}): ${fmt(x.length, 0)} → ${fmt(nDest, 0)} muestras.`,
  };
}

/** Resultado del preprocesamiento: señal lista para el análisis a la
    frecuencia del modelo, la misma remuestreada pero sin filtrar
    (p. ej. para espículas de marcapasos, como en preprocess.py), y los
    pasos aplicados para mostrar al usuario. */
export interface PreprocesadoSenal {
  senal: Float32Array;
  senalCruda: Float32Array;
  fs: number;
  pasos: string[];
}

/** Preprocesa una derivación para el análisis: remuestreo a 500 Hz si
    hace falta y cadena DSP del proyecto (F6) en fase cero. */
export function preprocesarParaModelo(
  senal: Float32Array,
  fsOrigen: number,
): PreprocesadoSenal {
  const pasos: string[] = [];
  const { senal: cruda, nota } = remuestrear(Float64Array.from(senal), fsOrigen, FS_MODELO);
  if (nota) pasos.push(nota);
  const { secciones, notas } = seccionesF6(FS_MODELO);
  const filtrada = filtrarFaseCero(cruda, secciones, FS_MODELO);
  pasos.push(...notas);
  pasos.push(
    "Cadena DSP del proyecto: HP 0,5 Hz · notch 50 Hz · LP 40 Hz (Butterworth 4, fase cero).",
  );
  return {
    senal: Float32Array.from(filtrada),
    senalCruda: Float32Array.from(cruda),
    fs: FS_MODELO,
    pasos,
  };
}
