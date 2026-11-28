/* ============================================================
   Tira de ritmo en miniatura para los casos de demostración.
   Genera la señal real del caso — la misma función que produce
   el registro WFDB que se cargará al hacer clic — y la dibuja
   como SVG: la tira que se ve ES la señal que se va a analizar,
   no una ilustración. Ventana de 3 s @ 500 Hz con reducción
   mín/máx por columna para conservar espículas de marcapasos
   y anchos de QRS. Determinística (mismo resultado en servidor
   y navegador).
   ============================================================ */

import { generarDemoWfdb, type TipoDemo } from "@/lib/ecg/demos";
import { elegirLead, leerRegistro } from "@/lib/ecg/wfdb";

const ANCHO = 150; // columnas del lienzo (10 ms por columna)
const ALTO = 36;
const PAD = 4; // margen vertical en px del lienzo
const SEGUNDOS = 3; // ventana dibujada

/* rutas precalculadas: 4 casos, cálculo trivial una sola vez */
const cache = new Map<TipoDemo, string>();

function rutaTira(tipo: TipoDemo): string {
  const guardada = cache.get(tipo);
  if (guardada) return guardada;

  const { hea, dat } = generarDemoWfdb(tipo);
  const registro = leerRegistro(hea, () => dat);
  const senal = elegirLead(registro.leads).senal;
  const n = Math.min(senal.length, Math.round(SEGUNDOS * registro.fs));

  /* mín/máx por columna: conserva picos angostos (osciloscopio) */
  const minimos = new Float64Array(ANCHO);
  const maximos = new Float64Array(ANCHO);
  let gMin = Infinity;
  let gMax = -Infinity;
  for (let i = 0; i < ANCHO; i++) {
    const a = Math.floor((i * n) / ANCHO);
    const b = Math.min(n, Math.max(a + 1, Math.floor(((i + 1) * n) / ANCHO)));
    let mn = Infinity;
    let mx = -Infinity;
    for (let j = a; j < b; j++) {
      const v = senal[j];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    minimos[i] = mn;
    maximos[i] = mx;
    if (mn < gMin) gMin = mn;
    if (mx > gMax) gMax = mx;
  }

  const escala = (ALTO - 2 * PAD) / (gMax - gMin || 1);
  const y = (v: number) => (ALTO - PAD - (v - gMin) * escala).toFixed(1);

  let d = `M 0 ${y(maximos[0])}`;
  for (let i = 0; i < ANCHO; i++) {
    d += ` L ${i} ${y(minimos[i])} L ${i} ${y(maximos[i])}`;
  }
  d += ` L ${ANCHO} ${y(minimos[ANCHO - 1])}`;

  cache.set(tipo, d);
  return d;
}

export function TiraRitmo({
  tipo,
  className,
}: {
  tipo: TipoDemo;
  className?: string;
}) {
  return (
    <svg
      viewBox={`0 0 ${ANCHO} ${ALTO}`}
      preserveAspectRatio="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d={rutaTira(tipo)}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.25}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
