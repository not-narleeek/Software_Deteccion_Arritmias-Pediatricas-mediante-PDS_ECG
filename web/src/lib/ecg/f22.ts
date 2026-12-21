/* ============================================================
   Modelo F22 real en el navegador (ADR 0005) — cascada
   f22-seed14-v1: ResNet-1D morfológica + gate Paced F20 (rama
   HF), exportadas a ONNX con ops/scripts/exportar_f22_onnx.py
   y ejecutadas 100 % local con onnxruntime-web (WASM).

   Paridad verificada contra PyTorch sobre 34 ventanas reales de
   validación (desvío máx 6,3e-07, 34/34 decisiones iguales:
   web/public/modelos/f22_onnx.json). El protocolo de entrada
   replica la semántica de entrenamiento F15/F20/F22: crudo
   10 s @ 500 Hz, z-score por derivación con estadísticos de
   train, derivaciones ausentes en cero; features HF desde el
   ECG crudo sin filtrar (pacing.py portado a TS).
   ============================================================ */

import { FS_MODELO, remuestrear } from "./dsp";
/* Import type: solo tipos, borrado en compile-time (sin carga en SSR). */
import type { InferenceSession, Tensor } from "onnxruntime-web";
/* Namespace de tipos para el acceso perezoso al runtime. */
import type * as ORT from "onnxruntime-web";

export const VERSION_F22 = "f22-seed14-v1";
/** Brier multiclase de la evaluación única en test (F24, 5.571 ventanas). */
export const BRIER_TEST_F24 = 0.0893;
/** Temperature scaling ajustado por NLL en validación (F24). */
export const TEMPERATURA_F22 = 1.5031095402153927;

export const CLASES_F22 = ["Sinusal", "SVT", "VT", "Paced", "Otro"] as const;
export type ClaseF22 = (typeof CLASES_F22)[number];

const INDICE = Object.fromEntries(CLASES_F22.map((c, i) => [c, i])) as Record<
  ClaseF22,
  number
>;
const INDICE_MORFOLOGICAS = [0, 1, 2, 4]; // Paced (3) solo por el gate

/* ---------- constantes de entrenamiento (train-only) ---------- */

/* z-score por derivación: results/dl/normalizacion.json (orden SURFACE) */
const MEDIA_MV = [
  -3e-06, -1.2e-05, -9e-06, 9e-06, 3e-06, -1.3e-05, 4.9e-05, 0, -3.9e-05,
  4.9e-05, 8.4e-05, 8.3e-05,
];
const DESV_MV = [
  0.225323, 0.240341, 0.226452, 0.203856, 0.194258, 0.208228, 0.413982,
  0.407944, 0.742037, 0.626817, 0.852884, 0.718167,
];

/* Normalización HF: results/dl/sidecar_hf_f20_active_normalizacion.json */
const HF_MEDIA = [
  0.05455534141, 0.006748423961, 0.04308945205, 0.03368743844, 0.1555139856,
  0.254763404, 0.6863134073, 0.03821818469,
];
const HF_DESV = [
  0.2352026979, 0.01652936086, 0.1569549695, 0.05004018614, 0.3975903983,
  0.1326336118, 0.6013228956, 0.07269446574,
];

/* Banda HF de pacing.py: butter(3, [80, 237.5] Hz @ 500) en secciones SOS,
   coeficientes y estados iniciales (sosfilt_zi) generados con scipy. */
const SOS: number[][] = [
  [0.2890036219175546, -0.5780072438351092, 0.2890036219175546, 1.0,
   -0.7466952308587342, 0.4305509620437622],
  [1.0, 0.0, -1.0, 1.0, 0.5943174329048599, -0.2070900444279391],
  [1.0, 2.0, 1.0, 1.0, 1.837682483647998, 0.8614942994122706],
];
const ZI: number[][] = [
  [-0.2890036219175545, 0.2890036219175546],
  [0, 0],
  [0, 0],
];

/* ---------- utilidades numéricas (semántica NumPy) ---------- */

/** Percentil con interpolación lineal (np.percentile por defecto). */
function percentil(valores: Float64Array, q: number): number {
  const arr = Array.from(valores).sort((a, b) => a - b);
  const n = arr.length;
  if (!n) return NaN;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return arr[lo];
  return arr[lo] + (pos - lo) * (arr[hi] - arr[lo]);
}

const mediana = (v: Float64Array) => percentil(v, 0.5);

/** Diferencias consecutivas (np.diff). */
function diferencias(x: Float64Array): Float64Array {
  const d = new Float64Array(Math.max(0, x.length - 1));
  for (let i = 0; i < d.length; i++) d[i] = x[i + 1] - x[i];
  return d;
}

