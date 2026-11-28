/* ============================================================
   Inspector de cadena DSP — métricas y espectros por etapa.

   Funciones PURAS compartidas por el worker de lectura
   (wfdb-worker.ts, camino normal: todo el FFT corre fuera del
   hilo principal) y por la vía síncrona de reserva del
   analizador cuando el entorno no soporta Workers.

   Por cada etapa de la cadena (cruda → paso alto → notch →
   paso bajo → normalizada) calcula:
   - μ/σ y línea base (desvío del componente lento ~1 s)
   - amplitud espectral en 50 Hz (FFT radix-2, ventana Hann)
   - energía relativa sobre 40 Hz
   - picos R detectados y RR medio en esa etapa
   y entrega el espectro (0–130 Hz) para el mini-gráfico.
   ============================================================ */

import { FS_MODELO, MAX_SEG, ETAPA_IDS, type EtapaId, type EtapaSenal } from "./dsp";
import { detectarPicos, rrDesdePicos, fmt } from "./signal";

/** Métricas cuantificadas de una etapa de la cadena. */
export interface MetricasEtapa {
  /** Media de la etapa (mV, o σ en la etapa normalizada). */
  mu: number;
  /** Desvío estándar de la etapa. */
  sigma: number;
  /** Desvío del componente lento (~1 s): magnitud de la línea base. */
  deambuloBaseMv: number;
  /** Amplitud espectral estimada en 50 Hz (mV; σ en la normalizada). */
  amplitud50HzMv: number;
  /** Fracción (0–1) de la energía espectral por sobre 40 Hz (banda 0–130 Hz). */
  energiaAltaFrec: number;
  /** Picos R detectados sobre esta etapa. */
  picos: number;
  /** RR medio de esta etapa (ms); null si hay menos de 2 RR válidos. */
  rrMedioMs: number | null;
}

export type MetricasPorEtapa = Record<EtapaId, MetricasEtapa>;

/** Espectro de amplitud (ventana Hann, FFT radix-2) recortado a 0–130 Hz. */
export interface Espectro {
  /** Resolución espectral: Hz por bin. */
  hzPorBin: number;
  /** Amplitudes (unidades de la etapa; mV en las etapas en mV). */
  magnitudes: Float32Array;
}

export type EspectrosPorEtapa = Record<EtapaId, Espectro>;

/** Inspector completo de UNA derivación: etapas conservadas + métricas
    + espectros. Vive en el estado del analizador y alimenta la UI y la
    fila «Cadena DSP aplicada» del PDF. */
export interface InspectorDerivacion {
  etapas: EtapaSenal[];
  metricas: MetricasPorEtapa;
  espectros: EspectrosPorEtapa;
  /** Frecuencia de muestreo original del registro (antes del remuestreo). */
  fsOrigen: number;
}

/** Banda superior dibujada en el mini-espectro (Hz): deja ver con
    claridad la muesca del notch (50 Hz) y el corte del paso bajo (40). */
export const HZ_ESPECTRO_MAX = 130;

/* ---------- utilidades de medición ---------- */

/** Desvío del componente lento (~1 s de media móvil, el mismo criterio
    de calidadSenal): mide la magnitud de la línea base en mV. */
function deambuloBaseMv(x: ArrayLike<number>, fs: number): number {
  const n = x.length;
  if (!n) return 0;
  const W = Math.max(1, Math.round(fs));
  let acc = 0;
  const lenta = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    acc += x[i];
    if (i >= W) acc -= x[i - W];
    lenta[i] = acc / Math.min(i + 1, W);
  }
  let m = 0;
  for (let i = 0; i < n; i++) m += lenta[i];
  m /= n;
  let s2 = 0;
  for (let i = 0; i < n; i++) s2 += (lenta[i] - m) ** 2;
  return Math.sqrt(s2 / n);
}

