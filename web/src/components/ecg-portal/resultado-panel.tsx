"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  CircleAlert,
  CircleCheck,
  Info,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import {
  CLASES,
  CLASES_BARRA,
  COLOR_CLASE,
  CONFIANZA_MIN,
  DESC_CLASE,
  MARGEN_INCIERTO,
  P95_QRS_EDAD,
  RANGO_EDAD,
  fmt,
  type Clase,
  type ClaveEdad,
  type ContextoClasificacion,
  type ResultadoClasificacion,
  type Severidad,
} from "@/lib/ecg/signal";

/* ============================================================
   Panel de resultado dentro de la vista «Reporte» de la app:
   ritmo sugerido con margen top1−top2, probabilidades por clase
   con tooltips, medidas del tramo con rangos pediátricos por
   edad y advertencias del motor de reglas con severidad. La
   vista previa y las descargas (PDF/JSON) viven en la columna
   derecha de la vista Reporte.
   ============================================================ */

const SELLO: Record<
  Clase,
  { fondo: string; borde: string; texto: string }
> = {
  Sinusal: { fondo: "bg-emerald-50", borde: "border-emerald-300", texto: "text-emerald-700" },
  SVT: { fondo: "bg-amber-50", borde: "border-amber-300", texto: "text-amber-700" },
  VT: { fondo: "bg-red-50", borde: "border-red-300", texto: "text-red-700" },
  Paced: { fondo: "bg-violet-50", borde: "border-violet-300", texto: "text-violet-700" },
  Otro: { fondo: "bg-slate-50", borde: "border-slate-300", texto: "text-slate-700" },
};

type EstadoMedida = "ok" | "alerta" | "critico" | "info" | "nd";

const PUNTO: Record<EstadoMedida, string> = {
  ok: "bg-emerald-500",
  alerta: "bg-amber-500",
  critico: "bg-red-500",
  info: "bg-slate-400",
  nd: "bg-neutral-300",
};

const ESTILO_SEV: Record<
  Severidad,
  { caja: string; icono: typeof Info; etiqueta: string }
> = {
  info: { caja: "border-slate-200 bg-slate-50 text-slate-700", icono: Info, etiqueta: "Info" },
  advertencia: {
    caja: "border-amber-200 bg-amber-50 text-amber-900",
    icono: TriangleAlert,
    etiqueta: "Advertencia",
  },
  critico: {
    caja: "border-red-200 bg-red-50 text-red-900",
    icono: CircleAlert,
    etiqueta: "Crítico",
  },
};

interface Props {
  res: ResultadoClasificacion;
  ctx: ContextoClasificacion;
  onOtro: () => void;
}

