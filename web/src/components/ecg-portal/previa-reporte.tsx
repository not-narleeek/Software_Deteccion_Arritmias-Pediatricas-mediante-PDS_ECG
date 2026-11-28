"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CircleAlert, Download, LoaderCircle } from "lucide-react";
import {
  generarReportePrevia,
  type MetadatosRegistro,
  type ReportePreviaPdf,
} from "@/lib/ecg/reporte-pdf";
import type {
  ClaveEdad,
  ContextoClasificacion,
  ResultadoClasificacion,
} from "@/lib/ecg/signal";

/* ============================================================
   Vista previa del reporte PDF dentro de la vista «Reporte»:
   genera el mismo documento que se descarga (jsPDF, en el
   navegador) y lo muestra en un visor integrado vía blob URL.
   La descarga reutiliza el archivo ya generado. Se regenera
   sola si cambian el resultado, la señal o la edad indicada.
   ============================================================ */

interface Props {
  res: ResultadoClasificacion;
  ctx: ContextoClasificacion;
  fuente: string;
  edadClave: ClaveEdad;
  /** Metadatos del registro para el PDF; nulos si no hay registro cargado. */
  registro: MetadatosRegistro | null;
  /** Señal y picos para incluir el trazo en el PDF. */
  senal?: Float32Array;
  picos?: number[];
  /** Hash de trazabilidad del tramo analizado. */
  hashTramo?: string;
  /** True si el registro es un caso demo (sello en el PDF). */
  esDemo?: boolean;
  /** Tiras de contexto por derivación para el anexo del PDF. */
  senalPorLead?: {
    nombre: string;
    senal: Float32Array;
    picos: number[];
  }[];
}

export function PreviaReportePdf({
  res,
  ctx,
  fuente,
  edadClave,
  registro,
  senal,
  picos,
  hashTramo,
  esDemo,
  senalPorLead,
}: Props) {
  const [previa, setPrevia] = useState<ReportePreviaPdf | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [intento, setIntento] = useState(0);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!registro) return;
    let vigente = true;
    generarReportePrevia({
      res,
      ctx,
      fuente,
      edadClave,
      registro,
      senal,
      picos,
      hashTramo,
      esDemo,
      senalPorLead,
      fechaStr: new Date().toLocaleString("es-CL"),
    })
      .then((r) => {
        if (!vigente) {
          r.revocar();
          return;
        }
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = r.url;
        setPrevia(r);
        setError(null);
      })
      .catch((e: unknown) => {
        if (vigente) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      vigente = false;
    };
  }, [intento, res, ctx, fuente, edadClave, registro, senal, picos, hashTramo, esDemo, senalPorLead]);

  /* libera la última URL del objeto al desmontar la vista */
  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  if (!registro) return null;

  const descargar = () => {
    if (!previa) return;
    const a = document.createElement("a");
    a.href = previa.url;
    a.download = previa.nombre;
    a.click();
  };

  return (
    <section aria-label="Vista previa del reporte PDF" className="flex flex-col gap-2">
      <p className="px-1 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
        Vista previa del reporte
      </p>
      <div className="overflow-hidden rounded-lg border border-neutral-200/80 bg-white shadow-sm">
        {error ? (
          <div className="flex h-[240px] flex-col items-center justify-center gap-2 px-6 text-center">
            <CircleAlert className="h-5 w-5 text-red-500" aria-hidden="true" />
            <p className="text-[11.5px] leading-snug text-neutral-500">
              No se pudo generar la vista previa: {error}
            </p>
            <Button
              variant="outline"
              onClick={() => setIntento((n) => n + 1)}
              className="h-7 border-neutral-200 text-[11.5px]"
            >
              Reintentar
            </Button>
          </div>
        ) : previa ? (
          <iframe
            src={previa.url}
            title="Vista previa del reporte en PDF"
            className="block h-[540px] w-full border-0"
          />
        ) : (
          <div
            className="flex h-[540px] flex-col items-center justify-center gap-2 text-[11.5px] text-neutral-400"
            role="status"
          >
            <LoaderCircle className="h-5 w-5 animate-spin text-brand" aria-hidden="true" />
            Generando vista previa del PDF…
          </div>
        )}
      </div>
      <Button
        variant="outline"
        onClick={descargar}
        disabled={!previa}
        className="h-8 border-neutral-200 text-[12px]"
      >
        <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
        {previa ? "Descargar PDF" : "Generando PDF…"}
      </Button>
      <p className="px-1 text-[9.5px] leading-snug text-neutral-400">
        Es el mismo documento que se descarga, generado en el navegador: la señal nunca
        sale del equipo. Si el visor no está disponible en su navegador (p. ej. en
        móviles), use «Descargar PDF».
      </p>
    </section>
  );
}
