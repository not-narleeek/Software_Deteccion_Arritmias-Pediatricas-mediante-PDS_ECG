/* ============================================================
   Worker de carga WFDB — portal de demostración.

   Lee los archivos, decodifica el registro y aplica el DSP (y el
   inspector de la derivación analizada) fuera del hilo principal,
   de modo que la UI no se congela con archivos grandes. Los File
   llegan clonados por postMessage (clonables en todos los
   navegadores) y la respuesta vuelve con la señal cruda del
   prefijo decodificado y las tiras ya preprocesadas (remuestreo +
   cadena F6 + picos R por derivación). El inspector de las demás
   derivaciones se calcula después, en segundo plano dentro del
   worker, y llega por mensajes «inspectorLead».
   ============================================================ */

import {
  leerRegistro,
  type RegistroWfdb,
} from "./wfdb";
import {
  preprocesarParaModelo,
  type PreprocesadoSenal,
  type EtapaSenal,
} from "./dsp";
import { detectarPicos } from "./signal";
import {
  analizarEtapas,
  type MetricasPorEtapa,
  type EspectrosPorEtapa,
} from "./inspector-core";

/** Petición del hilo principal (los File se clonan, no se copian bytes). */
export interface PeticionLectura {
  id: number;
  heaTexto: string;
  dats: File[];
  /** Ventana de análisis (s) y margen extra para el prefijo decodificado. */
  ventanaSegundos: number;
  margenSegundos: number;
}

/** Tira de una derivación ya preprocesada (misma forma que TiraLead),
    con la cadena DSP conservada: señales intermedias por etapa.
    «metricas»/«espectros» vienen solo para la derivación analizada;
    las demás llegan después por mensajes «inspectorLead» (y si aún
    no llegaron, el analizador las calcula con pereza). */
export interface TiraProcesada {
  nombre: string;
  senal: Float32Array;
  picos: number[];
  etapas: EtapaSenal[];
  metricas?: MetricasPorEtapa;
  espectros?: EspectrosPorEtapa;
}

export interface ResultadoLectura {
  id: number;
  /** Registro con metadatos y señales crudas del prefijo decodificado. */
  registro: RegistroWfdb;
  /** Tiras DSP de todas las derivaciones (a 500 Hz). */
  tiras: TiraProcesada[];
  /** Señales remuestreadas sin filtrar, por derivación (para espículas). */
  crudas: Float32Array[];
  /** Notas del DSP aplicado (idénticas para todas las derivaciones). */
  pasos: string[];
}

export interface ErrorLectura {
  id: number;
  mensaje: string;
}

/** Inspector de una derivación restante, calculado en segundo plano
    dentro del worker después de entregar la respuesta principal. */
export interface InspectorLead {
  tipo: "inspectorLead";
  id: number;
  idx: number;
  metricas: MetricasPorEtapa;
  espectros: EspectrosPorEtapa;
}

type Respuesta = ResultadoLectura | ErrorLectura | InspectorLead;

self.onmessage = async (evento: MessageEvent<PeticionLectura>) => {
  const peticion = evento.data;
  try {
    const buffers = new Map<string, ArrayBuffer>();
    await Promise.all(
      peticion.dats.map(async (f) => {
        buffers.set(f.name.toLowerCase(), await f.arrayBuffer());
      }),
    );
    const registro = leerRegistro(
      peticion.heaTexto,
      (nombre) => buffers.get(nombre.toLowerCase()),
      { maxSegundos: peticion.ventanaSegundos + peticion.margenSegundos },
    );
    const maxN = Math.round(peticion.ventanaSegundos * registro.fs);
    const recorte = (s: Float32Array) =>
      s.length > maxN ? s.subarray(0, maxN) : s;

    /* las notas del DSP son idénticas para todas las derivaciones
       (misma frecuencia y ventana): basta la primera */
    let pasos: string[] = [];
    const tiras: TiraProcesada[] = [];
    const crudas: Float32Array[] = [];
    /* DSP conservado por derivación: el inspector de las derivaciones
       no analizadas reutiliza estas etapas sin repetir el filtrado */
    const pres: PreprocesadoSenal[] = [];
    /* derivación analizada por defecto (II si existe, si no la primera):
       la única cuyo inspector viaja en la respuesta principal */
    const idxAnalizada = Math.max(
      0,
      registro.leads.findIndex((l) => /^ii$/i.test(l.nombre)),
    );
    registro.leads.forEach((l, i) => {
      const pre = preprocesarParaModelo(recorte(l.senal), registro.fs);
      pres.push(pre);
      if (!pasos.length) pasos = pre.pasos;
      const tira: TiraProcesada = {
        nombre: l.nombre || `Canal ${i + 1}`,
        senal: pre.senal,
        picos: detectarPicos(pre.senal, pre.fs),
        etapas: pre.etapas,
      };
      if (i === idxAnalizada) {
        /* métricas + espectros por etapa del lead analizado: el FFT corre
           aquí, en el worker, dentro del tiempo de carga */
        const { metricas, espectros } = analizarEtapas(pre.etapas, pre.fs);
        tira.metricas = metricas;
        tira.espectros = espectros;
      }
      tiras.push(tira);
      crudas.push(pre.senalCruda);
    });

    const respuesta: ResultadoLectura = {
      id: peticion.id,
      registro,
      tiras,
      crudas,
      pasos,
    };
    (self as unknown as Worker).postMessage(respuesta);

    /* inspectores de las demás derivaciones: se calculan ahora, en
       segundo plano dentro del worker, y llegan como mensajes
       «inspectorLead» que el analizador fusiona en su caché */
    for (let i = 0; i < registro.leads.length; i++) {
      if (i === idxAnalizada) continue;
      const { metricas, espectros } = analizarEtapas(
        pres[i].etapas,
        pres[i].fs,
      );
      const mensaje: InspectorLead = {
        tipo: "inspectorLead",
        id: peticion.id,
        idx: i,
        metricas,
        espectros,
      };
      (self as unknown as Worker).postMessage(mensaje);
    }
  } catch (e) {
    const respuesta: ErrorLectura = {
      id: peticion.id,
      mensaje: e instanceof Error ? e.message : String(e),
    };
    (self as unknown as Worker).postMessage(respuesta);
  }
};
