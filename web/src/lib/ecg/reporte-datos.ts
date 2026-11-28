/* ============================================================
   Exportación de resultados del análisis — portal de demostración.
   Hash de trazabilidad del tramo (SHA-256), JSON de resultados
   (para reanálisis y la sección «Registros») y resumen en texto
   plano (telemedicina/chat). Todo se genera en el navegador:
   ningún dato del paciente sale del equipo. Clasificador
   heurístico de demostración — no es el modelo F22.
   ============================================================ */

import {
  CLASES,
  RANGO_EDAD,
  fmt,
  type Advertencia,
  type Clase,
  type ClaveEdad,
  type ContextoClasificacion,
  type PasoAuditoria,
  type ResultadoClasificacion,
} from "./signal";
import type { MetadatosRegistro } from "./reporte-pdf";

/** Versión del portal que genera los reportes (sigue a package.json). */
export const VERSION_PORTAL = "1.0.0";

/** Identificador honesto del motor de clasificación del portal. */
export const VERSION_MODELO = "clasificador-heuristico-demo-v1";

const AVISO_EXPORT =
  "Demo académica — no es un dispositivo médico. Clasificación heurística de demostración; no corresponde al modelo F22 del proyecto.";

/* ---------- hash de trazabilidad ---------- */

/* FNV-1a en dos carriles de 32 bits como reserva cuando crypto.subtle
   no está disponible (contextos no seguros, p. ej. file://). */
function fnv1a(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const b of bytes) {
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ b, 0x85ebca6b) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")
  );
}

/**
 * Hash SHA-256 del tramo analizado: derivación + fs + nº de
 * muestras + bytes de la señal. Identifica de forma única la
 * entrada del clasificador (trazabilidad tipo gate F18). Devuelve
 * 16 caracteres hexadecimales (64 bits de prefijo).
 */
export async function hashTramo(
  senal: ArrayLike<number>,
  fs: number,
  derivacion: string,
): Promise<string> {
  const f = new Float32Array(senal);
  const cab = new TextEncoder().encode(
    `${derivacion}|${fs}|${f.length}|`,
  );
  const bytes = new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
  const juntos = new Uint8Array(cab.length + bytes.length);
  juntos.set(cab, 0);
  juntos.set(bytes, cab.length);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", juntos);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
        .slice(0, 16);
    } catch {
      /* contexto no seguro: cae al hash local */
    }
  }
  return fnv1a(juntos).slice(0, 16);
}

/* ---------- esquema del JSON de resultados ---------- */

export interface ReporteJson {
  esquema: "ecg-portal.analisis";
  versionEsquema: 1;
  versionPortal: string;
  versionModelo: string;
  generadoIso: string;
  trazabilidad: {
    hashTramo: string;
    registro: string;
    derivacion: string;
    fsHz: number;
    duracionS: number;
    nPicosR: number;
    nIntervalosRR: number;
    nDerivaciones: number;
  };
  paciente: {
    grupoEdad: string;
    rangoFcReferencia: string;
  };
  fuente: string;
  medidas: {
    fcLpm: number;
    rrMs: number;
    sdnnMs: number;
    rmssdMs: number;
    pnn50Pct: number;
    cvRr: number;
    anchoQrsMs: number | null;
    espiculasMarcapasos: boolean | null;
    sqiPuntaje: number;
  };
  clasificacion: {
    clase: Clase;
    probs: Record<Clase, number>;
    margenTop1Top2: number;
    puntajes: Record<Clase, number>;
  };
  advertencias: Advertencia[];
  pasosAuditoria: PasoAuditoria[];
  aviso: string;
}

