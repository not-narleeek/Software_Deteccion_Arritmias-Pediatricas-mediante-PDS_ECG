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
} from "./wfdb-worker";

export type { ResultadoLectura };

export interface LectorWfdb {
  leer: (
    peticion: Omit<PeticionLectura, "id">,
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
      { resolve: (r: ResultadoLectura) => void; reject: (e: Error) => void }
    >();
    worker.onmessage = (
      evento: MessageEvent<ResultadoLectura | ErrorLectura>,
    ) => {
      const respuesta = evento.data;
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
      leer: (peticion) => {
        const { promise, resolve, reject } =
          Promise.withResolvers<ResultadoLectura>();
        const id = ++secuencia;
        pendientes.set(id, { resolve, reject });
        worker.postMessage({ ...peticion, id });
        return promise;
      },
    };
  } catch {
    lector = null;
  }
  return lector;
}