/** FFT radix-2 iterativa (Cooley-Tukey), en sitio sobre re/im. */
function fftRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  /* reordenamiento bit-reversal */
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const mitad = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < mitad; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const xr = re[i + k + mitad];
        const xi = im[i + k + mitad];
        const vr = xr * cr - xi * ci;
        const vi = xr * ci + xi * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + mitad] = ur - vr;
        im[i + k + mitad] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Espectro de amplitud de la etapa: FFT con ventana Hann y relleno a
    potencia de 2; amplitudes calibradas (una senoide pura de amplitud A
    da un pico ≈ A) y recortadas a 0–130 Hz para el mini-gráfico. */
function espectroDe(x: Float32Array, fs: number): Espectro {
  let nFft = 4096;
  while (nFft < x.length) nFft <<= 1;
  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  const n0 = x.length;
  for (let i = 0; i < n0; i++) {
    re[i] = x[i] * 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n0 - 1 || 1)));
  }
  fftRadix2(re, im);
  const hzPorBin = fs / nFft;
  const bins = Math.min(nFft >> 1, Math.ceil(HZ_ESPECTRO_MAX / hzPorBin) + 1);
  const magnitudes = new Float32Array(bins);
  /* ganancia coherente de Hann ≈ 0,5 → amplitud = |X| / (0,25·n0) */
  const norm = 0.25 * n0;
  for (let b = 0; b < bins; b++) {
    magnitudes[b] = Math.hypot(re[b], im[b]) / norm;
  }
  return { hzPorBin, magnitudes };
}

/** Amplitud pico en el bin de 50 Hz (vecindad ±1 bin por el escalonado). */
function amplitud50Hz(es: Espectro): number {
  const centro = Math.round(50 / es.hzPorBin);
  let pico = 0;
  for (
    let b = Math.max(0, centro - 1);
    b <= centro + 1 && b < es.magnitudes.length;
    b++
  ) {
    pico = Math.max(pico, es.magnitudes[b]);
  }
  return pico;
}

/** Fracción de la energía espectral por sobre 40 Hz dentro de la banda
    0–130 Hz (sin la componente de continua). */
function energiaAltaFrec(es: Espectro): number {
  const b40 = Math.max(1, Math.round(40 / es.hzPorBin));
  let total = 0;
  let alta = 0;
  for (let b = 1; b < es.magnitudes.length; b++) {
    const p = es.magnitudes[b] ** 2;
    total += p;
    if (b >= b40) alta += p;
  }
  return total > 0 ? alta / total : 0;
}

/** Métricas completas de una etapa. */
function metricasDe(
  x: Float32Array,
  fs: number,
  es: Espectro,
): MetricasEtapa {
  const n = x.length;
  let mu = 0;
  for (let i = 0; i < n; i++) mu += x[i];
  mu = n ? mu / n : 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) s2 += (x[i] - mu) ** 2;
  const sigma = n ? Math.sqrt(s2 / n) : 0;
  const picos = detectarPicos(x, fs);
  const rr = rrDesdePicos(picos, fs);
  return {
    mu,
    sigma,
    deambuloBaseMv: deambuloBaseMv(x, fs),
    amplitud50HzMv: amplitud50Hz(es),
    energiaAltaFrec: energiaAltaFrec(es),
    picos: picos.length,
    rrMedioMs: rr.length ? rr.reduce((a, b) => a + b, 0) / rr.length : null,
  };
}

/** Métricas + espectros de las 5 etapas de la cadena. Se ejecuta en el
    worker de lectura (camino normal) o como reserva síncrona. */
export function analizarEtapas(
  etapas: EtapaSenal[],
  fs: number,
): { metricas: MetricasPorEtapa; espectros: EspectrosPorEtapa } {
  const metricas = {} as MetricasPorEtapa;
  const espectros = {} as EspectrosPorEtapa;
  for (const id of ETAPA_IDS) {
    const etapa = etapas.find((e) => e.id === id);
    const x = etapa?.senal ?? new Float32Array(0);
    const es = espectroDe(x, fs);
    espectros[id] = es;
    metricas[id] = metricasDe(x, fs, es);
  }
  return { metricas, espectros };
}

/* ---------- fila «Cadena DSP aplicada» del reporte PDF ---------- */

export interface FilaCadenaDsp {
  etapa: string;
  parametros: string;
  efecto: string;
}