/** Una pasada sosfilt (DF-II transpuesta) mutando el buffer de entrada. */
function sosFilt(x: Float64Array, ziPorSeccion: Float64Array[]): void {
  for (let s = 0; s < SOS.length; s++) {
    const [b0, b1, b2, , a1, a2] = SOS[s];
    let z0 = ziPorSeccion[s][0];
    let z1 = ziPorSeccion[s][1];
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      const y = b0 * xi + z0;
      z0 = b1 * xi - a1 * y + z1;
      z1 = b2 * xi - a2 * y;
      x[i] = y;
    }
  }
}

/** sosfiltfilt de scipy: extensión impar (pad = 3·(2·secciones+1)),
    pasada directa e inversa con estados escalados por el extremo. */
export function filtrarFaseCeroHf(x: Float64Array): Float64Array {
  const secciones = SOS.length;
  const pad = 3 * (2 * secciones + 1);
  const n = x.length;
  const ext = new Float64Array(n + 2 * pad);
  for (let i = 1; i <= pad; i++) {
    ext[pad - i] = 2 * x[0] - x[i];
    ext[pad + n - 1 + i] = 2 * x[n - 1] - x[n - 1 - i];
  }
  ext.set(x, pad);
  let estados = ZI.map((z) => Float64Array.from([z[0] * ext[0], z[1] * ext[0]]));
  sosFilt(ext, estados);
  ext.reverse();
  estados = ZI.map((z) => Float64Array.from([z[0] * ext[0], z[1] * ext[0]]));
  sosFilt(ext, estados);
  ext.reverse();
  return ext.slice(pad, pad + n);
}

/* ---------- features HF: portado de ecg_pipeline.pacing ---------- */

function contarEspiculas(
  leadsCrudos: Float64Array[],
  leadsHfAbs: Float64Array[],
  fs: number,
): number {
  const maxMuestras = Math.round(0.01 * fs);
  const refractario = Math.round(0.1 * fs);
  const eventos: number[] = [];
  for (let j = 0; j < leadsCrudos.length; j++) {
    const b = leadsHfAbs[j];
    const centro = mediana(b);
    const desvios = new Float64Array(b.length);
    for (let i = 0; i < b.length; i++) desvios[i] = Math.abs(b[i] - centro);
    const mad = mediana(desvios) * 1.4826;
    if (mad <= 0) continue;
    const umbral = centro + 10 * mad;
    const sobre = (i: number) => b[i] > umbral;
    const inicios: number[] = [];
    const fines: number[] = [];
    for (let i = 1; i < b.length; i++) {
      if (sobre(i) && !sobre(i - 1)) inicios.push(i);
      if (!sobre(i) && sobre(i - 1)) fines.push(i);
    }
    if (sobre(0)) inicios.unshift(0);
    if (sobre(b.length - 1)) fines.push(b.length);
    const d = diferencias(leadsCrudos[j]);
    const escala = percentil(
      Float64Array.from(d, (v) => Math.abs(v)),
      0.995,
    );
    const escalaAbs = Math.abs(escala) + 1e-12;
    const picos: number[] = [];
    for (let k = 0; k < inicios.length; k++) {
      const inicio = inicios[k];
      const fin = fines[k];
      if (fin - inicio > maxMuestras) continue;
      let pico = inicio;
      for (let i = inicio + 1; i < fin; i++) if (b[i] > b[pico]) pico = i;
      const desde = Math.max(0, pico - 2);
      const hasta = Math.min(d.length, pico + 3);
      let maxD = -Infinity;
      for (let i = desde; i < hasta; i++) {
        const v = Math.abs(d[i]);
        if (v > maxD) maxD = v;
      }
      if (maxD < 2.5 * escalaAbs) continue;
      if (picos.length > 0 && pico - picos[picos.length - 1] < refractario)
        continue;
      picos.push(pico);
    }
    eventos.push(...picos);
  }
  if (eventos.length === 0) return 0;
  const ordenados = eventos.sort((a, b) => a - b);
  const fusion = [ordenados[0]];
  const separacion = Math.round(0.03 * fs);
  for (let i = 1; i < ordenados.length; i++) {
    if (ordenados[i] - fusion[fusion.length - 1] > separacion)
      fusion.push(ordenados[i]);
  }
  return fusion.length;
}

