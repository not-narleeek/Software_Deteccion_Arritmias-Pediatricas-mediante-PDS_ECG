"use client";

import { useEffect, useRef, useState } from "react";
import { fmt } from "@/lib/ecg/signal";

/* ============================================================
   Visor de señal ECG en canvas con la visual de la app del
   proyecto: fondo de puntos, líneas de referencia punteadas,
   trazo azul de la marca con relleno degradado y marcadores
   de picos R como círculos blancos. Port de dibujarSenal() de
   web/js/app.js con soporte DPR y redibujado responsivo.
   ============================================================ */

interface Props {
  senal: ArrayLike<number>;
  fs: number;
  picos: number[];
  altura?: number;
}

/** Lee --brand del tema; usa un azul equivalente como reserva. */
function colorBrand(): string {
  if (typeof window === "undefined") return "#3b54e0";
  const v = getComputedStyle(document.documentElement)
    .getPropertyValue("--brand")
    .trim();
  return v || "#3b54e0";
}

export function EcgCanvas({ senal, fs, picos, altura = 250 }: Props) {
  const contenedorRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const geoRef = useRef<{ lo: number; hi: number; n: number; w: number; h: number } | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const contenedor = contenedorRef.current;
    if (!canvas || !contenedor) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dibujar = () => {
      const w = contenedor.clientWidth || 640;
      const h = altura;
      /* bajo CSS zoom el contenedor se dibuja en px de layout y se
         escala visualmente: multiplicar el DPR por el zoom activo
         para que el trazo salga nítido. */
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

      /* transparente: deja ver la cuadrícula de puntos del contenedor */
      ctx.clearRect(0, 0, w, h);

      /* líneas de referencia punteadas, como en la app */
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

      /* escala vertical (percentiles 1–99) */
      const orden = Array.from(senal).sort((a, b) => a - b);
      const lo = orden[Math.floor(orden.length * 0.01)];
      const hi = orden[Math.floor(orden.length * 0.99)];
      const y = (v: number) =>
        h / 2 - (v - (lo + hi) / 2) * ((h * 0.72) / Math.max(0.2, hi - lo));

      const n = senal.length;
      const brand = colorBrand();

      /* trazado de la señal */
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = (i / Math.max(1, n - 1)) * w;
        if (i === 0) ctx.moveTo(x, y(senal[i]));
        else ctx.lineTo(x, y(senal[i]));
      }

      /* relleno degradado bajo el trazo */
      const trazo = new Path2D();
      for (let i = 0; i < n; i++) {
        const x = (i / Math.max(1, n - 1)) * w;
        if (i === 0) trazo.moveTo(x, y(senal[i]));
        else trazo.lineTo(x, y(senal[i]));
      }
      const relleno = new Path2D(trazo);
      relleno.lineTo(w, h);
      relleno.lineTo(0, h);
      relleno.closePath();
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, "rgba(59,84,224,0.10)");
      grad.addColorStop(1, "rgba(59,84,224,0)");
      ctx.fillStyle = grad;
      ctx.fill(relleno);

      /* trazo azul de la marca */
      ctx.strokeStyle = brand;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.stroke(trazo);

      /* marcadores de picos R: círculos blancos con borde azul */
      for (const p of picos) {
        if (p < 0 || p >= n) continue;
        const x = (p / Math.max(1, n - 1)) * w;
        ctx.beginPath();
        ctx.arc(x, y(senal[p]), 4, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = brand;
        ctx.stroke();
      }

      /* guardar geometría para el hover (posición y escala) */
      geoRef.current = { lo, hi, n, w, h };

      /* capa de hover: guía vertical + punto resaltado + pico R cercano */
      if (hoverIdx != null && hoverIdx >= 0 && hoverIdx < n) {
        const xh = (hoverIdx / Math.max(1, n - 1)) * w;
        const yh = y(senal[hoverIdx]);
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(18,22,38,0.35)";
        ctx.beginPath();
        ctx.moveTo(xh + 0.5, 0);
        ctx.lineTo(xh + 0.5, h);
        ctx.stroke();
        ctx.restore();
        ctx.beginPath();
        ctx.arc(xh, yh, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = brand;
        ctx.fill();
        /* si hay un pico R cerca del hover (≤14 px), resaltarlo con anillo */
        const pxPorMuestra = w / Math.max(1, n - 1);
        const cerca = picos.length
          ? picos.reduce((mejor, p) =>
              Math.abs(p - hoverIdx) < Math.abs(mejor - hoverIdx) ? p : mejor,
            picos[0])
          : null;
        if (cerca != null && Math.abs(cerca - hoverIdx) * pxPorMuestra <= 14) {
          const xp = (cerca / Math.max(1, n - 1)) * w;
          ctx.beginPath();
          ctx.arc(xp, y(senal[cerca]), 7, 0, Math.PI * 2);
          ctx.lineWidth = 2;
          ctx.strokeStyle = brand;
          ctx.stroke();
        }
      }
    };

    dibujar();

    const observer = new ResizeObserver(() => dibujar());
    observer.observe(contenedor);
    return () => observer.disconnect();
  }, [senal, fs, picos, altura, hoverIdx]);

  /* ---------- interacción hover + teclado ---------- */
  const moverHover = (clientX: number, el: HTMLCanvasElement) => {
    const geo = geoRef.current;
    if (!geo) return;
    const rect = el.getBoundingClientRect();
    const relX = (clientX - rect.left) / Math.max(1, rect.width);
    setHoverIdx(
      Math.min(geo.n - 1, Math.max(0, Math.round(relX * (geo.n - 1)))),
    );
  };

  const onTecla = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const geo = geoRef.current;
    if (!geo) return;
    const paso = Math.max(1, Math.round(geo.n / 200));
    if (e.key === "ArrowRight") {
      e.preventDefault();
      setHoverIdx((h) => Math.min(geo.n - 1, (h ?? 0) + paso));
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      setHoverIdx((h) => Math.max(0, (h ?? 0) - paso));
    } else if (e.key === "Home") {
      e.preventDefault();
      setHoverIdx(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setHoverIdx(geo.n - 1);
    } else if (e.key === "Escape") {
      setHoverIdx(null);
    }
  };

  /* etiqueta del hover: tiempo y RR del pico R más cercano alcanzable */
  const etiquetaHover = (() => {
    if (hoverIdx == null) return null;
    const picosCercanos = picos
      .map((p) => ({ p, d: Math.abs(p - hoverIdx) }))
      .sort((a, b) => a.d - b.d);
    const pico = picosCercanos[0];
    const rr =
      pico && pico.d * (1000 / fs) < 200
        ? (() => {
            const i = picos.indexOf(pico.p);
            return i > 0
              ? fmt((pico.p - picos[i - 1]) * (1000 / fs), 0)
              : null;
          })()
        : null;
    return { t: `t = ${fmt(hoverIdx / fs, 2)} s`, rr };
  })();

  return (
    <div ref={contenedorRef} className="relative w-full">
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="Gráfico de la señal ECG cargada con los picos R detectados. Use las flechas del teclado para explorar la señal."
        style={{ height: altura }}
        className="w-full cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sem-senal)]"
        tabIndex={0}
        onMouseMove={(e) => moverHover(e.clientX, e.currentTarget)}
        onMouseLeave={() => setHoverIdx(null)}
        onFocus={() => setHoverIdx((h) => h ?? Math.round((senal.length - 1) / 2))}
        onBlur={() => setHoverIdx(null)}
        onKeyDown={onTecla}
      />
      {etiquetaHover ? (
        <div
          className="pointer-events-none absolute top-1 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-md border border-neutral-200/80 bg-white px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-neutral-600 shadow-sm"
          style={{
            left: `${(hoverIdx! / Math.max(1, senal.length - 1)) * 100}%`,
          }}
        >
          {etiquetaHover.t}
          {etiquetaHover.rr ? (
            <span className="font-semibold text-sem-senal">
              RR {etiquetaHover.rr} ms
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
