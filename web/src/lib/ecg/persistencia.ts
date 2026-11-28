/* ============================================================
   Persistencia local de análisis — portal de demostración.
   Guarda cada análisis en IndexedDB (registro, resultado, señal
   del tramo y versión del modelo) para que la sección «Registros»
   sea real y comparable entre sesiones. Todo queda en el equipo:
   ningún dato del paciente sale del navegador.
   ============================================================ */

import type { Clase, ClaveEdad } from "./signal";
import { VERSION_MODELO, VERSION_PORTAL } from "./reporte-datos";

/** Análisis persistido: suficiente para reabrir y comparar. */
export interface AnalisisGuardado {
  /** Identificador único: hash del tramo + fecha. */
  id: string;
  creadoIso: string;
  hash: string;
  registroNombre: string;
  derivacion: string;
  fs: number;
  duracionS: number;
  nPicos: number;
  nRR: number;
  nDerivaciones: number;
  fuente: string;
  edadClave: ClaveEdad;
  clase: Clase;
  probs: Record<Clase, number>;
  margen: number;
  /** Señal analizada (10 s) para reabrir la tira y reanálisis local. */
  senal: Float32Array;
  picos: number[];
  versionModelo: string;
  versionPortal: string;
}

const NOMBRE_DB = "ecg-portal";
const NOMBRE_STORE = "analisis";
const VERSION_DB = 1;
/** Máximo de análisis retenidos: los más antiguos se eliminan. */
const MAX_ANALISIS = 30;

function abrirDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      new Error("IndexedDB no está disponible en este navegador."),
    );
  }
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
  const req = indexedDB.open(NOMBRE_DB, VERSION_DB);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains(NOMBRE_STORE)) {
      const store = db.createObjectStore(NOMBRE_STORE, { keyPath: "id" });
      store.createIndex("creadoIso", "creadoIso");
    }
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error ?? new Error("No se pudo abrir IndexedDB."));
  return promise;
}

function conStore<T>(
  modo: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | void> {
  return abrirDb().then((db) => {
    const { promise, resolve, reject } = Promise.withResolvers<T | void>();
    const tx = db.transaction(NOMBRE_STORE, modo);
    const store = tx.objectStore(NOMBRE_STORE);
    let resultado!: T | void;
    const req = op(store);
    if (req) req.onsuccess = () => (resultado = req.result);
    tx.oncomplete = () => {
      db.close();
      resolve(resultado);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error("Operación IndexedDB fallida."));
    };
    return promise;
  });
}

/** Guarda (o actualiza) un análisis y recorta el historial a MAX_ANALISIS. */
export async function guardarAnalisis(
  a: Omit<AnalisisGuardado, "id" | "versionModelo" | "versionPortal"> & {
    id?: string;
  },
): Promise<void> {
  const completo: AnalisisGuardado = {
    ...a,
    id: a.id ?? `${a.hash}-${Date.now()}`,
    versionModelo: VERSION_MODELO,
    versionPortal: VERSION_PORTAL,
  };
  try {
    await conStore("readwrite", (store) => void store.put(completo));
    const todos = (await conStore<AnalisisGuardado[]>("readonly", (store) =>
      store.getAll(),
    )) as AnalisisGuardado[] | void;
    if (todos && todos.length > MAX_ANALISIS) {
      const viejos = todos
        .sort((x, y) => x.creadoIso.localeCompare(y.creadoIso))
        .slice(0, todos.length - MAX_ANALISIS);
      await conStore("readwrite", (store) => {
        for (const v of viejos) store.delete(v.id);
      });
    }
  } catch (e) {
    console.warn("Persistencia de análisis no disponible:", e);
  }
}

/** Lista los análisis guardados, del más reciente al más antiguo. */
export async function listarAnalisis(): Promise<AnalisisGuardado[]> {
  try {
    const todos = (await conStore<AnalisisGuardado[]>("readonly", (store) =>
      store.getAll(),
    )) as AnalisisGuardado[] | void;
    return (todos ?? []).sort((x, y) => y.creadoIso.localeCompare(x.creadoIso));
  } catch (e) {
    console.warn("Persistencia de análisis no disponible:", e);
    return [];
  }
}

/** Elimina un análisis guardado por id. */
export async function borrarAnalisis(id: string): Promise<void> {
  try {
    await conStore("readwrite", (store) => void store.delete(id));
  } catch (e) {
    console.warn("No se pudo borrar el análisis:", e);
  }
}

/** Elimina todo el historial de análisis. */
export async function limpiarAnalisis(): Promise<void> {
  try {
    await conStore("readwrite", (store) => void store.clear());
  } catch (e) {
    console.warn("No se pudo limpiar el historial:", e);
  }
}