export function ResultadoPanel({ res, ctx, onOtro }: Props) {
  const c = COLOR_CLASE[res.clase];
  const sello = SELLO[res.clase];
  const certeza = Math.round(res.probs[res.clase] * 100);
  const margenPts = Math.round(res.margen * 100);
  const incierta = res.probs[res.clase] < CONFIANZA_MIN || res.margen < MARGEN_INCIERTO;

  const regularidad =
    ctx.cv <= 0.06
      ? "Regular"
      : ctx.cv <= 0.12
        ? "Moderadamente irregular"
        : "Irregular";

  const rango = RANGO_EDAD[ctx.edad] || RANGO_EDAD.desconocida;
  const p95Qrs = P95_QRS_EDAD[ctx.edad] ?? P95_QRS_EDAD.desconocida;

  /* estado del ancho QRS respecto del percentil etario */
  const estadoQrs: EstadoMedida =
    ctx.anchoQRS == null
      ? "nd"
      : ctx.anchoQRS > p95Qrs
        ? ctx.anchoQRS >= 120
          ? "critico"
          : "alerta"
        : "ok";

  /* estado de la FC respecto del rango etario */
  const estadoFc: EstadoMedida =
    ctx.fc >= rango.lo && ctx.fc <= rango.hi
      ? "ok"
      : ctx.fc < rango.lo - 15 || ctx.fc > rango.hi + 15
        ? "critico"
        : "alerta";

  interface Medida {
    dt: string;
    dd: string;
    estado: EstadoMedida;
    tooltip: string;
  }

  const medidas: Medida[] = [
    {
      dt: "FC media",
      dd: `${fmt(ctx.fc, 0)} lpm`,
      estado: estadoFc,
      tooltip: `Rango esperado para «${rango.label}»: ${rango.lo}–${rango.hi} lpm. La edad indicada en la barra lateral ajusta este rango.`,
    },
    {
      dt: "RR medio",
      dd: `${fmt(ctx.rrMedio, 0)} ms`,
      estado: estadoFc,
      tooltip: "Intervalo medio entre picos R consecutivos; el inverso de la FC (60000 / RR).",
    },
    {
      dt: "SDNN",
      dd: Number.isFinite(ctx.sdnn) ? `${fmt(ctx.sdnn, 0)} ms` : "—",
      estado: "info",
      tooltip:
        "Desvío estándar de los intervalos RR. Con solo 10 s de señal es indicativo del tramo, no HRV clínica válida (requiere ≥5 min).",
    },
    {
      dt: "RMSSD",
      dd: Number.isFinite(ctx.rmssd) ? `${fmt(ctx.rmssd, 0)} ms` : "—",
      estado: "info",
      tooltip:
        "Raíz del promedio cuadrático de las diferencias sucesivas de RR. Indicativo en ventanas cortas; no es diagnóstico.",
    },
    {
      dt: "pNN50",
      dd: Number.isFinite(ctx.pnn50) ? `${fmt(ctx.pnn50, 0)} %` : "—",
      estado: "info",
      tooltip:
        "Porcentaje de diferencias RR sucesivas mayores de 50 ms. Indicativo en ventanas cortas; no es diagnóstico.",
    },
    {
      dt: "Regularidad",
      dd: regularidad,
      estado: ctx.cv <= 0.06 ? "ok" : "alerta",
      tooltip: `Coeficiente de variación de RR = ${fmt(ctx.cv, 3)}. Regular ≤ 0,06 · moderado ≤ 0,12 · irregular por encima.`,
    },
    {
      dt: "Ancho QRS",
      dd: ctx.anchoQRS != null ? `${fmt(ctx.anchoQRS, 0)} ms` : "No evaluable",
      estado: estadoQrs,
      tooltip: `Percentil 95 etario de referencia: ${p95Qrs} ms para «${rango.label}» (aproximación tipo Davignon).`,
    },
    {
      dt: "Espículas de marcapasos",
      dd:
        ctx.espiculas === true
          ? "Detectadas"
          : ctx.espiculas === false
            ? "No detectadas"
            : "No evaluable",
      estado: ctx.espiculas === true ? "info" : "nd",
      tooltip:
        "Saltos muy angostos y empinados antes del QRS: sugieren estimulación electrónica. Revise la tira interactiva para confirmar.",
    },
  ];

  const grupos: ClaveEdad[] = [
    "lactante",
    "preescolar",
    "escolarMenor",
    "escolarMayor",
    "adolescente",
    "desconocida",
  ];

  /* tabla etaria colapsada: por defecto solo la fila de la edad indicada */
  const [verTodasEdades, setVerTodasEdades] = useState(false);
  const gruposVisibles = verTodasEdades
    ? grupos
    : grupos.filter((g) => g === ctx.edad);

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-5" aria-live="polite">
        {/* cabecera: ritmo sugerido + certeza + margen */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div
            className={`flex flex-col items-center rounded-xl border-2 px-6 py-4 ${sello.fondo} ${sello.borde} ${sello.texto}`}
          >
            <span className="text-2xl font-bold tracking-wide">{res.clase}</span>
            <span className="text-xs text-muted-foreground">ritmo sugerido</span>
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-baseline gap-2">
              <span className={`text-5xl font-bold tabular-nums ${CLASES_BARRA[c].texto}`}>
                {certeza} %
              </span>
              <span className="text-sm text-muted-foreground">
                certeza estimada
              </span>
            </div>
            <p className="text-xs tabular-nums text-muted-foreground">
              margen top1−top2: {margenPts} pts
            </p>
            {incierta ? (
              <p className="flex w-fit items-center gap-1.5 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">
                <TriangleAlert className="h-3 w-3" aria-hidden="true" />
                Clasificación incierta
              </p>
            ) : null}
          </div>
        </div>

        {/* probabilidades por clase, con tooltip por clase */}
        <div className="space-y-2">
          {CLASES.map((k) => {
            const pct = Math.round(res.probs[k] * 100);
            const barras = CLASES_BARRA[COLOR_CLASE[k]];
            return (
              <div
                key={k}
                className="grid grid-cols-[7rem_1fr_3.5rem] items-center gap-3"
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className={`cursor-help truncate text-sm ${k === res.clase ? `font-semibold ${barras.texto}` : "text-muted-foreground"}`}
                    >
                      {k}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-[280px] text-xs leading-snug">
                    {DESC_CLASE[k]}
                  </TooltipContent>
                </Tooltip>
                <div className="h-3 overflow-hidden rounded-full bg-muted">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${barras.fill}`}
                    style={{ width: `${pct}%`, minWidth: pct > 0 ? 8 : 0 }}
                  />
                </div>
                <span className="text-right text-sm tabular-nums text-muted-foreground">
                  {pct} %
                </span>
              </div>
            );
          })}
        </div>

        {/* medidas del tramo con contexto etario */}
        <div>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              Medidas del tramo
            </h4>
            <p className="text-[11px] text-muted-foreground">
              Referencia etaria: {rango.label} ({rango.lo}–{rango.hi} lpm)
            </p>
          </div>
          <TooltipProvider delayDuration={150}>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
              {medidas.map((m) => (
                <Tooltip key={m.dt}>
                  <TooltipTrigger asChild>
                    <div className="cursor-help rounded-lg border border-border/60 bg-muted/40 px-3 py-2">
                      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${PUNTO[m.estado]}`}
                          aria-hidden="true"
                        />
                        {m.dt}
                      </dt>
                      <dd className="text-sm font-semibold tabular-nums">{m.dd}</dd>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-[280px] text-xs leading-snug">
                    {m.tooltip}
                  </TooltipContent>
                </Tooltip>
              ))}
            </dl>
          </TooltipProvider>
          <p className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-500">
            <Info className="h-3 w-3 shrink-0" aria-hidden="true" />
            SDNN, RMSSD y pNN50 con ventana de 10 s son indicativos, no HRV
            clínica válida (los estándares requieren ≥5 min).
          </p>

          {/* tabla de rangos FC por grupo etario (la edad se elige en la barra lateral) */}
          <div className="mt-3 overflow-hidden rounded-lg border border-border/60">
            <table className="w-full text-[11.5px]">
              <caption className="sr-only">
                Rangos de FC sinusal de referencia por grupo etario pediátrico
              </caption>
              <thead>
                <tr className="bg-muted/60 text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th scope="col" className="px-2.5 py-1.5 font-semibold">Grupo etario</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-semibold">FC normal (lpm)</th>
                </tr>
              </thead>
              <tbody>
                {gruposVisibles.map((g) => {
                  const r = RANGO_EDAD[g];
                  const activo = g === ctx.edad;
                  return (
                    <tr
                      key={g}
                      className={`border-t border-border/40 ${activo ? "bg-brand/[0.06] font-semibold text-neutral-800" : "text-muted-foreground"}`}
                    >
                      <td className="px-2.5 py-1">
                        {r.label}
                        {activo ? (
                          <span className="ml-1.5 rounded bg-brand/10 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-brand">
                            indicada
                          </span>
                        ) : null}
                      </td>
                      <td className="px-2.5 py-1 text-right tabular-nums">
                        {r.lo}–{r.hi}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="border-t border-border/40 bg-muted/30 px-2.5 py-1 text-right">
              <button
                type="button"
                onClick={() => setVerTodasEdades((v) => !v)}
                aria-expanded={verTodasEdades}
                className="text-[10.5px] font-semibold text-brand underline-offset-2 hover:underline"
              >
                {verTodasEdades ? "Ver menos" : `Ver todos (${grupos.length})`}
              </button>
            </div>
          </div>
        </div>

        {/* advertencias del motor de reglas, con severidad y acción */}
        <div>
          <h4 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Advertencias
          </h4>
          {res.advertencias.length ? (
            <ul className="space-y-2">
              {res.advertencias.map((a) => {
                const e = ESTILO_SEV[a.severidad];
                const Icono = e.icono;
                return (
                  <li
                    key={a.id}
                    className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${e.caja}`}
                  >
                    <Icono className="mt-0.5 h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
                    <div className="flex-1">
                      <span className="mr-1.5 rounded bg-black/5 px-1 py-px text-[9px] font-bold uppercase tracking-wide">
                        {e.etiqueta}
                      </span>
                      <span>{a.texto}</span>
                      <p className="mt-0.5 text-xs opacity-80">→ {a.accion}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="flex items-center gap-2 text-sm text-emerald-700">
              <CircleCheck className="h-4 w-4" aria-hidden="true" />
              Sin advertencias para este tramo.
            </p>
          )}
        </div>

        <p className="text-xs leading-relaxed text-neutral-400">
          Las probabilidades provienen del clasificador heurístico de
          demostración del portal; no corresponden al modelo F22 del proyecto.
          Confirme siempre con la evaluación clínica.
        </p>

        <div className="flex flex-wrap gap-2.5">
          <Button
            variant="secondary"
            onClick={onOtro}
            className="h-8 bg-neutral-100 text-[12px] text-neutral-700 hover:bg-neutral-200"
          >
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            Cargar otra señal
          </Button>
        </div>
      </div>
    </TooltipProvider>
  );
}
