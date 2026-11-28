"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { fmt } from "@/lib/ecg/signal";
import type { EtapaId } from "@/lib/ecg/dsp";
import type {
  Espectro,
  InspectorDerivacion,
  MetricasPorEtapa,
} from "@/lib/ecg/inspector-core";

/* ============================================================
   Inspector de cadena DSP — vista Analizar.

   Fila de chips (tablist) con las etapas del pipeline: Cruda →
   PA 0,5 Hz → Notch 50 → PB 40 → Normalizada → Picos R. El chip
   activo se dibuja en el canvas principal, con zoom/pan
   compartido entre etapas (una sola vista en muestras). Incluye:
   - modo antes/después (Cruda | Filtrada) con superposición
     (cruda en gris detrás de la señal activa en azul)
   - marcadores de picos R solo en la etapa «Picos R»
   - panel de detalle por etapa: qué hace en lenguaje plano,
     parámetros y efecto cuantificado vs. la etapa previa
   - mini-espectro FFT (0–130 Hz) de la etapa activa (los datos
     llegan ya calculados del Web Worker de lectura)
   - encendido progresivo de chips durante el análisis, en el
     orden del pipeline (coherente con el stepper del flujo)
   ============================================================ */

const ALTURA = 240;
const ZOOM_FACTOR = 1.25;
const MIN_VISTA_S = 0.5;
const HZ_FIN = 130; // banda dibujada del mini-espectro (coincide con el core)

/** Metadatos de una etapa del inspector. */
interface MetaEtapa {
  id: EtapaId | "picos";
  chip: string;
  completa: string;
  /** Qué hace, en lenguaje plano. */
  queHace: string;
  /** Parámetros aplicados. */
  parametros: string;
}

const ETAPAS: MetaEtapa[] = [
  {
    id: "cruda",
    chip: "Cruda",
    completa: "Señal cruda (sin filtrar)",
    queHace:
      "La señal tal como salió del equipo, ya remuestreada a 500 Hz y sin filtrar. Aquí se ven la deriva lenta de la línea base, la interferencia de la red eléctrica a 50 Hz y el ruido de alta frecuencia que los filtros van a quitar.",
    parametros: "Remuestreo a 500 Hz (anti-alias + interpolación lineal)",
  },
  {
    id: "pasoAlto",
    chip: "PA 0,5 Hz",
    completa: "Tras paso alto de 0,5 Hz",
    queHace:
      "Quita la deriva lenta de la línea base (respiración, contacto de los electrodos): atenúa todo lo más lento que 0,5 Hz y deja pasar los latidos sin moverlos en el tiempo.",
    parametros: "Paso alto Butterworth de orden 4 · corte 0,5 Hz · fase cero",
  },
  {
    id: "notch",
    chip: "Notch 50",
    completa: "Tras notch de 50 Hz",
    queHace:
      "Apaga casi por completo la interferencia de 50 Hz de la red eléctrica con una muesca angosta que no toca el resto del ECG.",
    parametros: "Notch IIR centrado en 50 Hz · factor Q 35 · fase cero",
  },
  {
    id: "pasoBajo",
    chip: "PB 40",
    completa: "Tras paso bajo de 40 Hz",
    queHace:
      "Deja pasar solo la banda útil del ECG (por debajo de 40 Hz) y atenúa el ruido muscular y electrónico de alta frecuencia. Esta es la señal que se analiza y clasifica.",
    parametros: "Paso bajo Butterworth de orden 4 · corte 40 Hz · fase cero",
  },
  {
    id: "normalizada",
    chip: "Normalizada",
    completa: "Señal normalizada (z-score)",
    queHace:
      "Centra la señal en 0 y la escala a desvío 1 (z-score por derivación): la misma normalización con que el modelo F22 del proyecto recibe cada derivación. El clasificador heurístico de esta demo sigue trabajando en mV.",
    parametros: "z-score por derivación sobre el tramo (media 0 · desvío 1)",
  },
  {
    id: "picos",
    chip: "Picos R",
    completa: "Picos R detectados",
    queHace:
      "Sobre la señal filtrada se detectan los picos R con un umbral adaptativo: de aquí salen los intervalos RR, la variabilidad y la clasificación del ritmo.",
    parametros:
      "Umbral adaptativo sobre señal suavizada (~10 ms) · distancia mínima 200 ms",
  },
];

/** Lee --brand del tema; usa un azul equivalente como reserva. */
function colorBrand(): string {
  if (typeof window === "undefined") return "#3b54e0";
  const v = getComputedStyle(document.documentElement)
    .getPropertyValue("--brand")
    .trim();
  return v || "#3b54e0";
}