/** Ensambla el JSON de resultados del análisis. */
export function construirReporteJson(args: {
  res: ResultadoClasificacion;
  ctx: ContextoClasificacion;
  fuente: string;
  registro: MetadatosRegistro;
  nDerivaciones: number;
  hash: string;
  generadoIso?: string;
}): ReporteJson {
  const { res, ctx, fuente, registro, hash } = args;
  const rango = RANGO_EDAD[ctx.edad] || RANGO_EDAD.desconocida;
  return {
    esquema: "ecg-portal.analisis",
    versionEsquema: 1,
    versionPortal: VERSION_PORTAL,
    versionModelo: VERSION_MODELO,
    generadoIso: args.generadoIso ?? new Date().toISOString(),
    trazabilidad: {
      hashTramo: hash,
      registro: registro.nombre,
      derivacion: registro.derivacion,
      fsHz: registro.fs,
      duracionS: Math.round(registro.duracionS * 100) / 100,
      nPicosR: registro.nPicos,
      nIntervalosRR: registro.nRR,
      nDerivaciones: args.nDerivaciones,
    },
    paciente: {
      grupoEdad: rango.label,
      rangoFcReferencia: `${rango.lo}–${rango.hi} lpm`,
    },
    fuente,
    medidas: {
      fcLpm: Math.round(ctx.fc * 10) / 10,
      rrMs: Math.round(ctx.rrMedio * 10) / 10,
      sdnnMs: Number.isFinite(ctx.sdnn) ? Math.round(ctx.sdnn * 10) / 10 : null as unknown as number,
      rmssdMs: Number.isFinite(ctx.rmssd) ? Math.round(ctx.rmssd * 10) / 10 : null as unknown as number,
      pnn50Pct: Number.isFinite(ctx.pnn50) ? Math.round(ctx.pnn50 * 10) / 10 : null as unknown as number,
      cvRr: Math.round(ctx.cv * 10000) / 10000,
      anchoQrsMs: ctx.anchoQRS != null ? Math.round(ctx.anchoQRS * 10) / 10 : null,
      espiculasMarcapasos: ctx.espiculas,
      sqiPuntaje: Math.round(ctx.sqi.puntaje * 1000) / 1000,
    },
    clasificacion: {
      clase: res.clase,
      probs: res.probs,
      margenTop1Top2: Math.round(res.margen * 10000) / 10000,
      puntajes: res.puntajes,
    },
    advertencias: res.advertencias,
    pasosAuditoria: res.pasos,
    aviso: AVISO_EXPORT,
  };
}

/** Nombre de archivo para los resultados JSON del registro. */
export function nombreJson(nombreRegistro: string): string {
  return `resultado_ecg_${nombreRegistro.replace(/[^\w.-]+/g, "_").slice(0, 48) || "demo"}.json`;
}

/** Descarga el JSON de resultados como archivo local. */
export function descargarReporteJson(r: ReporteJson, nombreRegistro: string): void {
  const blob = new Blob([JSON.stringify(r, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombreJson(nombreRegistro);
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- resumen plano (telemedicina / chat) ---------- */

/** Resumen en texto plano del análisis, para copiar y pegar. */
export function resumenPlano(args: {
  res: ResultadoClasificacion;
  ctx: ContextoClasificacion;
  registro: MetadatosRegistro;
  hash: string;
}): string {
  const { res, ctx, registro, hash } = args;
  const rango = RANGO_EDAD[ctx.edad] || RANGO_EDAD.desconocida;
  const certeza = Math.round(res.probs[res.clase] * 100);
  const lineas: string[] = [
    "REPORTE ECG PEDIÁTRICO (demo académica — no es un dispositivo médico)",
    `Registro: ${registro.nombre} · Derivación ${registro.derivacion} · ${fmt(registro.fs, 0)} Hz · ${fmt(registro.duracionS, 1)} s`,
    `Ritmo sugerido: ${res.clase} (${certeza} %) · margen top1−top2: ${fmt(Math.round(res.margen * 100), 0)} pts`,
    `FC ${fmt(ctx.fc, 0)} lpm (rango ${rango.label}: ${rango.lo}–${rango.hi} lpm) · RR ${fmt(ctx.rrMedio, 0)} ms · QRS ${ctx.anchoQRS != null ? `${fmt(ctx.anchoQRS, 0)} ms` : "n/d"}`,
    `SDNN ${Number.isFinite(ctx.sdnn) ? `${fmt(ctx.sdnn, 0)} ms` : "—"} · RMSSD ${Number.isFinite(ctx.rmssd) ? `${fmt(ctx.rmssd, 0)} ms` : "—"} · pNN50 ${Number.isFinite(ctx.pnn50) ? `${fmt(ctx.pnn50, 0)} %` : "—"} (indicativos, ventana de 10 s)`,
    `SQI ${fmt(Math.round(ctx.sqi.puntaje * 100), 0)} % · Picos R: ${registro.nPicos} · RR válidos: ${registro.nRR}`,
  ];
  if (res.advertencias.length) {
    lineas.push("Advertencias:");
    for (const a of res.advertencias) {
      lineas.push(`  [${a.severidad}] ${a.texto} → ${a.accion}`);
    }
  } else {
    lineas.push("Sin advertencias para este tramo.");
  }
  lineas.push(
    `Hash del tramo: ${hash} · Motor: ${VERSION_MODELO} · ${new Date().toLocaleString("es-CL")}`,
  );
  return lineas.join("\n");
}

/** Copia al portapapeles con reserva para contextos sin Clipboard API. */
export async function copiarTexto(texto: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(texto);
      return true;
    }
  } catch {
    /* cae al método de reserva */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = texto;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* Utilidad compartida por la persistencia y la vista de registros. */
export const CLASES_EXPORT = CLASES;