/** Filas de la sección «Cadena DSP aplicada» del reporte PDF: etapa,
    parámetros y efecto medido (comparado con la etapa previa). Sin
    inspector (p. ej. análisis reabierto del historial) devuelve null y
    el PDF omite la fila. Los textos evitan glifos fuera de CP1252
    (jsPDF con fuentes estándar): nada de μ/σ ni − tipográfico. */
export function filasCadenaDsp(
  insp: InspectorDerivacion | null,
  deteccion: { nPicos: number; rrMedioMs: number | null },
): FilaCadenaDsp[] | null {
  if (!insp) return null;
  const m = insp.metricas;
  const cero = (v: number) => (Math.abs(v) < 0.005 ? 0 : v);
  const pct = (antes: number, despues: number) =>
    antes > 0
      ? `-${fmt(Math.max(0, (1 - despues / antes) * 100), 0)} %`
      : "sin cambio";
  const filas: FilaCadenaDsp[] = [];
  if (Math.abs(insp.fsOrigen - FS_MODELO) > 0.5) {
    filas.push({
      etapa: "Remuestreo",
      parametros: `de ${fmt(insp.fsOrigen, 0)} Hz a ${fmt(FS_MODELO, 0)} Hz (anti-alias + interpolación lineal)`,
      efecto: `ventana estándar de análisis: ${fmt(MAX_SEG, 0)} s @ ${fmt(FS_MODELO, 0)} Hz`,
    });
  }
  filas.push({
    etapa: "Cruda (sin filtrar)",
    parametros: `señal remuestreada a ${fmt(FS_MODELO, 0)} Hz`,
    efecto: `línea base ${fmt(m.cruda.deambuloBaseMv, 2)} mV · 50 Hz ${fmt(m.cruda.amplitud50HzMv, 2)} mV · energía >40 Hz ${fmt(m.cruda.energiaAltaFrec * 100, 1)} % · ${m.cruda.picos} picos R`,
  });
  filas.push({
    etapa: "Paso alto 0,5 Hz",
    parametros: "Butterworth orden 4 · fase cero (sosfiltfilt)",
    efecto: `línea base ${fmt(m.cruda.deambuloBaseMv, 2)} → ${fmt(m.pasoAlto.deambuloBaseMv, 2)} mV (${pct(m.cruda.deambuloBaseMv, m.pasoAlto.deambuloBaseMv)})`,
  });
  filas.push({
    etapa: "Notch 50 Hz",
    parametros: "IIR centrado en 50 Hz · Q 35 · fase cero",
    efecto: `amplitud en 50 Hz ${fmt(m.pasoAlto.amplitud50HzMv, 2)} → ${fmt(m.notch.amplitud50HzMv, 2)} mV (${pct(m.pasoAlto.amplitud50HzMv, m.notch.amplitud50HzMv)})`,
  });
  filas.push({
    etapa: "Paso bajo 40 Hz",
    parametros: "Butterworth orden 4 · fase cero (sosfiltfilt)",
    efecto: `energía >40 Hz ${fmt(m.notch.energiaAltaFrec * 100, 2)} % → ${fmt(m.pasoBajo.energiaAltaFrec * 100, 2)} % (${pct(m.notch.energiaAltaFrec, m.pasoBajo.energiaAltaFrec)})`,
  });
  filas.push({
    etapa: "Normalización z-score",
    parametros: "por derivación, estadísticos del tramo (entrada del modelo)",
    efecto: `media ${fmt(cero(m.pasoBajo.mu), 2)} → ${fmt(cero(m.normalizada.mu), 2)} · desvío ${fmt(m.pasoBajo.sigma, 2)} → ${fmt(m.normalizada.sigma, 2)}`,
  });
  filas.push({
    etapa: "Detección picos R",
    parametros: "umbral adaptativo sobre señal suavizada · distancia mín. 200 ms",
    efecto: `${deteccion.nPicos} picos R · RR medio ${deteccion.rrMedioMs != null ? `${fmt(deteccion.rrMedioMs, 0)} ms` : "no evaluable"}`,
  });
  return filas;
}