/* ---------- mini-espectro FFT (120×60 px) ---------- */

/** Espectro de amplitud de la etapa activa, bajado por columnas al
    ancho del canvas (los datos llegan del worker, ya con FFT hecha). */
function EspectroMini({
  espectro,
  marcas,
}: {
  espectro: Espectro | null;
  marcas: { hz: number; color: string }[];
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    const W = 120;
    const H = 60;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, W, H);
    const altoTrazo = H - 12;

    if (espectro && espectro.magnitudes.length) {
      /* downsampling: máximo de amplitud por columna de píxel */
      const cols = W - 2;
      const hzPorCol = HZ_FIN / cols;
      const vals = new Float32Array(cols);
      let max = 1e-12;
      for (let c = 0; c < cols; c++) {
        const b0 = Math.floor((c * hzPorCol) / espectro.hzPorBin);
        const b1 = Math.max(
          b0 + 1,
          Math.ceil(((c + 1) * hzPorCol) / espectro.hzPorBin),
        );
        let m = 0;
        for (
          let b = b0;
          b < b1 && b < espectro.magnitudes.length;
          b++
        ) {
          m = Math.max(m, espectro.magnitudes[b]);
        }
        vals[c] = m;
        if (m > max) max = m;
      }
      /* área + línea */
      g.beginPath();
      g.moveTo(1, altoTrazo);
      for (let c = 0; c < cols; c++) {
        g.lineTo(1 + c, altoTrazo - (vals[c] / max) * (altoTrazo - 2));
      }
      g.lineTo(W - 1, altoTrazo);
      g.closePath();
      g.fillStyle = "rgba(59,84,224,0.16)";
      g.fill();
      g.beginPath();
      for (let c = 0; c < cols; c++) {
        const y = altoTrazo - (vals[c] / max) * (altoTrazo - 2);
        if (c === 0) g.moveTo(1 + c, y);
        else g.lineTo(1 + c, y);
      }
      g.strokeStyle = colorBrand();
      g.lineWidth = 1;
      g.stroke();
      /* marcas de frecuencia (notch 50 Hz, corte del paso bajo 40 Hz) */
      for (const marca of marcas) {
        const x = 1 + (marca.hz / HZ_FIN) * cols;
        g.strokeStyle = marca.color;
        g.setLineDash([2, 2]);
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(Math.round(x) + 0.5, 1);
        g.lineTo(Math.round(x) + 0.5, altoTrazo);
        g.stroke();
        g.setLineDash([]);
      }
    }

    /* eje de frecuencias */
    g.fillStyle = "rgba(82,90,110,0.75)";
    g.font = "7px system-ui, sans-serif";
    g.fillText("0", 1, H - 2);
    const x50 = 1 + (50 / HZ_FIN) * (W - 2);
    g.fillText("50", Math.min(W - 12, x50 - 5), H - 2);
    g.fillText("130 Hz", W - 26, H - 2);
  }, [espectro, marcas]);
  const descripcion = espectro
    ? `Mini-espectro de la etapa activa entre 0 y ${HZ_FIN} Hz; las líneas punteadas marcan 50 Hz y el corte del paso bajo.`
    : "Mini-espectro no disponible para esta etapa.";
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={descripcion}
      className="rounded border border-neutral-200 bg-white"
    />
  );
}

/* ---------- canvas de la etapa con zoom/pan compartido ---------- */

interface PropsCanvas {
  principal: Float32Array | null;
  /** Señal cruda en gris, detrás (superposición antes/después). */
  secundaria: Float32Array | null;
  picos: number[];
  mostrarPicos: boolean;
  fs: number;
  vista: [number, number];
  onVista: (ini: number, fin: number) => void;
  /** Insignia opcional (RR) sobre el lienzo. */
  insignia?: React.ReactNode;
  descripcion: string;
}