/** Las ocho variables de pacing.py sobre señal cruda [12 × 5000] en mV. */
export function extraerFeaturesHf(
  leadsCrudos: Float64Array[],
  fs: number,
): number[] {
  if (fs <= 170) throw new Error(`fs=${fs} insuficiente para la rama HF`);
  const fHi = Math.min(237.5, (0.95 * fs) / 2);
  if (fHi !== 237.5)
    throw new Error("constantes SOS fijadas para fs=500; remuestree antes");
  const hfAbs: Float64Array[] = [];
  const rms: number[] = [];
  const q995: number[] = [];
  const slew: number[] = [];
  for (const crudo of leadsCrudos) {
    const filtrada = filtrarFaseCeroHf(crudo);
    const abs = Float64Array.from(filtrada, (v) => Math.abs(v));
    hfAbs.push(abs);
    let suma2 = 0;
    for (let i = 0; i < filtrada.length; i++) suma2 += filtrada[i] ** 2;
    rms.push(Math.sqrt(suma2 / filtrada.length));
    q995.push(percentil(abs, 0.995));
    slew.push(percentil(Float64Array.from(diferencias(crudo), Math.abs), 0.999));
  }
  /* sincronía: mediana entre derivaciones por muestra, p99.9 en el tiempo */
  const porMuestra = new Float64Array(leadsCrudos[0].length);
  const columna = new Float64Array(leadsCrudos.length);
  for (let t = 0; t < porMuestra.length; t++) {
    for (let j = 0; j < leadsCrudos.length; j++)
      columna[j] = hfAbs[j][t];
    const orden = Array.from(columna).sort((a, b) => a - b);
    const medio = orden.length >> 1;
    porMuestra[t] =
      orden.length % 2
        ? orden[medio]
        : (orden[medio - 1] + orden[medio]) / 2;
  }
  return [
    contarEspiculas(leadsCrudos, hfAbs, fs),
    mediana(Float64Array.from(rms)),
    Math.max(...rms),
    mediana(Float64Array.from(q995)),
    Math.max(...q995),
    mediana(Float64Array.from(slew)),
    Math.max(...slew),
    percentil(porMuestra, 0.999),
  ];
}

/* ---------- runtime ONNX ---------- */

interface Sesiones {
  morfologia: InferenceSession;
  gate: InferenceSession;
}

/* onnxruntime-web se importa dinámicamente porque es un módulo exclusivo de
   navegador (runtime WASM); una importación estática lo ejecutaría en el
   servidor durante el pre-render de Next y falla al tocar `self`. */
let ortModulo: typeof ORT | null = null;

async function ort(): Promise<typeof ORT> {
  if (!ortModulo) ortModulo = await import("onnxruntime-web");
  return ortModulo;
}

let cargaSesiones: Promise<Sesiones> | null = null;

/** Carga las sesiones ONNX (idempotente). Los .onnx viven en
    public/modelos/ con su SHA-256 en f22_onnx.json. */
export async function cargarF22(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  if (cargaSesiones) {
    try {
      await cargaSesiones;
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  cargaSesiones = (async () => {
    const ortLib = await ort();
    ortLib.env.wasm.wasmPaths = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/modelos/ort/`;
    ortLib.env.wasm.numThreads = 1; // sin SharedArrayBuffer (sin COOP/COEP)
    ortLib.env.wasm.proxy = false;
    const opciones = { executionProviders: ["wasm"] as const };
    const [morfologia, gate] = await Promise.all([
      ortLib.InferenceSession.create(
        `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/modelos/f22_morfologia.onnx`,
        opciones,
      ),
      ortLib.InferenceSession.create(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/modelos/f22_gate_paced.onnx`, opciones),
    ]);
    return { morfologia, gate };
  })();
  try {
    await cargaSesiones;
    return { ok: true };
  } catch (e) {
    cargaSesiones = null;
    return { ok: false, error: (e as Error).message };
  }
}

export interface PrediccionF22 {
  clase: ClaseF22;
  /** Distribución final: especialista decidor escalado por T. */
  probs: Record<ClaseF22, number>;
  morfProb: Record<ClaseF22, number>;
  gateProb: Record<ClaseF22, number>;
  morfClase: ClaseF22;
  gateAplicado: boolean;
  proteccionVt: boolean;
}

function softmaxLogico(prob: number[]): number[] {
  /* escala la distribución por T en el dominio logarítmico y renormaliza */
  const logp = prob.map((p) => Math.log(Math.max(p, 1e-12)) / TEMPERATURA_F22);
  const max = Math.max(...logp);
  const exp = logp.map((v) => Math.exp(v - max));
  const suma = exp.reduce((a, b) => a + b, 0);
  return exp.map((v) => v / suma);
}

const aRegistro = (v: number[]) =>
  Object.fromEntries(CLASES_F22.map((c, i) => [c, v[i]])) as Record<
    ClaseF22,
    number
  >;

/** Orden SURFACE del proyecto (io.SURFACE) desde los nombres del .hea. */
const NOMBRES_SURFACE = [
  "I", "II", "III", "AVR", "AVL", "AVF",
  "V1", "V2", "V3", "V4", "V5", "V6",
];

