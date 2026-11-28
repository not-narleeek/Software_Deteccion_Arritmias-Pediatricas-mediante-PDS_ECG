"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Crosshair,
  Maximize,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { fmt } from "@/lib/ecg/signal";

/* ============================================================
   Tira de ECG interactiva para la vista «Reporte»: señal
   navegable (arrastre y rueda) con marcas de los picos R
   detectados y caliper de intervalo RR por clic. Es la misma
   señal analizada del tramo de 10 s; todo se dibuja en el
   navegador con canvas (sin dependencias externas).
   ============================================================ */

interface Props {
  senal: ArrayLike<number>;
  fs: number;
  picos: number[];
  altura?: number;
}

const ZOOM_FACTOR = 1.25;
const MIN_VISTA_S = 0.5; // mínimo de ventana visible en segundos

/** Lee --brand del tema; usa un azul equivalente como reserva. */
function colorBrand(): string {
  if (typeof window === "undefined") return "#3b54e0";
  const v = getComputedStyle(document.documentElement)
    .getPropertyValue("--brand")
    .trim();
  return v || "#3b54e0";
}

export function TiraInteractiva({ senal, fs, picos, altura = 230 }: Props) {
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [vista, setVista] = useState<[number, number] | null>(null);
  const [calA, setCalA] = useState<number | null>(null);
  const [calB, setCalB] = useState<number | null>(null);

  const n = senal.length;

  /* ---------- geometría de la vista (en muestras) ---------- */
  const vistaActual: [number, number] = vista ?? [0, Math.max(1, n)];
  const [ini, fin] = vistaActual;
  const anchoMuestras = Math.max(2, fin - ini);

  const fijarVista = useCallback(
    (i: number, f: number) => {
      const minW = Math.round(MIN_VISTA_S * fs);
      const w = Math.min(Math.max(f - i, minW), Math.max(1, n));
      const inicio = Math.min(Math.max(0, i), Math.max(0, n - w));
      setVista([inicio, inicio + w]);
    },
    [fs, n],
  );

  /* ---------- interacción: arrastre, rueda, clic (caliper) ---------- */
  const arrastre = useRef({ activo: false, x: 0, movio: false });

  const xAMuestra = (xPx: number, wCss: number) =>
    ini + (xPx / Math.max(1, wCss)) * anchoMuestras;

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

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!arrastre.current.activo) return;
    arrastre.current.activo = false;
    if (arrastre.current.movio) return;
    /* clic sin arrastre → caliper de intervalo */
    const rect = e.currentTarget.getBoundingClientRect();
    const muestra = Math.round(xAMuestra(e.clientX - rect.left, rect.width));
    if (calA === null || calB !== null) {
      setCalA(muestra);
      setCalB(null);
    } else {
      setCalB(muestra);
    }
  };

  /* rueda: acercar/alejar centrado en el cursor (listener no pasivo) */
  useEffect(() => {
    const c = contenedorRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      const centroFrac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const centro = ini + centroFrac * anchoMuestras;
      const f = e.deltaY > 0 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR;
      fijarVista(centro - (centro - ini) * f, centro + (fin - centro) * f);
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [ini, fin, anchoMuestras, fijarVista]);

  /* teclado: flechas desplazan, +/− acerca (accesibilidad) */
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const paso = anchoMuestras * 0.1;
    if (e.key === "ArrowLeft") {
      fijarVista(ini - paso, fin - paso);
    } else if (e.key === "ArrowRight") {
      fijarVista(ini + paso, fin + paso);
    } else if (e.key === "+" || e.key === "=") {
      fijarVista(ini + anchoMuestras * 0.125, fin - anchoMuestras * 0.125);
    } else if (e.key === "-") {
      fijarVista(ini - anchoMuestras * 0.125, fin + anchoMuestras * 0.125);
    } else {
      return;
    }
    e.preventDefault();
  };

  /* ---------- dibujo ---------- */
  useEffect(() => {
    const canvas = canvasRef.current;
    const contenedor = contenedorRef.current;
    if (!canvas || !contenedor || n < 2) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dibujar = () => {
      const w = contenedor.clientWidth || 640;
      const h = altura;
      const zoomActivo =
        parseFloat(getComputedStyle(contenedor).zoom || "1") || 1;
      const dpr = (window.devicePixelRatio || 1) * zoomActivo;
      const tw = Math.round(w * dpr);
      const th = Math.round(h * dpr);
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      /* rejilla: 0,2 s por cuadrado menor, 1 s por cuadrado mayor */
      const pxPorS = w / (anchoMuestras / fs);
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(18,22,38,0.06)";
      const pasoMenor = pxPorS * 0.2;
      if (pasoMenor > 6) {
        ctx.beginPath();
        for (let x = (w % pasoMenor); x < w; x += pasoMenor) {
          ctx.moveTo(Math.round(x) + 0.5, 0);
          ctx.lineTo(Math.round(x) + 0.5, h);
        }
        for (let y = h * 0.5; y > 0; y -= pasoMenor) {
          ctx.moveTo(0, Math.round(y) + 0.5);
          ctx.lineTo(w, Math.round(y) + 0.5);
        }
        for (let y = h * 0.5 + pasoMenor; y < h; y += pasoMenor) {
          ctx.moveTo(0, Math.round(y) + 0.5);
          ctx.lineTo(w, Math.round(y) + 0.5);
        }
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(18,22,38,0.12)";
      ctx.beginPath();
      for (let s = 0; s <= (anchoMuestras / fs); s += 1) {
        const x = Math.round(s * pxPorS) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      ctx.stroke();

      /* escala vertical robusta (percentiles 1–99 de la ventana visible) */
      const i0 = Math.max(0, Math.floor(ini));
      const i1 = Math.min(n, Math.ceil(fin));
      const vis = Array.from(senal).slice(i0, i1).sort((a, b) => a - b);
      const lo = vis[Math.floor(vis.length * 0.01)] ?? 0;
      const hi = vis[Math.floor(vis.length * 0.99)] ?? 1;
      const centro = (lo + hi) / 2;
      const escala = (h * 0.36) / Math.max(0.2, hi - lo);
      const X = (m: number) => ((m - ini) / anchoMuestras) * w;
      const Y = (v: number) => h / 2 - (v - centro) * escala;

      /* etiquetas de tiempo (s desde el inicio del tramo) */
      ctx.fillStyle = "rgba(82,90,110,0.65)";
      ctx.font = "10px system-ui, sans-serif";
      const sIni = ini / fs;
      for (let s = Math.ceil(sIni); s < sIni + anchoMuestras / fs; s++) {
        const x = X(s * fs);
        if (x < 18 || x > w - 18) continue;
        ctx.fillText(`${s}s`, x - 6, h - 5);
        ctx.strokeStyle = "rgba(18,22,38,0.25)";
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, h - 14);
        ctx.lineTo(Math.round(x) + 0.5, h);
        ctx.stroke();
      }

      /* trazo */
      const brand = colorBrand();
      ctx.strokeStyle = brand;
      ctx.lineWidth = 1.6;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      const paso = Math.max(1, Math.floor((i1 - i0) / (w * 2)));
      let primero = true;
      for (let i = i0; i < i1; i += paso) {
        const x = X(i);
        const y = Y(senal[i]);
        if (primero) {
          ctx.moveTo(x, y);
          primero = false;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      /* marcas de picos R detectados */
      ctx.lineWidth = 1.4;
      for (const p of picos) {
        if (p < i0 || p >= i1) continue;
        const x = X(p);
        ctx.beginPath();
        ctx.arc(x, Y(senal[p]), 4, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.strokeStyle = brand;
        ctx.stroke();
      }

      /* caliper A/B y medida */
      const dibujarMarca = (m: number, letra: string) => {
        const x = X(m);
        ctx.strokeStyle = "#dc2626";
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, h);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#dc2626";
        ctx.beginPath();
        ctx.arc(x, 12, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 10px system-ui, sans-serif";
        ctx.fillText(letra, x - 3, 15.5);
      };
      if (calA !== null) dibujarMarca(calA, "A");
      if (calB !== null) dibujarMarca(calB, "B");
      if (calA !== null && calB !== null) {
        const dtMs = (Math.abs(calB - calA) * 1000) / fs;
        const cercaR = (m: number) =>
          picos.some((p) => Math.abs(p - m) <= 0.08 * fs);
        const esRR = cercaR(calA) && cercaR(calB);
        const etiqueta = esRR
          ? `RR ≈ ${fmt(dtMs, 0)} ms (${fmt(60000 / Math.max(1, dtMs), 0)} lpm)`
          : `Δt = ${fmt(dtMs, 0)} ms`;
        const xA = X(Math.min(calA, calB));
        const xB = X(Math.max(calA, calB));
        const xc = (xA + xB) / 2;
        ctx.fillStyle = "#dc2626";
        const twLabel = ctx.measureText(etiqueta).width + 12;
        ctx.beginPath();
        ctx.roundRect(xc - twLabel / 2, 24, twLabel, 17, 8);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 10.5px system-ui, sans-serif";
        ctx.fillText(etiqueta, xc - twLabel / 2 + 6, 36);
      }

      /* barra inferior: ventana visible respecto del tramo */
      ctx.fillStyle = "rgba(18,22,38,0.08)";
      ctx.fillRect(0, h - 3, w, 3);
      ctx.fillStyle = colorBrand();
      ctx.fillRect(X(ini) , h - 3, Math.max(4, X(fin) - X(ini)), 3);
    };

    dibujar();
    const observer = new ResizeObserver(() => dibujar());
    observer.observe(contenedor);
    return () => observer.disconnect();
  }, [senal, fs, picos, altura, ini, fin, anchoMuestras, calA, calB, n]);

  const reiniciar = () => {
    fijarVista(0, n);
    setCalA(null);
    setCalB(null);
  };

  const deltaCal =
    calA !== null && calB !== null
      ? (Math.abs(calB - calA) * 1000) / fs
      : null;

  return (
    <div className="flex flex-col gap-2" aria-label="Tira de ECG interactiva del reporte">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
          <Crosshair className="h-3 w-3" aria-hidden="true" />
          Tira interactiva
        </span>
        <button
          type="button"
          onClick={() => fijarVista(ini - anchoMuestras * 0.125, fin + anchoMuestras * 0.125)}
          aria-label="Alejar la vista"
          className="flex h-6 items-center gap-1 rounded border border-neutral-200 bg-white px-1.5 text-[10.5px] font-medium text-neutral-600 hover:bg-neutral-50"
        >
          <ZoomOut className="h-3 w-3" aria-hidden="true" />
          −
        </button>
        <button
          type="button"
          onClick={() => fijarVista(ini + anchoMuestras * 0.125, fin - anchoMuestras * 0.125)}
          aria-label="Acercar la vista"
          className="flex h-6 items-center gap-1 rounded border border-neutral-200 bg-white px-1.5 text-[10.5px] font-medium text-neutral-600 hover:bg-neutral-50"
        >
          <ZoomIn className="h-3 w-3" aria-hidden="true" />
          +
        </button>
        <button
          type="button"
          onClick={() => {
            fijarVista(0, n);
            setCalA(null);
            setCalB(null);
          }}
          className="flex h-6 items-center gap-1 rounded border border-neutral-200 bg-white px-1.5 text-[10.5px] font-medium text-neutral-600 hover:bg-neutral-50"
        >
          <Maximize className="h-3 w-3" aria-hidden="true" />
          Tramo completo
        </button>
        {calA !== null || calB !== null ? (
          <button
            type="button"
            onClick={() => {
              setCalA(null);
              setCalB(null);
            }}
            className="flex h-6 items-center gap-1 rounded border border-red-200 bg-red-50 px-1.5 text-[10.5px] font-medium text-red-600 hover:bg-red-100"
          >
            Borrar caliper
          </button>
        ) : null}
        <span className="ml-auto flex items-center gap-2 text-[9.5px] text-neutral-400">
          {deltaCal !== null ? (
            <span className="font-semibold text-red-600">
              Δt = {fmt(deltaCal, 0)} ms
            </span>
          ) : null}
          Arrastre para desplazar · rueda para acercar · clic para calibrar
        </span>
      </div>
      <div
        ref={contenedorRef}
        tabIndex={0}
        role="application"
        aria-label="Tira de señal ECG navegable con picos R marcados; use las flechas para desplazar y los botones para acercar"
        onKeyDown={onKeyDown}
        className="overflow-hidden rounded-lg border border-neutral-200/80 bg-white shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Señal ECG del tramo analizado con caliper de intervalo"
          style={{ height: altura, cursor: "grab", touchAction: "none" }}
          className="w-full select-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        />
      </div>
      <p className="px-1 text-[9.5px] leading-snug text-neutral-400">
        Clic en dos puntos para medir un intervalo (si ambos caen sobre picos R
        se muestra el RR y su FC equivalente). Los círculos marcan los picos R
        detectados por el pipeline.
      </p>
    </div>
  );
}