function CanvasEtapa({
  principal,
  secundaria,
  picos,
  mostrarPicos,
  fs,
  vista,
  onVista,
  insignia,
  descripcion,
}: PropsCanvas) {
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const arrastre = useRef({ activo: false, x: 0, movio: false });

  const [ini, fin] = vista;
  const n = principal?.length ?? 0;
  const anchoMuestras = Math.max(2, fin - ini);

  const fijarVista = useCallback(
    (i: number, f: number) => {
      const minW = Math.round(MIN_VISTA_S * fs);
      const w = Math.min(Math.max(f - i, minW), Math.max(1, n));
      const inicio = Math.min(Math.max(0, i), Math.max(0, n - w));
      onVista(inicio, inicio + w);
    },
    [fs, n, onVista],
  );

  /* rueda: acercar/alejar centrado en el cursor (listener no pasivo) */
  useEffect(() => {
    const c = contenedorRef.current;
    if (!c || !n) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      const centroFrac = Math.min(
        1,
        Math.max(0, (e.clientX - rect.left) / rect.width),
      );
      const centro = ini + centroFrac * anchoMuestras;
      const f = e.deltaY > 0 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR;
      fijarVista(centro - (centro - ini) * f, centro + (fin - centro) * f);
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [ini, fin, anchoMuestras, fijarVista, n]);

  /* teclado: flechas desplazan, +/− acerca */
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const paso = anchoMuestras * 0.1;
    if (e.key === "ArrowLeft") fijarVista(ini - paso, fin - paso);
    else if (e.key === "ArrowRight") fijarVista(ini + paso, fin + paso);
    else if (e.key === "+" || e.key === "=")
      fijarVista(ini + anchoMuestras * 0.125, fin - anchoMuestras * 0.125);
    else if (e.key === "-")
      fijarVista(ini - anchoMuestras * 0.125, fin + anchoMuestras * 0.125);
    else if (e.key === "Home") fijarVista(0, anchoMuestras);
    else if (e.key === "End") fijarVista(n - anchoMuestras, n);
    else return;
    e.preventDefault();
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const contenedor = contenedorRef.current;
    if (!canvas || !contenedor) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dibujar = () => {
      const w = contenedor.clientWidth || 640;
      const h = ALTURA;
      const zoomActivo =
        parseFloat(getComputedStyle(contenedor).zoom || "1") || 1;
      const dpr = (window.devicePixelRatio || 1) * zoomActivo;
      const targetW = Math.round(w * dpr);
      const targetH = Math.round(h * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!principal || principal.length < 2) return;

      /* escala vertical conjunta (percentiles 1–99 de lo visible): la
         superposición comparte eje con la señal activa */
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of secundaria ? [principal, secundaria] : [principal]) {
        const a = Math.max(0, Math.floor(ini));
        const b = Math.min(s.length, Math.ceil(fin));
        if (b - a < 2) continue;
        const orden = Array.from(s.subarray(a, b)).sort((x, y) => x - y);
        lo = Math.min(lo, orden[Math.floor(orden.length * 0.01)]);
        hi = Math.max(hi, orden[Math.floor(orden.length * 0.99)]);
      }
      if (!Number.isFinite(lo)) return;
      const centro = (lo + hi) / 2;
      const escala = (h * 0.68) / Math.max(0.2, hi - lo);
      const X = (m: number) => ((m - ini) / anchoMuestras) * w;
      const Y = (v: number) => h / 2 - (v - centro) * escala;

      /* líneas de referencia punteadas */
      ctx.save();
      ctx.setLineDash([2, 6]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(18,22,38,0.10)";
      for (const f of [0.26, 0.52, 0.78]) {
        const yy = Math.round(h * f) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, yy);
        ctx.lineTo(w, yy);
        ctx.stroke();
      }
      ctx.restore();

      /* etiquetas de tiempo con paso adaptativo: el paso debe dejar
         ~44 px entre etiquetas para que no se monten */
      const pxPorS = w / (anchoMuestras / fs);
      const pasoS =
        [0.2, 0.5, 1, 2, 5].find((p) => p * pxPorS >= 44) ?? 10;
      ctx.fillStyle = "rgba(82,90,110,0.6)";
      ctx.font = "9px system-ui, sans-serif";
      for (
        let s = Math.ceil(ini / fs / pasoS) * pasoS;
        s <= fin / fs;
        s += pasoS
      ) {
        const x = X(s * fs);
        if (x < 14 || x > w - 14) continue;
        ctx.fillText(
          fmt(s, pasoS < 1 ? 1 : 0),
          x - (pasoS < 1 ? 7 : 4),
          h - 7,
        );
        ctx.strokeStyle = "rgba(18,22,38,0.18)";
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, h - 12);
        ctx.lineTo(Math.round(x) + 0.5, h);
        ctx.stroke();
      }

      /* trazado con downsampling al ancho del canvas: envolvente
         mín/máx por columna al alejar (conserva los QRS), por muestra
         al acercar */
      const trazar = (s: Float32Array, color: string, ancho: number) => {
        const i0 = Math.max(0, Math.floor(ini));
        const i1 = Math.min(s.length, Math.ceil(fin));
        if (i1 - i0 < 2) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = ancho;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        if (i1 - i0 > w * 1.5) {
          const pasoM = (i1 - i0) / w;
          const minimos = new Float64Array(w);
          const maximos = new Float64Array(w);
          for (let c = 0; c < w; c++) {
            const a = i0 + c * pasoM;
            const b = Math.min(i1, Math.max(a + 1, i0 + (c + 1) * pasoM));
            let mn = Infinity;
            let mx = -Infinity;
            for (let i = Math.floor(a); i < b; i++) {
              const v = s[i];
              if (v < mn) mn = v;
              if (v > mx) mx = v;
            }
            minimos[c] = mn;
            maximos[c] = mx;
          }
          for (let c = 0; c < w; c++) {
            const x = c + 0.5;
            if (c === 0) ctx.moveTo(x, Y(maximos[c]));
            else ctx.lineTo(x, Y(maximos[c]));
          }
          for (let c = w - 1; c >= 0; c--) ctx.lineTo(c + 0.5, Y(minimos[c]));
        } else {
          for (let i = i0; i < i1; i++) {
            const x = X(i);
            const y = Y(s[i]);
            if (i === i0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      };

      /* cruda en gris detrás, misma escala y eje temporal */
      if (secundaria) trazar(secundaria, "rgba(100,116,139,0.45)", 1.2);
      trazar(principal, colorBrand(), secundaria ? 1.6 : 1.8);

      /* marcadores de picos R: solo en la etapa «Picos R» */
      if (mostrarPicos) {
        for (const p of picos) {
          if (p < ini || p >= fin || p < 0 || p >= principal.length) continue;
          const x = X(p);
          ctx.beginPath();
          ctx.arc(x, Y(principal[p]), 4, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.fill();
          ctx.lineWidth = 1.8;
          ctx.strokeStyle = colorBrand();
          ctx.stroke();
        }
      }

      /* barra inferior: ventana visible respecto del tramo completo */
      ctx.fillStyle = "rgba(18,22,38,0.08)";
      ctx.fillRect(0, h - 3, w, 3);
      ctx.fillStyle = colorBrand();
      ctx.fillRect(X(ini), h - 3, Math.max(4, X(fin) - X(ini)), 3);
    };

    dibujar();
    const observer = new ResizeObserver(() => dibujar());
    observer.observe(contenedor);
    return () => observer.disconnect();
  }, [principal, secundaria, picos, mostrarPicos, fs, ini, fin, anchoMuestras]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    arrastre.current = { activo: true, x: e.clientX, movio: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!arrastre.current.activo) return;
    const dx = e.clientX - arrastre.current.x;
    if (Math.abs(dx) < 3) return;
    arrastre.current.movio = true;
    arrastre.current.x = e.clientX;
    const wCss = e.currentTarget.clientWidth;
    const dMuestras = (dx / Math.max(1, wCss)) * anchoMuestras;
    fijarVista(ini - dMuestras, fin - dMuestras);
  };

  const onPointerUp = () => {
    arrastre.current.activo = false;
  };

  return (
    <div
      ref={contenedorRef}
      tabIndex={0}
      role="application"
      aria-label={descripcion}
      onKeyDown={onKeyDown}
      className="relative overflow-hidden rounded-lg border border-neutral-200/80 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={descripcion}
        style={{ height: ALTURA, cursor: "grab", touchAction: "none" }}
        className="w-full select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      />
      {insignia}
      {/* controles de zoom */}
      <div className="absolute right-1.5 top-1.5 flex gap-1">
        <button
          type="button"
          onClick={() =>
            fijarVista(
              ini - anchoMuestras * 0.125,
              fin + anchoMuestras * 0.125,
            )
          }
          aria-label="Alejar la vista de la señal"
          className="flex h-6 w-6 items-center justify-center rounded border border-neutral-200 bg-white/90 text-neutral-600 hover:bg-neutral-50"
        >
          <ZoomOut className="h-3 w-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() =>
            fijarVista(
              ini + anchoMuestras * 0.125,
              fin - anchoMuestras * 0.125,
            )
          }
          aria-label="Acercar la vista de la señal"
          className="flex h-6 w-6 items-center justify-center rounded border border-neutral-200 bg-white/90 text-neutral-600 hover:bg-neutral-50"
        >
          <ZoomIn className="h-3 w-3" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onVista(0, Math.max(1, n))}
          aria-label="Ver el tramo completo"
          className="flex h-6 w-6 items-center justify-center rounded border border-neutral-200 bg-white/90 text-neutral-600 hover:bg-neutral-50"
        >
          <Maximize className="h-3 w-3" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/* ---------- efectos cuantificados por etapa ---------- */

/** Efecto cuantificado de la etapa activa, comparado con la etapa
    previa de la cadena (absoluto para la cruda y los picos R). */
function efectosEtapa(
  id: MetaEtapa["id"],
  metricas: MetricasPorEtapa | null,
  deteccion: { n: number; rrMedioMs: number | null; nCruda: number | null },
): { etiqueta: string; valor: string }[] {
  if (!metricas) {
    return [
      { etiqueta: "Picos R detectados", valor: `${deteccion.n}` },
      {
        etiqueta: "RR medio",
        valor:
          deteccion.rrMedioMs != null
            ? `${fmt(deteccion.rrMedioMs, 0)} ms`
            : "n/d",
      },
    ];
  }
  const reduccion = (antes: number, despues: number) =>
    antes > 0
      ? `reducción ${fmt(Math.max(0, (1 - despues / antes) * 100), 0)} %`
      : "sin cambio";
  switch (id) {
    case "cruda":
      return [
        {
          etiqueta: "Línea base (onda lenta)",
          valor: `${fmt(metricas.cruda.deambuloBaseMv, 2)} mV`,
        },
        {
          etiqueta: "Amplitud en 50 Hz",
          valor: `${fmt(metricas.cruda.amplitud50HzMv, 2)} mV`,
        },
        {
          etiqueta: "Energía sobre 40 Hz",
          valor: `${fmt(metricas.cruda.energiaAltaFrec * 100, 1)} % del total`,
        },
        {
          etiqueta: "μ / σ",
          valor: `${fmt(metricas.cruda.mu, 2)} / ${fmt(metricas.cruda.sigma, 2)} mV`,
        },
        {
          etiqueta: "Picos R sobre la cruda",
          valor: `${metricas.cruda.picos}`,
        },
      ];
    case "pasoAlto": {
      const a = metricas.cruda;
      const b = metricas.pasoAlto;
      return [
        {
          etiqueta: "Línea base (onda lenta)",
          valor: `${fmt(a.deambuloBaseMv, 2)} → ${fmt(b.deambuloBaseMv, 2)} mV (${reduccion(a.deambuloBaseMv, b.deambuloBaseMv)})`,
        },
        {
          etiqueta: "μ / σ",
          valor: `${fmt(b.mu, 2)} / ${fmt(b.sigma, 2)} mV`,
        },
        { etiqueta: "Picos R", valor: `${b.picos}` },
      ];
    }
    case "notch": {
      const a = metricas.pasoAlto;
      const b = metricas.notch;
      return [
        {
          etiqueta: "Amplitud en 50 Hz",
          valor: `${fmt(a.amplitud50HzMv, 2)} → ${fmt(b.amplitud50HzMv, 2)} mV (${reduccion(a.amplitud50HzMv, b.amplitud50HzMv)})`,
        },
        {
          etiqueta: "Energía sobre 40 Hz",
          valor: `${fmt(b.energiaAltaFrec * 100, 1)} % del total`,
        },
        { etiqueta: "Picos R", valor: `${b.picos}` },
      ];
    }
    case "pasoBajo": {
      const a = metricas.notch;
      const b = metricas.pasoBajo;
      /* la energía >40 Hz ya queda chica tras el notch: 2 decimales
         para que la reducción se lea en los valores, no solo en % */
      return [
        {
          etiqueta: "Energía sobre 40 Hz",
          valor: `${fmt(a.energiaAltaFrec * 100, 2)} % → ${fmt(b.energiaAltaFrec * 100, 2)} % (${reduccion(a.energiaAltaFrec, b.energiaAltaFrec)})`,
        },
        {
          etiqueta: "μ / σ",
          valor: `${fmt(b.mu, 2)} / ${fmt(b.sigma, 2)} mV`,
        },
        { etiqueta: "Picos R", valor: `${b.picos}` },
      ];
    }
    case "normalizada": {
      const a = metricas.pasoBajo;
      const b = metricas.normalizada;
      const limpiar0 = (v: number) => (Math.abs(v) < 0.005 ? 0 : v);
      return [
        {
          etiqueta: "Media (μ)",
          valor: `${fmt(limpiar0(a.mu), 2)} → ${fmt(limpiar0(b.mu), 2)}`,
        },
        {
          etiqueta: "Desvío (σ)",
          valor: `${fmt(a.sigma, 2)} → ${fmt(b.sigma, 2)} (objetivo 1)`,
        },
        { etiqueta: "Unidad", valor: "mV → σ (adimensional)" },
      ];
    }
    case "picos":
      return [
        {
          etiqueta: "Picos R detectados",
          valor:
            deteccion.nCruda != null
              ? `${deteccion.n} (cruda: ${deteccion.nCruda})`
              : `${deteccion.n}`,
        },
        {
          etiqueta: "RR medio",
          valor:
            deteccion.rrMedioMs != null
              ? `${fmt(deteccion.rrMedioMs, 0)} ms ≈ ${fmt(60000 / deteccion.rrMedioMs, 0)} lpm`
              : "n/d",
        },
      ];
  }
}

/* ============================================================
   Componente principal: chips + canvas + detalle
   ============================================================ */

interface Props {
  /** Señal analizada (salida del paso bajo, en mV): etapa «Picos R». */
  senal: Float32Array;
  picos: number[];
  rr: number[];
  fs: number;
  /** Etapas + métricas + espectros de la derivación activa; null al
      reabrir un análisis del historial (no hay registro original). */
  inspector: InspectorDerivacion | null;
  /** Identidad del tramo/derivación: reinicia vista y encendido. */
  resetKey: string;
  /** Ventanas de 10 s generadas por el registro (chips W1, W2…). */
  nVentanas: number;
}

export function InspectorCadena({
  senal,
  picos,
  rr,
  fs,
  inspector,
  resetKey,
  nVentanas,
}: Props) {
  /* encendido progresivo de los chips, en orden de pipeline */
  const [reveladas, setReveladas] = useState(ETAPAS.length);
  const [activa, setActiva] = useState<MetaEtapa["id"]>("picos");
  /* el usuario fijó un chip a mano: se respeta en el encendido */
  const fijadoRef = useRef(false);
  const [vista, setVista] = useState<[number, number] | null>(null);
  const [superponer, setSuperponer] = useState(false);
  const [ventanaActiva, setVentanaActiva] = useState(0);

  const disponible = useCallback(
    (id: MetaEtapa["id"]) => id === "picos" || !!inspector,
    [inspector],
  );

  /* nueva derivación/tramo: reinicia vista, superposición y encendido
     progresivo (respetando preferencias de movimiento reducido) */
  useEffect(() => {
    fijadoRef.current = false;
    setVista(null);
    setSuperponer(false);
    setVentanaActiva(0);
    const reducir = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reducir || !inspector) {
      setReveladas(ETAPAS.length);
      setActiva("picos");
      return;
    }
    setReveladas(1);
    setActiva("cruda");
    const timers: number[] = [];
    for (let i = 2; i <= ETAPAS.length; i++) {
      timers.push(window.setTimeout(() => setReveladas(i), 140 * (i - 1)));
    }
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [resetKey, inspector]);

  /* durante el encendido el chip activo sigue a la última etapa
     revelada (así el lienzo recorre el pipeline en vivo) */
  useEffect(() => {
    if (fijadoRef.current) return;
    const objetivo = ETAPAS[reveladas - 1].id;
    if (disponible(objetivo)) setActiva(objetivo);
  }, [reveladas, disponible]);

  const senalDe = useCallback(
    (id: MetaEtapa["id"]): Float32Array | null => {
      if (id === "picos") return senal;
      return inspector?.etapas.find((e) => e.id === id)?.senal ?? null;
    },
    [senal, inspector],
  );

  const principal = senalDe(activa);
  const n = principal?.length ?? senal.length;
  const vistaActual: [number, number] = vista ?? [0, Math.max(1, n)];
  const fijarVista = useCallback(
    (ini: number, fin: number) => {
      const minW = Math.round(MIN_VISTA_S * fs);
      const w = Math.min(Math.max(fin - ini, minW), Math.max(1, n));
      const inicio = Math.min(Math.max(0, ini), Math.max(0, n - w));
      setVista([inicio, inicio + w]);
    },
    [fs, n],
  );

  const meta = ETAPAS.find((e) => e.id === activa) ?? ETAPAS[ETAPAS.length - 1];
  const superponerActiva =
    superponer && activa !== "cruda" && activa !== "normalizada" && !!inspector;
  const cruda = inspector?.etapas.find((e) => e.id === "cruda")?.senal ?? null;

  /* métricas de la etapa activa: los picos R comparten métricas con el
     paso bajo (misma señal); la detección mostrada es la del estado */
  const metricasActivas: MetricasPorEtapa | null =
    inspector?.metricas ?? null;
  const rrMedioMs = rr.length
    ? rr.reduce((a, b) => a + b, 0) / rr.length
    : null;
  const efectos = efectosEtapa(activa, metricasActivas, {
    n: picos.length,
    rrMedioMs,
    nCruda: inspector?.metricas.cruda.picos ?? null,
  });

  /* espectro de la etapa activa (los picos R usan el del paso bajo:
     es exactamente la señal que se clasifica) */
  const espectroId: EtapaId =
    activa === "picos" ? "pasoBajo" : (activa as EtapaId);
  const espectro = inspector?.espectros[espectroId] ?? null;
  const marcasEspectro = useMemo(() => {
    const marcas: { hz: number; color: string }[] = [
      { hz: 50, color: "#dc2626" },
    ];
    if (activa === "pasoBajo" || activa === "picos")
      marcas.push({ hz: 40, color: "#64748b" });
    return marcas;
  }, [activa]);

  /* navegación del tablist por teclado (roving tabindex) */
  const onTablistKey = (e: React.KeyboardEvent) => {
    const navegables = ETAPAS.map((et, i) => ({ et, i })).filter(
      ({ et, i }) => i < reveladas && disponible(et.id),
    );
    if (!navegables.length) return;
    const pos = navegables.findIndex(({ et }) => et.id === activa);
    let destino = pos;
    if (e.key === "ArrowRight" || e.key === "ArrowDown")
      destino = Math.min(navegables.length - 1, pos + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp")
      destino = Math.max(0, pos - 1);
    else if (e.key === "Home") destino = 0;
    else if (e.key === "End") destino = navegables.length - 1;
    else return;
    e.preventDefault();
    fijadoRef.current = true;
    setActiva(navegables[destino].et.id);
  };

  const elegirChip = (id: MetaEtapa["id"], habilitado: boolean) => {
    if (!habilitado) return;
    fijadoRef.current = true;
    setActiva(id);
  };

  /* chips de ventana (W1, W2…): tramos de 10 s, si el registro genera
     más de uno; con la ventana única del modelo hoy no aparecen */
  const ventanas = Array.from(
    { length: Math.max(0, nVentanas) },
    (_, i) => i,
  );

  return (
    <div className="flex flex-col gap-2" aria-label="Inspector de cadena DSP">
      {/* encabezado: título + modo antes/después */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
          Cadena DSP
        </span>
        <div
          className="flex items-center gap-1"
          role="group"
          aria-label="Modo antes y después"
        >
          <button
            type="button"
            aria-pressed={activa === "cruda"}
            title="Ver la señal sin filtrar"
            onClick={() => elegirChip("cruda", disponible("cruda"))}
            disabled={!disponible("cruda")}
            className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              activa === "cruda"
                ? "border-brand bg-brand text-white"
                : "border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"
            }`}
          >
            Cruda
          </button>
          <button
            type="button"
            aria-pressed={activa === "pasoBajo"}
            title="Ver la señal filtrada (salida del paso bajo)"
            onClick={() => elegirChip("pasoBajo", disponible("pasoBajo"))}
            disabled={!disponible("pasoBajo")}
            className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              activa === "pasoBajo"
                ? "border-brand bg-brand text-white"
                : "border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"
            }`}
          >
            Filtrada
          </button>
        </div>
        <label
          className="flex items-center gap-1.5 text-[10.5px] font-medium text-neutral-600"
          title={
            activa === "cruda" || activa === "normalizada"
              ? "La superposición compara en mV: elija una etapa filtrada"
              : "Dibuja la señal cruda en gris detrás de la etapa activa"
          }
        >
          <input
            type="checkbox"
            checked={superponerActiva}
            disabled={
              !inspector || activa === "cruda" || activa === "normalizada"
            }
            onChange={(e) => setSuperponer(e.target.checked)}
            className="accent-[color:var(--brand)]"
          />
          Superponer cruda (gris)
        </label>
        {superponerActiva ? (
          <span className="text-[9.5px] text-neutral-400">
            gris: cruda · azul: {meta.completa.toLowerCase()}
          </span>
        ) : null}
        <span className="ml-auto hidden text-[9.5px] text-neutral-400 lg:block">
          arrastre para desplazar · rueda para acercar · flechas y +/− por
          teclado
        </span>
      </div>

      {/* chips de etapa (tablist): se encienden siguiendo el pipeline */}
      <div
        role="tablist"
        aria-label="Etapas de la cadena DSP"
        aria-orientation="horizontal"
        onKeyDown={onTablistKey}
        className="flex flex-wrap items-center gap-1.5"
      >
        {ETAPAS.map((et, i) => {
          const revelada = i < reveladas;
          const habilitado = revelada && disponible(et.id);
          const activo = activa === et.id;
          const title = !disponible(et.id)
            ? "Etapa no disponible: reabrir del historial usa la señal ya filtrada"
            : !revelada
              ? "Etapa en espera del pipeline…"
              : et.completa;
          return (
            <button
              key={et.id}
              type="button"
              role="tab"
              id={`tab-etapa-${et.id}`}
              aria-selected={activo}
              aria-controls="panel-etapa-dsp"
              aria-disabled={!habilitado || undefined}
              tabIndex={activo ? 0 : -1}
              title={title}
              onClick={() => elegirChip(et.id, habilitado)}
              className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-all focus-visible:outline-2 focus-visible:outline-sem-senal ${
                activo
                  ? "border-sem-senal bg-sem-senal/10 font-semibold text-sem-senal"
                  : habilitado
                    ? "border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"
                    : "cursor-not-allowed border-neutral-100 bg-neutral-50 text-neutral-300"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  activo
                    ? "bg-sem-senal"
                    : habilitado
                      ? "bg-neutral-300"
                      : "bg-neutral-200"
                }`}
              />
              {et.chip}
              {!habilitado && revelada ? (
                <span aria-hidden="true" className="text-[9px]">
                  · n/d
                </span>
              ) : null}
            </button>
          );
        })}
        {/* chips de ventana de 10 s (solo con más de una ventana) */}
        {ventanas.length > 1 ? (
          <span
            className="ml-2 flex items-center gap-1"
            role="group"
            aria-label="Ventanas de análisis de 10 segundos"
          >
            <span className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
              Ventanas
            </span>
            {ventanas.map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={ventanaActiva === w}
                title={`Ir a la ventana W${w + 1} (${w * 10}–${(w + 1) * 10} s del registro)`}
                onClick={() => {
                  setVentanaActiva(w);
                  fijarVista(
                    Math.round(w * 10 * fs),
                    Math.round(Math.min((w + 1) * 10, nVentanas) * 10 * fs),
                  );
                }}
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                  ventanaActiva === w
                    ? "border-brand bg-brand/10 text-brand"
                    : "border-neutral-200 bg-white text-neutral-500 hover:bg-neutral-50"
                }`}
              >
                W{w + 1}
              </button>
            ))}
          </span>
        ) : null}
      </div>

      {/* lienzo de la etapa activa (zoom/pan compartido entre etapas) */}
      <div role="tabpanel" id="panel-etapa-dsp" aria-labelledby={`tab-etapa-${activa}`}>
        <CanvasEtapa
          principal={principal}
          secundaria={superponerActiva ? cruda : null}
          picos={picos}
          mostrarPicos={activa === "picos"}
          fs={fs}
          vista={vistaActual}
          onVista={(ini, fin) => setVista([ini, fin])}
          descripcion={`Señal de la etapa ${meta.completa}. Use flechas para desplazar, más y menos para acercar; el zoom se mantiene al cambiar de etapa.`}
          insignia={
            activa === "picos" && rr.length > 0 && picos.length > 1 ? (
              <span
                className="pointer-events-none absolute top-[6px] z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-neutral-200/80 bg-white px-2 py-0.5 text-[9.5px] font-semibold text-neutral-600 shadow-sm"
                style={{
                  left: `${Math.min(85, Math.max(10, (picos[1] / Math.max(1, n - 1)) * 100))}%`,
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full bg-sem-senal"
                  aria-hidden="true"
                />
                RR {fmt(rr[0], 0)} ms
              </span>
            ) : null
          }
        />
      </div>

      {/* detalle de la etapa activa */}
      <div
        className="grid items-start gap-2.5 rounded-lg border border-neutral-200/70 bg-white p-2.5 sm:grid-cols-[minmax(0,1fr)_132px]"
        aria-label={`Detalle de la etapa ${meta.completa}`}
      >
        <div className="min-w-0">
          <p className="text-[11px] font-semibold text-neutral-800">
            {meta.completa}
          </p>
          <p className="mt-0.5 text-[10.5px] leading-snug text-neutral-500">
            {meta.queHace}
          </p>
          <p className="mt-1.5 text-[10px] leading-snug text-neutral-400">
            <span className="font-semibold text-neutral-500">
              Parámetros:{" "}
            </span>
            {meta.parametros}
          </p>
          <dl className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-2">
            {efectos.map((ef) => (
              <div
                key={ef.etiqueta}
                className="flex items-baseline justify-between gap-2 border-b border-neutral-50 py-0.5"
              >
                <dt className="text-[10px] text-neutral-400">{ef.etiqueta}</dt>
                <dd className="text-[10.5px] font-semibold tabular-nums text-neutral-700">
                  {ef.valor}
                </dd>
              </div>
            ))}
          </dl>
          {!inspector ? (
            <p className="mt-1 text-[9.5px] leading-snug text-neutral-400">
              Etapas no disponibles: este análisis se reabrió del historial y
              conserva solo la señal ya filtrada. Vuelva a cargar el registro
              para inspeccionar la cadena completa.
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-start gap-1">
          <EspectroMini espectro={espectro} marcas={marcasEspectro} />
          <p
            style={{ maxWidth: 120 }}
            className="text-[9px] leading-snug text-neutral-400"
          >
            Espectro 0–130 Hz · marca roja: 50 Hz
            {activa === "pasoBajo" || activa === "picos"
              ? " · gris: 40 Hz"
              : ""}
          </p>
        </div>
      </div>
    </div>
  );
}