const normalizarNombre = (n: string) => n.replace(/\s+/g, "").toUpperCase();

export interface EntradaF22 {
  /** Señal cruda (sin cadena F6) por derivación del .hea, en mV. */
  leads: { nombre: string; senal: Float32Array }[];
  fsOriginal: number;
}

/** Ventana cruda 12×5000 en mV: remuestreo a 500 Hz, orden SURFACE,
    relleno de ausentes con ceros (convención F13) y recorte/ajuste a 10 s. */
export function prepararVentanaCruda(
  entrada: EntradaF22,
): Float64Array[] {
  const porNombre = new Map<string, Float32Array>();
  for (const l of entrada.leads)
    porNombre.set(normalizarNombre(l.nombre), l.senal);
  const ventana: Float64Array[] = [];
  for (const nombre of NOMBRES_SURFACE) {
    const senal = porNombre.get(nombre);
    const remuestreada = senal
      ? remuestrear(Float64Array.from(senal), entrada.fsOriginal, FS_MODELO)
      : new Float64Array(0); // derivación ausente: columna muerta (F13)
    const ajustada = new Float64Array(5000);
    ajustada.set(
      remuestreada.subarray(0, Math.min(5000, remuestreada.length)),
    );
    ventana.push(ajustada);
  }
  return ventana;
}

/** Cascada F22 completa sobre la ventana cruda (inferencia local). */
export async function predecirF22(entrada: EntradaF22): Promise<PrediccionF22> {
  const ortLib = await ort();
  const { morfologia, gate } = await cargaSesiones!;
  const leadsCrudos = prepararVentanaCruda(entrada);

  /* entrada morfológica: z-score por derivación (train) y ausentes en cero */
  const presentes = leadsCrudos.map((l) => l.some((v) => v !== 0));
  const morf = new Float32Array(12 * 1 * 5000);
  for (let j = 0; j < 12; j++) {
    for (let t = 0; t < 5000; t++) {
      const valor = leadsCrudos[j][t];
      const v = presentes[j]
        ? (valor - MEDIA_MV[j]) / DESV_MV[j]
        : 0;
      morf[j * 5000 + t] = v;
    }
  }
  /* entrada HF: log1p → z-score (train) → recorte ±8, desde el crudo */
  const features = extraerFeaturesHf(leadsCrudos, FS_MODELO);
  const hf = new Float32Array(8);
  for (let i = 0; i < 8; i++) {
    const v = (Math.log1p(features[i]) - HF_MEDIA[i]) / HF_DESV[i];
    hf[i] = Math.max(-8, Math.min(8, v));
  }

  const tensorEcg = new ortLib.Tensor("float32", morf, [1, 12, 1, 5000]);
  const tensorHf = new ortLib.Tensor("float32", hf, [1, 8]);
  const [salidaMorf, salidaGate] = await Promise.all([
    morfologia.run({ ecg: tensorEcg }),
    gate.run({ ecg: tensorEcg, hf: tensorHf }),
  ]);
  const morfProb = Array.from(
    (salidaMorf["logits"] as Tensor).data as Float32Array,
    (v) => Math.exp(v),
  );
  const gateProb = Array.from(
    (salidaGate["logits"] as Tensor).data as Float32Array,
    (v) => Math.exp(v),
  );
  /* softmax explícita (los logits del export no vienen normalizados) */
  const normalizar = (v: number[]) => {
    const s = v.reduce((a, b) => a + b, 0);
    return v.map((x) => x / s);
  };
  const pMorf = normalizar(morfProb);
  const pGate = normalizar(gateProb);

  /* combinación de la cascada: misma prioridad que
     contrib/carlos/f22_seed14/inference.py::combine_predictions */
  let morfClaseIdx = INDICE_MORFOLOGICAS[0];
  for (const i of INDICE_MORFOLOGICAS)
    if (pMorf[i] > pMorf[morfClaseIdx]) morfClaseIdx = i;
  const gateIdx = pGate.indexOf(Math.max(...pGate));
  const gatePositivo = gateIdx === INDICE.Paced;
  const proteccionVt = gatePositivo && morfClaseIdx === INDICE.VT;
  const gateAplicado = gatePositivo && !proteccionVt;
  const clase = gateAplicado ? "Paced" : CLASES_F22[morfClaseIdx];
  const fuente = gateAplicado ? pGate : pMorf;
  const final = softmaxLogico(fuente);
  return {
    clase,
    probs: aRegistro(final),
    morfProb: aRegistro(pMorf),
    gateProb: aRegistro(pGate),
    morfClase: CLASES_F22[morfClaseIdx],
    gateAplicado,
    proteccionVt,
  };
}
