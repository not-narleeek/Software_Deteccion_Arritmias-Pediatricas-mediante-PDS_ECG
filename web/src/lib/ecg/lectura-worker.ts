/* ============================================================
   Gestor del worker de carga WFDB (hilo principal).

   Crea el worker una sola vez y lo reutiliza; expone una promesa
   por lectura. Si el entorno no soporta Workers (o falla su
   creación), devuelve null para que el llamante use la vía
   síncrona de siempre — la carga nunca se rompe.
   ============================================================ */

import type {
  PeticionLectura,
  ResultadoLectura,
  ErrorLectura,
  InspectorLead,
} from "./wfdb-worker";

export type { ResultadoLectura };

/** Datos del inspector diferido de una derivación restante. */
export interface InspectorFusion {
  idx: number;
  metricas: InspectorLead["metricas"];
  espectros: InspectorLead["espectros"];
}

export interface LectorWfdb {
  leer: (
    peticion: Omit<PeticionLectura, "id">,
    /** Se invoca con cada inspector que el worker calcula en segundo
        plano tras la respuesta principal (uno por derivación restante). */
    alInspector?: (insp: InspectorFusion) => void,
  ) => Promise<ResultadoLectura>;
}

let lector: LectorWfdb | null | undefined;

export function obtenerLectorWfdb(): LectorWfdb | null {
  if (lector !== undefined) return lector;
  if (typeof Worker === "undefined") {
    lector = null;
    return null;
  }
  try {
    const worker = new Worker(new URL("./wfdb-worker.ts", import.meta.url));
    let secuencia = 0;
    const pendientes = new Map<
      number,
      {
        resolve: (r: ResultadoLectura) => void;
        reject: (e: Error) => void;
        alInspector?: (insp: InspectorFusion) => void;
      }
    >();
    worker.onmessage = (
      evento: MessageEvent<ResultadoLectura | ErrorLectura | InspectorLead>,
    ) => {
      const respuesta = evento.data;
      if ("tipo" in respuesta) {
        /* InspectorLead: inspector diferido de una derivación restante */
        pendientes
          .get(respuesta.id)
          ?.alInspector?.({
            idx: respuesta.idx,
            metricas: respuesta.metricas,
            espectros: respuesta.espectros,
          });
        return;
      }
      const pendiente = pendientes.get(respuesta.id);
      if (!pendiente) return;
      pendientes.delete(respuesta.id);
      if ("mensaje" in respuesta) {
        pendiente.reject(new Error(respuesta.mensaje));
      } else {
        pendiente.resolve(respuesta);
      }
    };
    worker.onerror = () => {
      /* fallo del worker (script, memoria…): falla la lectura pendiente
         y el llamante puede reintentar por la vía síncrona */
      for (const [, p] of pendientes) {
        p.reject(new Error("El worker de lectura falló."));
      }
      pendientes.clear();
    };
    lector = {
      leer: (peticion, alInspector) => {
        const { promise, resolve, reject } =
          Promise.withResolvers<ResultadoLectura>();
        const id = ++secuencia;
        pendientes.set(id, { resolve, reject, alInspector });
        worker.postMessage({ ...peticion, id });
        return promise;
      },
    };
  } catch {
    lector = null;
  }
  return lector;
}
