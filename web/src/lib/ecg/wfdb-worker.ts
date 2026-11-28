/* ============================================================
   Worker de carga WFDB — portal de demostración.

   Lee los archivos, decodifica el registro y aplica el DSP fuera del
   hilo principal, de modo que la UI no se congela con archivos grandes. Los File llegan clonados por postMessage
   (clonables en todos los navegadores) y la respuesta vuelve con
   la señal cruda del prefijo decodificado y las tiras ya
   preprocesadas (remuestreo + cadena F6 + picos R por derivación).
   ============================================================ */

import { leerRegistro, type RegistroWfdb } from "./wfdb";
import { preprocesarParaModelo } from "./dsp";
import { detectarPicos } from "./signal";

/** Petición del hilo principal (los File se clonan, no se copian bytes). */
export interface PeticionLectura {
  id: number;
  heaTexto: string;
  dats: File[];
  /** Ventana de análisis (s) y margen extra para el prefijo decodificado. */
  ventanaSegundos: number;
  margenSegundos: number;
}

/** Tira de una derivación ya preprocesada (misma forma que TiraLead). */
export interface TiraProcesada {
  nombre: string;
  senal: Float32Array;
  picos: number[];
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

type Respuesta = ResultadoLectura | ErrorLectura;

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
    registro.leads.forEach((l, i) => {
      const pre = preprocesarParaModelo(recorte(l.senal), registro.fs);
      if (!pasos.length) pasos = pre.pasos;
      tiras.push({
        nombre: l.nombre || `Canal ${i + 1}`,
        senal: pre.senal,
        picos: detectarPicos(pre.senal, pre.fs),
      });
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
  } catch (e) {
    const respuesta: ErrorLectura = {
      id: peticion.id,
      mensaje: e instanceof Error ? e.message : String(e),
    };
    (self as unknown as Worker).postMessage(respuesta);
  }
};
