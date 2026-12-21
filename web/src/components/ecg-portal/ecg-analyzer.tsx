"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronLeft,
  CircleAlert,
  ClipboardCopy,
  FileJson,
  FileText,
  History,
  House,
  Info,
  Plus,
  Search,
  Trash2,
  UploadCloud,
  Waves,
  X,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { leerRegistro, elegirLead, type RegistroWfdb } from "@/lib/ecg/wfdb";
import {
  preprocesarParaModelo,
  FS_MODELO,
  MAX_SEG,
  type EtapaSenal,
} from "@/lib/ecg/dsp";
import {
  analizarEtapas,
  filasCadenaDsp,
  type InspectorDerivacion,
  type MetricasPorEtapa,
  type EspectrosPorEtapa,
} from "@/lib/ecg/inspector-core";
import { obtenerLectorWfdb, type ResultadoLectura } from "@/lib/ecg/lectura-worker";
import {
  detectarPicos,
  rrDesdePicos,
  anchoQRSmedio,
  hayEspiculas,
  metricas,
  clasificar,
  calidadSenal,
  COLOR_CLASE,
  CLASES_BARRA,
  RANGO_EDAD,
  fmt,
  type Clase,
  type ClaveEdad,
  type ContextoClasificacion,
  type ResultadoClasificacion,
} from "@/lib/ecg/signal";
import {
  BRIER_TEST_F24,
  TEMPERATURA_F22,
  VERSION_F22,
  cargarF22,
  predecirF22,
  type PrediccionF22,
} from "@/lib/ecg/f22";
import {
  hashTramo as calcularHashTramo,
  construirReporteJson,
  descargarReporteJson,
  resumenPlano,
  copiarTexto,
} from "@/lib/ecg/reporte-datos";
import {
  guardarAnalisis,
  listarAnalisis,
  borrarAnalisis,
  limpiarAnalisis,
  type AnalisisGuardado,
} from "@/lib/ecg/persistencia";
import {
  generarReportePdf,
  type MetadatosRegistro,
} from "@/lib/ecg/reporte-pdf";
import { DEMOS, generarDemoWfdb, type TipoDemo } from "@/lib/ecg/demos";
import { InspectorCadena } from "./inspector-cadena";
import { ResultadoPanel } from "./resultado-panel";
import { PreviaReportePdf } from "./previa-reporte";
import { TiraRitmo } from "./tira-demo";

/* ============================================================
   Analizador de ECG con la visual de la aplicación del
   proyecto: barra superior (logo, búsqueda, ruta, formato
   WFDB), barra lateral «Estudio», lienzo de la señal con
   picos R marcados y tarjeta de clasificación con certeza.
   Carga de registros WFDB (.hea + .dat) o casos demo: cualquier
   frecuencia de muestreo se remuestrea a 500 Hz y pasa por la cadena
   DSP del proyecto (HP 0,5 Hz · notch 50 Hz · LP 40 Hz, fase cero)
   antes de la detección de picos R, las métricas RR y la
   clasificación heurística. Todo en el navegador: ningún dato del
   paciente sale del equipo.
   ============================================================ */

/** Tira de una derivación: señal recortada a la ventana analizada. */
interface TiraLead {
  nombre: string;
  senal: Float32Array;
  picos: number[];
}

/** Tira con la cadena DSP conservada (Inspector): señales intermedias
    por etapa, métricas y espectros, y notas del DSP aplicado. Las
    señales intermedias NO se descartan tras filtrar: quedan en la
    caché por derivación mientras el registro siga cargado. */
interface TiraCache extends TiraLead {
  etapas?: EtapaSenal[];
  metricas?: MetricasPorEtapa;
  espectros?: EspectrosPorEtapa;
  pasos?: string[];
}

/** Resultado ya preprocesado por el worker: el hilo principal solo
    ensambla el estado, sin tocar DSP. */
interface PrevioCarga {
  tiras: ResultadoLectura["tiras"];
  crudas: Float32Array[];
  pasos: string[];
}

interface EstadoSenal {
  /** Señal preprocesada (remuestreada + cadena DSP) a 500 Hz. */
  senal: Float32Array;
  /** Señal remuestreada pero sin filtrar: base para espículas de marcapasos. */
  senalCruda: Float32Array;
  fs: number;
  picos: number[];
  rr: number[];
  fuente: string;
  registroNombre: string;
  derivacion: string;
  aviso: string;
  /** Todas las derivaciones del registro. */
  leads: TiraLead[];
  /** Notas de validación WFDB (longitudes declaradas, nº derivaciones). */
  validacion: string[];
  /** Inspector de cadena DSP de la derivación analizada (null al
      reabrir un análisis del historial: no hay registro original). */
  inspector: InspectorDerivacion | null;
  /** Ventanas de 10 s que genera el registro decodificado (≥ 1). */
  nVentanas: number;
}

/** Estados de error dedicados, con causa explícita para el usuario. */
interface ErrorCarga {
  tipo: "formato" | "inconsistencia" | "sin-picos" | "aviso";
  titulo: string;
  detalle: string;
}

type Paso = "cargar" | "analizar" | "reporte";

const ORDEN_PASO: Record<Paso, number> = { cargar: 0, analizar: 1, reporte: 2 };

const ETIQUETA_PASO: Record<Paso, string> = {
  cargar: "Cargar",
  analizar: "Analizar",
  reporte: "Reporte",
};

/** Sesión previa (sessionStorage): edad, caso demo y paso alcanzado. */
function leerSesion(): {
  edad?: ClaveEdad;
  demo?: TipoDemo | null;
  pasoMaximo?: Paso;
} | null {
  try {
    const crudo = sessionStorage.getItem("flujo-analizador");
    return crudo ? JSON.parse(crudo) : null;
  } catch {
    return null;
  }
}

const OPCIONES_EDAD: ClaveEdad[] = [
  "desconocida",
  "lactante",
  "preescolar",
  "escolarMenor",
  "escolarMayor",
  "adolescente",
];

/** Etiquetas compactas para la fila de selección rápida de edad
    (las completas viven en RANGO_EDAD). */
const ETIQUETA_EDAD_CORTA: Record<ClaveEdad, string> = {
  desconocida: "No indicada",
  lactante: "Lactante (<1 año)",
  preescolar: "1 a 3 años",
  escolarMenor: "4 a 8 años",
  escolarMayor: "9 a 12 años",
  adolescente: "Más de 12 años",
};

/* colores del sello por clase (tokens semánticos: verde/ámbar/rojo/violeta) */
const SELLO: Record<string, string> = {
  Sinusal: "text-sem-normal",
  SVT: "text-sem-atencion",
  VT: "text-sem-critico",
  Paced: "text-sem-marcapasos",
  Otro: "text-slate-600",
};

const SELLO_CAB: Record<string, string> = {
  Sinusal: "bg-sem-normal-suave text-sem-normal",
  SVT: "bg-sem-atencion-suave text-sem-atencion",
  VT: "bg-sem-critico-suave text-sem-critico",
  Paced: "bg-sem-marcapasos-suave text-sem-marcapasos",
  Otro: "bg-slate-100 text-slate-600",
};

/** Tira de intervalos RR por latido: una barra por latido, altura
    proporcional al RR (más alto = RR más largo). title por barra. */
function TiraRR({ rr }: { rr: number[] }) {
  if (!rr.length) return null;
  const max = Math.max(...rr);
  const min = Math.min(...rr);
  const altura = (v: number) =>
    max === min ? 100 : 18 + (82 * (v - min)) / (max - min);
  return (
    <section className="tarjeta-ecg p-3" aria-label="Intervalos RR por latido">
      <header className="flex items-baseline justify-between gap-2">
        <p className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
          Intervalos RR por latido
        </p>
        <p className="font-mono text-[9px] text-neutral-400">
          {rr.length} RR · {fmt(min, 0)}–{fmt(max, 0)} ms
        </p>
      </header>
      <div
        className="mt-2 flex h-14 items-end gap-[3px]"
        role="img"
        aria-label={`Intervalos RR de ${rr.length} latidos, entre ${fmt(min, 0)} y ${fmt(max, 0)} milisegundos`}
      >
        {rr.map((v, i) => (
          <div
            key={i}
            className="min-w-[5px] flex-1 rounded-t-sm bg-sem-senal/70 transition-colors hover:bg-sem-senal"
            style={{ height: `${altura(v)}%` }}
            title={`Latido ${i + 2}: RR ${fmt(v, 0)} ms`}
          />
        ))}
      </div>
      <p className="mt-1 text-[9px] leading-snug text-neutral-400">
        Cada barra es un latido: más alta = RR más largo (frecuencia más lenta
        en ese latido).
      </p>
    </section>
  );
}

/* ---------- stepper del flujo: única navegación de pasos ---------- */
/* Estados: hecho (check, clicable → revisión), activo (píldora, con
   porcentaje durante el análisis) y pendiente (bloqueado, con tooltip).
   Los conectores se rellenan al avanzar y con el progreso del análisis. */
function StepperFlujo({
  paso,
  pasoMaximo,
  pctAnalisis,
  onIr,
}: {
  paso: Paso;
  pasoMaximo: Paso;
  pctAnalisis: number | null;
  onIr: (p: Paso) => void;
}) {
  const pasos: { id: Paso; icon: typeof House }[] = [
    { id: "cargar", icon: UploadCloud },
    { id: "analizar", icon: Activity },
    { id: "reporte", icon: FileText },
  ];
  const idxActual = ORDEN_PASO[paso];
  const idxMaximo = ORDEN_PASO[pasoMaximo];
  return (
    <nav
      className="flex items-center"
      aria-label="Flujo de análisis: Cargar, Analizar, Reporte"
    >
      {pasos.map((p, i) => {
        const idx = ORDEN_PASO[p.id];
        const activo = idx === idxActual;
        const bloqueado = idx > idxMaximo;
        const hecho = !activo && idx <= idxMaximo;
        const tooltip = bloqueado
          ? p.id === "analizar"
            ? "Cargue y valide un registro para habilitar el análisis"
            : "Complete el análisis para habilitar el reporte"
          : undefined;
        /* conector hacia el paso siguiente: relleno según avance y,
           durante el análisis, según el porcentaje de etapas */
        const relleno =
          i < pasos.length - 1 && ORDEN_PASO[pasos[i + 1].id] === 2
            ? idxMaximo === 2
              ? 100
              : paso === "analizar" && pctAnalisis != null
                ? pctAnalisis
                : 0
            : idxMaximo > idx
              ? 100
              : 0;
        return (
          <span key={p.id} className="flex items-center">
            {i > 0 ? (
              <span
                className="relative mx-1.5 h-0.5 w-5 overflow-hidden rounded-full bg-neutral-200 sm:w-8"
                aria-hidden="true"
              >
                <span
                  className="absolute inset-y-0 left-0 bg-sem-normal transition-[width] duration-300"
                  style={{ width: `${relleno}%` }}
                />
              </span>
            ) : null}
            <button
              type="button"
              aria-current={activo ? "step" : undefined}
              aria-disabled={bloqueado || undefined}
              title={tooltip}
              onClick={() => {
                if (!bloqueado) onIr(p.id);
              }}
              className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-sem-senal ${
                activo
                  ? "bg-brand text-white"
                  : hecho
                    ? "text-sem-normal hover:bg-sem-normal-suave"
                    : "cursor-not-allowed text-neutral-400 opacity-40"
              }`}
            >
              {hecho ? (
                <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
              ) : (
                <p.icon className="h-3 w-3" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {ETIQUETA_PASO[p.id]}
                {activo && pctAnalisis != null ? ` · ${pctAnalisis} %` : ""}
              </span>
            </button>
          </span>
        );
      })}
    </nav>
  );
}

export function EcgAnalyzer() {
  const [estado, setEstado] = useState<EstadoSenal | null>(null);
  const [edad, setEdad] = useState<ClaveEdad>("desconocida");
  const [resultado, setResultado] = useState<{
    res: ResultadoClasificacion;
    ctx: ContextoClasificacion;
  } | null>(null);
  const [error, setError] = useState<ErrorCarga | null>(null);
  /* Motor F22 real (ADR 0005): carga perezosa del runtime ONNX al montar;
     si falla (p. ej. .onnx no generado), queda el heurístico con aviso. */
  const [motorF22, setMotorF22] = useState<"cargando" | "listo" | "fallo">(
    "cargando",
  );
  const [errorF22, setErrorF22] = useState<string | null>(null);
  /* resultados F22 por estado de señal (el modelo no depende de la edad) */
  const resultadosF22 = useRef(
    new WeakMap<EstadoSenal, ResultadoClasificacion>(),
  );
  const [hashEstado, setHashEstado] = useState<string | null>(null);
  const [guardados, setGuardados] = useState<AnalisisGuardado[]>([]);
  const [copiado, setCopiado] = useState(false);
  const [arrastrando, setArrastrando] = useState(false);
  /* flujo de un solo camino: Cargar → Analizar → Reporte. El stepper
     superior es la única navegación de pasos; el sidebar queda con la
     búsqueda, el historial y el contexto del paciente */
  const [paso, setPaso] = useState<Paso>("cargar");
  /* paso más avanzado alcanzado: define los pasos completados (revisables
     con un clic), los pendientes (bloqueados) y el modo revisión */
  const [pasoMaximo, setPasoMaximo] = useState<Paso>("cargar");
  const [historialAbierto, setHistorialAbierto] = useState(false);
  /* anuncios de transición del flujo para lectores de pantalla */
  const [anuncio, setAnuncio] = useState("");
  /* banner informativo tras restaurar la sesión (refresh) */
  const [avisoSesion, setAvisoSesion] = useState<string | null>(null);
  /* confirmación contextual de la acción global «Nuevo análisis» */
  const [confirmarNuevo, setConfirmarNuevo] = useState<
    null | "ejecucion" | "completado"
  >(null);
  const [consulta, setConsulta] = useState("");

  /* UX: avisos no bloqueantes (toast), progreso por etapas del análisis,
     demo cargada (checkmark en las tarjetas) y selector de derivación */
  const [toast, setToast] = useState<string | null>(null);
  const [progreso, setProgreso] = useState<string | null>(null);
  const [demoCargado, setDemoCargado] = useState<TipoDemo | null>(null);
  const [demosAbierto, setDemosAbierto] = useState(false);
  const [acercaAbierto, setAcercaAbierto] = useState(false);
  /* carga de un registro propio en curso (worker): bloquea re-entradas
     y avisa en la zona de arrastre */
  const [cargandoRegistro, setCargandoRegistro] = useState(false);
  const cargaEnCurso = useRef(false);

  /* carga del modelo F22 una sola vez al montar el analizador */
  useEffect(() => {
    let activo = true;
    void cargarF22().then((r) => {
      if (!activo) return;
      setMotorF22(r.ok ? "listo" : "fallo");
      if (!r.ok) setErrorF22(r.error);
    });
    return () => {
      activo = false;
    };
  }, []);
  const [idxLead, setIdxLead] = useState(0);
  /* registro cargado + caché de tiras DSP por derivación: cada lead se
     preprocesa una sola vez (recarga o cambio de derivación = instantáneo) */
  const registroRef = useRef<{
    registro: RegistroWfdb;
    fuente: string;
    tiras: Map<number, TiraCache>;
  } | null>(null);
  const toastTimer = useRef<number | null>(null);
  /* sesión previa leída una sola vez, antes de que el efecto de
     persistencia pueda sobrescribirla en el primer montaje */
  const sesionPrevia = useRef(leerSesion());
  /* el guardado se activa solo después de la restauración inicial */
  const restaurado = useRef(false);
  /* bandera del guard Cargar → Analizar: dispara el análisis en cuanto
     el registro validado aterriza en el estado */
  const autoAnalizar = useRef(false);

  const mostrarToast = (texto: string) => {
    setToast(texto);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  };

  /* exportación de los metadatos REALES parseados del .hea */
  const descargarMetadatos = () => {
    const r = registroRef.current;
    if (!r || !estado) return;
    const meta = {
      nombre: r.registro.nombre,
      frecuenciaHz: r.registro.fs,
      duracionAnalizadaS: Math.round(duracion * 100) / 100,
      nMuestrasDeclaradasEnHea: r.registro.nMuestras,
      nDerivaciones: r.registro.leads.length,
      derivacionAnalizada: estado.derivacion,
      hashTramoSha256: hashEstado,
      leads: r.registro.leads.map((l) => ({
        nombre: l.nombre,
        muestras: l.muestras,
        gananciaAdc: l.ganancia,
        unidadesOrigen: l.unidadesOrigen,
        frecuenciaHz: l.fs,
      })),
    };
    const blob = new Blob([JSON.stringify(meta, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${r.registro.nombre}-metadatos.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const inputArchivoRef = useRef<HTMLInputElement | null>(null);
  const busquedaRef = useRef<HTMLInputElement | null>(null);
  const ventanaRef = useRef<HTMLDivElement | null>(null);

  /* ---------- derivados del flujo ---------- */
  /* modo revisión: se mira un paso completado habiendo avanzado más lejos */
  const enRevision =
    paso !== pasoMaximo && ORDEN_PASO[pasoMaximo] > ORDEN_PASO[paso];
  /* sin picos R no hay análisis ni reporte: el paso Analizar muestra
     una tarjeta dedicada con «Reintentar» */
  const sinPicos = !!estado && estado.picos.length < 2;

  const duracion = estado ? estado.senal.length / estado.fs : 0;

  /* ---------- flujo interno ---------- */
  const mostrarRegistro = (
    registro: RegistroWfdb,
    fuente: string,
    idxSolicitado?: number,
    previo?: PrevioCarga,
  ) => {
    /* el corpus ZZU pECG y el modelo DL trabajan a 500 Hz: los registros
       a otra frecuencia NO se rechazan — se remuestrean y se les aplica
       la cadena DSP del proyecto antes de clasificar (preprocesarParaModelo) */
    /* derivación por defecto: II (o la primera disponible); el selector
       de la vista Señal permite cambiar entre las del registro */
    const idxDefecto = Math.max(
      0,
      registro.leads.findIndex((l) => l === elegirLead(registro.leads)),
    );
    const idx = Math.min(
      Math.max(0, idxSolicitado ?? idxDefecto),
      registro.leads.length - 1,
    );
    const lead = registro.leads[idx];
    const fsOriginal = registro.fs;
    const maxN = Math.round(MAX_SEG * fsOriginal);
    const recorte = (s: Float32Array) =>
      s.length > maxN ? s.subarray(0, maxN) : s;
    /* DSP del proyecto: remuestreo a 500 Hz (si hace falta) + cadena
       F6 (HP 0,5 / notch 50 / LP 40, fase cero) antes de clasificar,
       conservando las señales intermedias por derivación (Inspector).
       Con carga por worker ya viene preprocesado; sin previo se
       reutiliza la caché por derivación y solo la derivación activa
       se recalcula (el DSP no se repite). */
    const cache = registroRef.current?.registro === registro
      ? registroRef.current.tiras
      : new Map<number, TiraCache>();
    const enCache = cache.get(idx);
    const pre = previo
      ? {
          senal: previo.tiras[idx].senal,
          senalCruda: previo.crudas[idx],
          fs: FS_MODELO,
          pasos: previo.pasos,
          etapas: previo.tiras[idx].etapas,
        }
      : enCache?.etapas
        ? {
            senal: enCache.senal,
            senalCruda: enCache.etapas[0].senal,
            fs: FS_MODELO,
            pasos: enCache.pasos ?? [],
            etapas: enCache.etapas,
          }
        : preprocesarParaModelo(recorte(lead.senal), fsOriginal);
    const senal = pre.senal;
    const fs = pre.fs;
    const validacion: string[] = [];
    let aviso = "";
    if (lead.senal.length < maxN) {
      aviso = "Registro más corto que 10 s: revise el resultado con cautela.";
    }
    /* coherencia entre lo declarado en el .hea y las muestras del .dat */
    if (registro.nMuestras !== null && registro.nMuestras !== lead.muestras) {
      validacion.push(
        registro.nMuestras > lead.muestras
          ? `El .dat tiene menos muestras que las declaradas (${lead.muestras} de ${registro.nMuestras}): el registro puede estar truncado.`
          : `El .dat tiene más muestras que las declaradas (${lead.muestras} de ${registro.nMuestras}): se analizó lo declarado.`,
      );
    }
    validacion.push(...pre.pasos);
    if (registro.leads.length === 9) {
      validacion.push(
        "Registro con 9 derivaciones: formato típico de menores de 7 años según RF-05.",
      );
    } else if (registro.leads.length < 12) {
      validacion.push(
        `Registro con ${registro.leads.length} derivaciones: el corpus estándar tiene 12 (o 9 en menores de 7 años).`,
      );
    }
    const picos = detectarPicos(senal, fs);
    const rr = rrDesdePicos(picos, fs);
    /* tiras de todas las derivaciones para el Inspector: mismo remuestreo + cadena DSP que la derivación
       analizada; caché por derivación (con etapas incluidas) para no
       repetir el DSP en cambios de derivación */
    const leads: TiraLead[] = previo
      ? previo.tiras
      : registro.leads.map((l, i) => {
          const enCache = cache.get(i);
          if (enCache) return enCache;
          const p =
            i === idx
              ? pre
              : preprocesarParaModelo(recorte(l.senal), fsOriginal);
          const tira: TiraCache = {
            nombre: l.nombre || `Canal ${i + 1}`,
            senal: p.senal,
            picos: detectarPicos(p.senal, fs),
            etapas: p.etapas,
            pasos: pre.pasos,
          };
          cache.set(i, tira);
          return tira;
        });
    /* Inspector de cadena DSP de la derivación analizada: en el camino
       por worker las métricas/espectros ya vienen calculados (FFT en
       el worker); en la vía síncrona se calculan aquí una sola vez y
       quedan en la caché por derivación. */
    const tiraActiva = leads[idx] as TiraCache;
    let inspector: InspectorDerivacion | null = null;
    if (tiraActiva.etapas) {
      if (!tiraActiva.metricas || !tiraActiva.espectros) {
        const calculo = analizarEtapas(tiraActiva.etapas, fs);
        tiraActiva.metricas = calculo.metricas;
        tiraActiva.espectros = calculo.espectros;
      }
      inspector = {
        etapas: tiraActiva.etapas,
        metricas: tiraActiva.metricas,
        espectros: tiraActiva.espectros,
        fsOrigen: fsOriginal,
      };
    }
    setEstado({
      senal,
      senalCruda: pre.senalCruda,
      fs,
      picos,
      rr,
      fuente,
      registroNombre: registro.nombre,
      derivacion: lead.nombre,
      aviso,
      leads,
      validacion,
      inspector,
      /* ventanas de 10 s del registro decodificado: el lector recorta
         a la ventana + margen, hoy produce una sola (W1) */
      nVentanas: Math.max(
        1,
        Math.floor(
          lead.senal.length / Math.max(1, Math.round(MAX_SEG * fsOriginal)),
        ),
      ),
    });
    setIdxLead(idx);
    setResultado(null);
    setHashEstado(null);
    setError(null);
    /* guard Cargar → Analizar: el registro validado avanza solo al paso
       de análisis. Un flujo nuevo reinicia el avance (el reporte anterior
       ya no describe esta señal) */
    setPaso("analizar");
    setPasoMaximo("analizar");
    setHistorialAbierto(false);
    if (picos.length < 2) {
      setAnuncio(
        "Registro cargado sin picos R detectables: se requiere reintento",
      );
    } else {
      autoAnalizar.current = true;
      setAnuncio("Registro validado: análisis automático en curso");
    }
  };

  useEffect(() => {
    if (estado) {
      ventanaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [estado]);

  useEffect(() => {
    if (paso === "reporte") {
      ventanaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [paso]);

  /* atajo ⌘K / Ctrl+K para la búsqueda de la barra superior */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        busquedaRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- ruta (#paso) y sesión (sessionStorage) ---------- */
  /* el hash refleja el paso visible o el historial */
  useEffect(() => {
    const destino = historialAbierto ? "#historial" : `#${paso}`;
    if (window.location.hash !== destino) {
      window.history.replaceState(null, "", destino);
    }
  }, [paso, historialAbierto]);

  /* accesos directos por ruta: un paso no alcanzado redirige a Cargar */
  useEffect(() => {
    const aplicarHash = () => {
      const h = window.location.hash.replace(/^#/, "");
      if (h === "historial") {
        setHistorialAbierto(true);
        return;
      }
      if (h === "cargar" || h === "analizar" || h === "reporte") {
        const destino = h as Paso;
        if (ORDEN_PASO[destino] > ORDEN_PASO[pasoMaximo]) {
          window.history.replaceState(null, "", "#cargar");
          setPaso("cargar");
          setHistorialAbierto(false);
          setAnuncio("Acceso directo no disponible: se volvió al paso Cargar");
          return;
        }
        irAPaso(destino);
      }
    };
    aplicarHash();
    window.addEventListener("hashchange", aplicarHash);
    return () => window.removeEventListener("hashchange", aplicarHash);
  }, [pasoMaximo]);

  /* persistencia ligera del flujo: la señal vive solo en memoria; la
     edad, el paso alcanzado y el caso demo sí se restauran tras refresh */
  useEffect(() => {
    if (!restaurado.current) return;
    try {
      sessionStorage.setItem(
        "flujo-analizador",
        JSON.stringify({ edad, demo: demoCargado, pasoMaximo }),
      );
    } catch {
      /* almacenamiento lleno o bloqueado: el flujo continúa sin restore */
    }
  }, [edad, demoCargado, pasoMaximo]);

  /* restauración tras refresh, con banner informativo: un caso demo se
     regenera y reanaliza; un registro propio no puede recuperarse */
  useEffect(() => {
    const s = sesionPrevia.current;
    if (s) {
      if (s.edad && s.edad in RANGO_EDAD) setEdad(s.edad);
      if (s.demo) {
        setAvisoSesion(
          "Flujo restaurado tras recargar: se reabrió el caso demo y el análisis se repite automáticamente.",
        );
        cargarDemo(s.demo);
      } else if (s.pasoMaximo && s.pasoMaximo !== "cargar") {
        setAvisoSesion(
          `La sesión anterior quedó en «${ETIQUETA_PASO[s.pasoMaximo]}», pero la señal vive solo en memoria: vuelva a cargar el registro.`,
        );
      }
    }
    restaurado.current = true;
  }, []);

  const cargarDemo = (nombre: TipoDemo) => {
    try {
      const { hea, dat } = generarDemoWfdb(nombre);
      const registro = leerRegistro(hea, () => dat);
      const info = DEMOS.find((d) => d.id === nombre);
      const fuente = `Caso de demostración — ${info ? info.nombre : nombre}`;
      registroRef.current = { registro, fuente, tiras: new Map() };
      setDemoCargado(nombre);
      mostrarRegistro(registro, fuente);
    } catch (e) {
      setError({
        tipo: "formato",
        titulo: "No se pudo cargar el caso demo",
        detalle: e instanceof Error ? e.message : String(e),
      });
    }
  };

  /* ensambla un registro ya cargado (vía worker o síncrono) en el estado */
  const aplicarRegistroCargado = (
    registro: RegistroWfdb,
    fuente: string,
    previo?: PrevioCarga,
  ) => {
    const tiras = new Map<number, TiraCache>();
    if (previo)
      previo.tiras.forEach((t, i) =>
        tiras.set(i, { ...t, pasos: previo.pasos }),
      );
    registroRef.current = { registro, fuente, tiras };
    setDemoCargado(null);
    mostrarRegistro(registro, fuente, undefined, previo);
  };

  const leerArchivos = async (archivos: FileList | null) => {
    if (cargaEnCurso.current) return;
    const lista = Array.from(archivos ?? []);
    const hea = lista.find((f) => /\.hea$/i.test(f.name));
    if (!hea) {
      setError({
        tipo: "formato",
        titulo: "Falta el archivo .hea",
        detalle:
          "Seleccione el archivo .hea del registro WFDB junto con su .dat (formato del proyecto, como ZZU pECG).",
      });
      return;
    }
    const dats = lista.filter((f) => /\.dat$/i.test(f.name));
    if (!dats.length) {
      setError({
        tipo: "formato",
        titulo: `Falta el archivo .dat de «${hea.name}»`,
        detalle:
          "El .hea describe la señal pero sin el .dat no hay muestras que analizar. Seleccione ambos archivos del registro juntos.",
      });
      return;
    }
    cargaEnCurso.current = true;
    setCargandoRegistro(true);
    try {
      const textoHeader = await hea.text();
      const fuente = `Registro WFDB: ${hea.name.replace(/\.hea$/i, "")}`;
      const lector = obtenerLectorWfdb();
      if (lector) {
        /* lectura, decodificación y DSP fuera del hilo principal: la UI
           sigue respondiendo aunque el registro sea enorme */
        let registroNuevo: RegistroWfdb | null = null;
        const r = await lector.leer(
          {
            heaTexto: textoHeader,
            dats,
            ventanaSegundos: MAX_SEG,
            margenSegundos: 2,
          },
          (insp) => {
            /* inspectores de las derivaciones restantes, calculados en
               segundo plano por el worker: se fusionan en la caché del
               registro activo; si ya se cargó otro, se descartan */
            const actual = registroRef.current;
            if (actual && registroNuevo && actual.registro === registroNuevo) {
              const tira = actual.tiras.get(insp.idx);
              if (tira) {
                tira.metricas = insp.metricas;
                tira.espectros = insp.espectros;
              }
            }
          },
        );
        registroNuevo = r.registro;
        aplicarRegistroCargado(r.registro, fuente, {
          tiras: r.tiras,
          crudas: r.crudas,
          pasos: r.pasos,
        });
      } else {
        /* fallback síncrono: el entorno no soporta Workers */
        const entradas = await Promise.all(
          dats.map(
            async (f) =>
              [f.name.toLowerCase(), await f.arrayBuffer()] as const,
          ),
        );
        const buffers = new Map(entradas);
        /* solo se decodifica la ventana de análisis (10 s + margen) */
        const registro = leerRegistro(
          textoHeader,
          (nombre) => buffers.get(nombre.toLowerCase()),
          { maxSegundos: MAX_SEG + 2 },
        );
        aplicarRegistroCargado(registro, fuente);
      }
    } catch (e) {
      setError({
        tipo: "formato",
        titulo: "Archivo WFDB no legible",
        detalle: e instanceof Error ? e.message : String(e),
      });
    } finally {
      cargaEnCurso.current = false;
      setCargandoRegistro(false);
    }
  };

  const limpiar = () => {
    setEstado(null);
    setResultado(null);
    setError(null);
    setHashEstado(null);
    setCopiado(false);
    setProgreso(null);
    setDemoCargado(null);
    registroRef.current = null;
    autoAnalizar.current = false;
    setPaso("cargar");
    setPasoMaximo("cargar");
    setHistorialAbierto(false);
    setAnuncio("Flujo reiniciado: cargue un registro");
    if (inputArchivoRef.current) inputArchivoRef.current.value = "";
  };

  /* cambio de derivación desde la vista Señal: re-deriva la señal,
     los picos R y las métricas del mismo registro cargado */
  const cambiarLead = (idx: number) => {
    const r = registroRef.current;
    if (!r || idx === idxLead) return;
    mostrarRegistro(r.registro, r.fuente, idx);
  };

  /* ---------- clasificación, hash e historial ---------- */
  /* reusable: la vista «Registros» reabre análisis guardados con la
     misma función que el flujo normal */
  /* traduce la salida de la cascada F22 al contrato del portal */
  const resultadoDesdeF22 = (pred: PrediccionF22): ResultadoClasificacion => {
    const orden = (Object.keys(pred.probs) as Clase[]).sort(
      (a, b) => pred.probs[b] - pred.probs[a],
    );
    return {
      clase: pred.clase,
      probs: pred.probs,
      puntajes: pred.probs,
      margen:
        orden.length >= 2
          ? pred.probs[orden[0]] - pred.probs[orden[1]]
          : 0,
      motor: "f22",
      motorDetalle: `${VERSION_F22} · Brier ${BRIER_TEST_F24} (test F24) · T ${TEMPERATURA_F22.toFixed(3)}`,
      advertencias: [
        {
          id: "motor-f22",
          severidad: "info",
          texto: `Clasificación por la cascada real F22 (${VERSION_F22}) ejecutada 100 % local en el navegador.`,
          accion:
            "Uso académico de investigación; no es un dispositivo médico y no reemplaza el juicio profesional.",
        },
        {
          id: "calibracion-f22",
          severidad: "info",
          texto: `Certeza = probabilidad de la clase decidida por la cascada, calibrada con temperature scaling (T = ${TEMPERATURA_F22.toFixed(3)}); Brier multiclase 0,0893 en la evaluación única de test (F24, 5.571 ventanas).`,
          accion:
            "Interpretar la certeza en el marco de un soporte de screening retrospectivo.",
        },
        ...(pred.proteccionVt
          ? [
              {
                id: "proteccion-vt",
                severidad: "info" as const,
                texto:
                  "El gate Paced resultó positivo y fue bloqueado por la prioridad VT de la cascada.",
                accion: "La decisión final corresponde a la red morfológica.",
              },
            ]
          : []),
      ],
      pasos: [
        {
          criterio: "Motor",
          valor: `F22 (${VERSION_F22})`,
          regla:
            "Cascada real: ResNet-1D morfológica + gate Paced F20 con rama HF, ONNX vía onnxruntime-web (ADR 0005).",
          efecto: "Salida del modelo de entrega, no del heurístico.",
        },
        {
          criterio: "Entrada",
          valor: "10 s @ 500 Hz · 12 derivaciones",
          regla:
            "Crudo sin filtrar; z-score por derivación con estadísticos de train; derivaciones ausentes en cero (F13).",
          efecto: "Semántica idéntica al entrenamiento F15/F20/F22.",
        },
        {
          criterio: "Red morfológica",
          valor: `top ${pred.morfClase} (p = ${fmt(pred.morfProb[pred.morfClase], 3)})`,
          regla:
            "Softmax de la ResNet-1D; el gate Paced reemplaza la salida solo si predice Paced y la morfología no predice VT.",
          efecto: pred.gateAplicado
            ? "gate aplicado → Paced"
            : pred.proteccionVt
              ? "gate positivo bloqueado (prioridad VT)"
              : "gate no positivo → decisión morfológica",
        },
        {
          criterio: "Gate Paced (F20)",
          valor: `p(Paced) = ${fmt(pred.gateProb.Paced, 4)}`,
          regla:
            "Especialista HF (espículas, energía 80–237,5 Hz, sincronía) calculado desde el ECG crudo.",
          efecto: `probabilidad máx del gate = ${fmt(Math.max(...Object.values(pred.gateProb)), 3)}`,
        },
        {
          criterio: "Temperatura",
          valor: `T = ${TEMPERATURA_F22.toFixed(3)}`,
          regla:
            "Temperature scaling ajustado por NLL en validación y congelado antes de consultar test (protocolo D6/F24).",
          efecto: "calibra la certeza reportada",
        },
        {
          criterio: "Calibración de referencia",
          valor: `Brier ${BRIER_TEST_F24}`,
          regla:
            "Brier multiclase medido en la evaluación única de test (F24, 5.571 ventanas; umbral del acta < 0,2).",
          efecto: "KPI de calibración VERDE",
        },
      ],
    };
  };

  /* inferencia F22 sobre el estado (cruda 12×5000 desde las etapas del
     Inspector); null si el estado no trae señales crudas (historial) */
  const ejecutarF22Sobre = async (
    e: EstadoSenal,
  ): Promise<ResultadoClasificacion | null> => {
    const leads = e.leads as (TiraLead & { etapas?: EtapaSenal[] })[];
    if (leads.some((l) => !l.etapas?.length)) return null;
    const pred = await predecirF22({
      leads: leads.map((l) => ({
        nombre: l.nombre,
        senal: l.etapas![0].senal,
      })),
      fsOriginal: e.fs,
    });
    const res = resultadoDesdeF22(pred);
    resultadosF22.current.set(e, res);
    return res;
  };

  const computarSobre = (
    e: EstadoSenal,
    edadClave: ClaveEdad,
    resF22?: ResultadoClasificacion,
  ) => {
    const met = metricas(e.rr);
    const ctx: ContextoClasificacion = {
      ...met,
      anchoQRS: anchoQRSmedio(e.senal, e.fs, e.picos),
      /* espículas sobre la señal sin filtrar, como en preprocess.py */
      espiculas: hayEspiculas(e.senalCruda ?? e.senal, e.fs, e.picos),
      edad: edadClave,
      sqi: calidadSenal(e.senal, e.fs, e.picos),
    };
    /* F22 si se acaba de inferir o el estado ya lo tiene cacheado;
       si no, heurístico */
    const res =
      resF22 ?? resultadosF22.current.get(e) ?? clasificar(ctx);
    return { res, ctx };
  };

  const computar = () => (estado ? computarSobre(estado, edad) : null);

  /* cambio de edad: los rangos FC del clasificador dependen de ella,
     así que un análisis ya confirmado se recalcula al instante con
     los nuevos rangos (antes quedaba congelado con la edad vieja) */
  const cambiarEdad = (v: ClaveEdad) => {
    setEdad(v);
    if (estado && resultado) setResultado(computarSobre(estado, v));
  };

  /* medidas en línea de la vista Señal: disponibles antes de clasificar */
  const medidasAhora = useMemo(
    () => (estado ? computarSobre(estado, edad) : null),
    [estado, edad],
  );

  /* historial de análisis guardados (IndexedDB local) */
  const refrescarGuardados = () => {
    void listarAnalisis().then(setGuardados);
  };

  useEffect(() => {
    refrescarGuardados();
  }, []);

  /* hash de trazabilidad del tramo cargado (SHA-256 local) */
  useEffect(() => {
    if (!estado) {
      setHashEstado(null);
      return;
    }
    let vigente = true;
    calcularHashTramo(estado.senal, estado.fs, estado.derivacion).then((h) => {
      if (vigente) setHashEstado(h);
    });
    return () => {
      vigente = false;
    };
  }, [estado]);

  const ETAPAS_ANALISIS = [
    "Detectando picos R…",
    "Midiendo intervalos RR…",
    "Clasificando ritmo…",
  ];

  /* porcentaje del análisis por etapas: píldora del stepper y conector */
  const pctAnalisis = progreso
    ? Math.round(
        ((ETAPAS_ANALISIS.indexOf(progreso) + 1) / ETAPAS_ANALISIS.length) *
          100,
      )
    : null;

  /* persiste el análisis en el navegador (IndexedDB) para el
     historial y la comparación entre sesiones */
  const persistir = (est: EstadoSenal, res: ResultadoClasificacion) => {
    void (async () => {
      const hash =
        hashEstado ??
        (await calcularHashTramo(est.senal, est.fs, est.derivacion));
      await guardarAnalisis({
        creadoIso: new Date().toISOString(),
        hash,
        registroNombre: est.registroNombre,
        derivacion: est.derivacion,
        fs: est.fs,
        duracionS: Math.round((est.senal.length / est.fs) * 100) / 100,
        nPicos: est.picos.length,
        nRR: est.rr.length,
        nDerivaciones: est.leads.length,
        fuente: est.fuente,
        edadClave: edad,
        clase: res.clase,
        probs: res.probs,
        margen: res.margen,
        senal: est.senal,
        picos: est.picos,
      });
      refrescarGuardados();
    })();
  };

  /* análisis con progreso por etapas visible; el paso al Reporte es
     manual, con el botón «Continuar al reporte» */
  const analizar = (objetivo?: EstadoSenal) => {
    const est = objetivo ?? estado;
    if (!est || progreso || est.picos.length < 2) return;
    setProgreso(ETAPAS_ANALISIS[0]);
    let etapa = 0;
    const avanzar = () => {
      etapa += 1;
      if (etapa < ETAPAS_ANALISIS.length) {
        setProgreso(ETAPAS_ANALISIS[etapa]);
        window.setTimeout(avanzar, 220);
        return;
      }
      if (motorF22 === "listo") {
        /* cascada real: inferencia local sobre la ventana cruda 12×5000 */
        setProgreso("Ejecutando modelo F22…");
        window.setTimeout(async () => {
          const f22 = await ejecutarF22Sobre(est);
          const r = computarSobre(est, edad, f22 ?? undefined);
          setProgreso(null);
          setResultado(r);
          persistir(est, r.res);
        }, 30);
        return;
      }
      const r = computarSobre(est, edad);
      setProgreso(null);
      if (!r) return;
      setResultado(r);
      persistir(est, r.res);
      /* el usuario decide cuándo avanzar: el paso Analizar muestra
         el botón «Continuar al reporte» */
    };
    window.setTimeout(avanzar, 220);
  };

  /* avance manual Analizar → Reporte (botón del paso Analizar) */
  const continuarAlReporte = () => {
    if (!resultado) return;
    setPaso("reporte");
    setPasoMaximo("reporte");
    setAnuncio("Análisis completado: reporte disponible");
  };

  /* guard Cargar → Analizar: la bandera la fija mostrarRegistro al
     validar; este efecto dispara el análisis cuando el estado aterriza */
  useEffect(() => {
    if (autoAnalizar.current && estado && !sinPicos && !progreso) {
      autoAnalizar.current = false;
      analizar(estado);
    }
  }, [estado]);

  const reabrirGuardado = (a: AnalisisGuardado) => {
    const rr = rrDesdePicos(a.picos, a.fs);
    const e: EstadoSenal = {
      senal: a.senal,
      senalCruda: a.senal,
      fs: a.fs,
      picos: a.picos,
      rr,
      fuente: a.fuente,
      registroNombre: a.registroNombre,
      derivacion: a.derivacion,
      aviso: "Análisis guardado reabierto del historial local.",
      leads: [{ nombre: a.derivacion, senal: a.senal, picos: a.picos }],
      validacion: [],
      /* sin registro original no hay cadena que inspeccionar */
      inspector: null,
      nVentanas: 1,
    };
    setEdad(a.edadClave);
    setEstado(e);
    setResultado(computarSobre(e, a.edadClave));
    setHashEstado(a.hash);
    setDemoCargado(null);
    registroRef.current = null;
    setError(null);
    setPaso("reporte");
    setPasoMaximo("reporte");
    setHistorialAbierto(false);
    setAnuncio("Análisis reabierto del historial: vista de reporte");
  };

  const [generandoPdf, setGenerandoPdf] = useState(false);

  const metadatosRegistro = (estadoActual: EstadoSenal): MetadatosRegistro => ({
    nombre: estadoActual.registroNombre,
    derivacion: estadoActual.derivacion,
    fs: estadoActual.fs,
    duracionS: estadoActual.senal.length / estadoActual.fs,
    nPicos: estadoActual.picos.length,
    nRR: estadoActual.rr.length,
  });

  /* identidad estable mientras no cambie el registro: evita que la
     vista previa del PDF se regenere en cada render de la vista */
  const registroReporte = useMemo(
    () => (estado ? metadatosRegistro(estado) : null),
    [estado],
  );

  /* fila «Cadena DSP aplicada» del PDF: etapa, parámetros y efecto
     medido por etapa de la cadena de la derivación analizada */
  const cadenaDspPdf = useMemo(
    () =>
      estado
        ? filasCadenaDsp(estado.inspector, {
            nPicos: estado.picos.length,
            rrMedioMs: estado.rr.length
              ? estado.rr.reduce((a, b) => a + b, 0) / estado.rr.length
              : null,
          })
        : null,
    [estado],
  );

  const descargarReporteDe = async (r: {
    res: ResultadoClasificacion;
    ctx: ContextoClasificacion;
  }) => {
    if (!estado || generandoPdf) return;
    setGenerandoPdf(true);
    try {
      await generarReportePdf({
        res: r.res,
        ctx: r.ctx,
        fuente: estado.fuente,
        esDemo: demoCargado != null,
        edadClave: edad,
        registro: metadatosRegistro(estado),
        senal: estado.senal,
        picos: estado.picos,
        hashTramo: hashEstado ?? undefined,
        cadenaDsp: cadenaDspPdf ?? undefined,
        fechaStr: new Date().toLocaleString("es-CL"),
      });
    } catch (e) {
      mostrarToast(
        `No se pudo generar el reporte PDF: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      setGenerandoPdf(false);
    }
  };

  /* descarga dual: JSON de resultados para reanálisis y registros */
  const descargarJson = () => {
    const r = resultado ?? computar();
    if (!r || !estado) return;
    if (!resultado) setResultado(r);
    void (async () => {
      const hash =
        hashEstado ??
        (await calcularHashTramo(estado.senal, estado.fs, estado.derivacion));
      const rep = construirReporteJson({
        res: r.res,
        ctx: r.ctx,
        fuente: estado.fuente,
        registro: metadatosRegistro(estado),
        nDerivaciones: estado.leads.length,
        hash,
      });
      descargarReporteJson(rep, estado.registroNombre);
    })();
  };

  /* resumen en texto plano para telemedicina / chat */
  const copiarResumen = () => {
    const r = resultado ?? computar();
    if (!r || !estado) return;
    if (!resultado) setResultado(r);
    void (async () => {
      const hash =
        hashEstado ??
        (await calcularHashTramo(estado.senal, estado.fs, estado.derivacion));
      const texto = resumenPlano({
        res: r.res,
        ctx: r.ctx,
        registro: metadatosRegistro(estado),
        hash,
      });
      const ok = await copiarTexto(texto);
      if (ok) {
        setCopiado(true);
        window.setTimeout(() => setCopiado(false), 2000);
      } else {
        mostrarToast(
          "No se pudo copiar el resumen: el navegador bloqueó el portapapeles. Use «Descargar JSON» o copie desde el PDF.",
        );
      }
    })();
  };

  const exportar = () => {
    const r = resultado ?? computar();
    if (!r) return;
    if (!resultado) setResultado(r);
    void descargarReporteDe(r);
  };

  const irAReporte = () => {
    /* sin picos R no hay reporte: la tarjeta del paso Analizar lo explica */
    if (!estado || estado.picos.length < 2) return;
    if (!resultado) {
      const r = computar();
      if (!r) return;
      setResultado(r);
    }
    setPaso("reporte");
    setHistorialAbierto(false);
    setAnuncio("Vista de reporte");
  };

  /* ---------- navegación del flujo ---------- */
  /* clic en un paso completado = modo revisión: nada se descarta */
  const irAPaso = (destino: Paso) => {
    if (ORDEN_PASO[destino] > ORDEN_PASO[pasoMaximo]) return;
    setHistorialAbierto(false);
    if (destino === paso) return;
    if (destino === "reporte") {
      irAReporte();
      return;
    }
    setPaso(destino);
    setAnuncio(
      destino === pasoMaximo
        ? `Paso ${ETIQUETA_PASO[destino]}`
        : `Vista de revisión: paso ${ETIQUETA_PASO[destino]}`,
    );
  };

  /* acción global «Nuevo análisis»: confirmación según el contexto */
  const solicitarNuevoAnalisis = () => {
    if (progreso) {
      setConfirmarNuevo("ejecucion");
      return;
    }
    if (estado || resultado) {
      setConfirmarNuevo("completado");
      return;
    }
    limpiar();
  };

  /* Reintentar tras un registro sin picos R: repite la detección sobre
     el mismo registro cargado */
  const reintentarDeteccion = () => {
    const r = registroRef.current;
    if (!r) return;
    autoAnalizar.current = false;
    mostrarRegistro(r.registro, r.fuente, idxLead);
  };

  const selectorEdad = (id: string) => (
    <Select value={edad} onValueChange={(v) => cambiarEdad(v as ClaveEdad)}>
      <SelectTrigger id={id} aria-label="Edad del paciente" className="h-7 w-full gap-1 text-[11px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {OPCIONES_EDAD.map((o) => (
          <SelectItem key={o} value={o} className="text-[12px]">
            {RANGO_EDAD[o].label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  /* ---------- campo de búsqueda compartido ---------- */
  const demosFiltradas = DEMOS.filter((d) =>
    `${d.nombre} ${d.descripcion}`.toLowerCase().includes(consulta.trim().toLowerCase()),
  );

  const campoBusqueda = (ref: typeof busquedaRef, conKbd: boolean) => (
    <div className="flex h-7 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-2 focus-within:border-brand/50">
      <Search className="h-3 w-3 shrink-0 text-neutral-400" aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        value={consulta}
        onChange={(e) => setConsulta(e.target.value)}
        placeholder="Buscar..."
        aria-label="Buscar casos de demostración"
        className="w-full bg-transparent text-[10.5px] text-neutral-700 placeholder:text-neutral-400 focus:outline-none"
      />
      {conKbd ? (
        <kbd className="rounded border border-neutral-200 bg-neutral-50 px-1 text-[8px] font-medium text-neutral-400">
          K
        </kbd>
      ) : null}
    </div>
  );

  return (
    <div className="ecg-app-zoom flex h-full flex-col gap-3">
      {/* h-full (no flex-1): el zoom CSS + flex-grow de Chromium infla la altura
          del subárbol (~1.8x) y recorta el contenido final del reporte, dejándolo
          inalcanzable. Con height:100% el ajuste al viewport es correcto. */}
      <div
        ref={ventanaRef}
        className="flex min-h-0 flex-1 flex-col scroll-mt-24 overflow-hidden rounded-xl bg-white text-neutral-800 ring-1 ring-black/10"
      >
        {/* barra superior */}
        <div className="flex h-12 items-center gap-2.5 border-b border-neutral-100 bg-white px-3 sm:gap-3 sm:px-4">
          <span className="flex items-center gap-1.5">
            <img
              src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/images/logo-proyecto.svg`}
              alt=""
              className="h-6 w-6 shrink-0 rounded-md"
              aria-hidden="true"
            />
            <span className="hidden text-[13px] font-semibold tracking-tight text-neutral-900 sm:block">
              ECG Pediátrico
            </span>
          </span>
          <span className="hidden h-4 w-px bg-neutral-200 md:block" aria-hidden="true" />
          <div className="hidden h-7 w-full max-w-[220px] items-center rounded-md bg-neutral-100 px-2 md:flex">
            <div className="flex w-full items-center gap-1.5 text-neutral-400">
              <Search className="h-3 w-3 shrink-0" aria-hidden="true" />
              <input
                ref={busquedaRef}
                type="search"
                value={consulta}
                onChange={(e) => setConsulta(e.target.value)}
                placeholder="Buscar registro..."
                aria-label="Buscar registro"
                className="w-full bg-transparent text-[11px] text-neutral-700 placeholder:text-neutral-400 focus:outline-none"
              />
            </div>
          </div>
          <span className="hidden h-4 w-px bg-neutral-200 lg:block" aria-hidden="true" />
          {/* stepper del flujo: única navegación de pasos, en todos los
              tamaños (los ítems de flujo salieron del sidebar) */}
          <StepperFlujo
            paso={paso}
            pasoMaximo={pasoMaximo}
            pctAnalisis={pctAnalisis}
            onIr={irAPaso}
          />
          {/* píldora de modo: continuidad del origen en señal y reporte */}
          {estado ? (
            demoCargado ? (
              <span
                className="hidden rounded-full border border-sem-atencion-borde bg-sem-atencion-suave px-2 py-0.5 text-[9.5px] font-bold tracking-[0.08em] text-sem-atencion sm:inline"
                title="El registro cargado es un caso demo con datos sintéticos"
              >
                MODO DEMO
              </span>
            ) : (
              <span
                className="hidden rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[9.5px] font-bold tracking-[0.08em] text-neutral-600 sm:inline"
              >
                REGISTRO PROPIO
              </span>
            )
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {/* acción global del flujo: reiniciar con confirmación contextual */}
            <button
              type="button"
              onClick={solicitarNuevoAnalisis}
              className="flex h-7 items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-2 text-[10.5px] font-medium text-neutral-600 transition-colors hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-sem-senal"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span className="hidden sm:inline">Nuevo análisis</span>
            </button>
            {/* metadatos reales del registro: clickeable solo con registro cargado */}
            {estado ? (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="hidden items-center gap-1.5 rounded-md border border-neutral-200 px-2 py-1 text-[10px] font-medium text-neutral-600 transition-colors hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-sem-senal sm:flex"
                    aria-label="Ver metadatos del registro WFDB cargado"
                  >
                    <Waves className="h-3 w-3 text-neutral-500" aria-hidden="true" />
                    WFDB
                    {` · ${fmt(estado.fs, 0)} Hz · ${fmt(duracion, 1)} s · ${estado.leads.length} der.`}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-[300px] p-0">
                  {(() => {
                    const reg = registroRef.current?.registro;
                    const noEstandar = estado.fs !== 500;
                    const nueveDer = reg ? reg.leads.length === 9 : false;
                    return (
                      <div>
                        <div className="border-b border-neutral-100 px-3 py-2">
                          <p className="text-[11px] font-semibold text-neutral-800">
                            Metadatos WFDB
                          </p>
                          <p className="font-mono text-[9.5px] text-neutral-400">
                            {estado.registroNombre}.hea
                          </p>
                        </div>
                        <div className="px-3 py-2">
                          <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-[10.5px] leading-snug">
                            <dt className="text-neutral-400">Derivación</dt>
                            <dd className="font-medium text-neutral-700">{estado.derivacion}</dd>
                            <dt className="text-neutral-400">Muestras</dt>
                            <dd className="tabular-nums text-neutral-700">
                              {reg
                                ? `${reg.leads.find((l) => l.nombre === estado.derivacion)?.muestras ?? estado.senal.length}`
                                : estado.senal.length}
                            </dd>
                            <dt className="text-neutral-400">Ganancia</dt>
                            <dd className="tabular-nums text-neutral-700">
                              {(() => {
                                const l = reg?.leads.find((x) => x.nombre === estado.derivacion);
                                return l ? `${fmt(l.ganancia, 0)} ADC/${l.unidadesOrigen}` : "—";
                              })()}
                            </dd>
                            <dt className="text-neutral-400">Unidades</dt>
                            <dd className="text-neutral-700">
                              {(() => {
                                const l = reg?.leads.find((x) => x.nombre === estado.derivacion);
                                return l ? `${l.unidadesOrigen} → mV` : "mV";
                              })()}
                            </dd>
                            <dt className="text-neutral-400">Frecuencia</dt>
                            <dd className="tabular-nums text-neutral-700">{fmt(estado.fs, 0)} Hz</dd>
                            <dt className="text-neutral-400">Duración</dt>
                            <dd className="tabular-nums text-neutral-700">{fmt(duracion, 1)} s</dd>
                            <dt className="text-neutral-400">Hash (SHA-256)</dt>
                            <dd className="break-all font-mono text-[9.5px] text-neutral-500">
                              {hashEstado ?? "calculando…"}
                            </dd>
                          </dl>
                          {nueveDer || noEstandar ? (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {nueveDer ? (
                                <span className="rounded border-sem-atencion-borde bg-sem-atencion-suave px-1.5 py-0.5 text-[9.5px] font-semibold text-sem-atencion">
                                  9 derivaciones — completadas con ceros (RF-05)
                                </span>
                              ) : null}
                              {noEstandar ? (
                                <span className="rounded border-sem-atencion-borde bg-sem-atencion-suave px-1.5 py-0.5 text-[9.5px] font-semibold text-sem-atencion">
                                  Frecuencia no estándar (corpus ZZU: 500 Hz)
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                        <div className="border-t border-neutral-100 px-3 py-2">
                          <button
                            type="button"
                            onClick={descargarMetadatos}
                            className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-sem-senal"
                          >
                            <FileJson className="h-3 w-3" aria-hidden="true" />
                            Exportar metadatos (.json)
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </PopoverContent>
              </Popover>
            ) : null}

            {/* «Acerca de»: reemplaza al avatar decorativo sin sistema de usuarios */}
            <Dialog open={acercaAbierto} onOpenChange={setAcercaAbierto}>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={acercaAbierto}
                aria-label="Acerca de esta herramienta"
                onClick={() => setAcercaAbierto(true)}
                className="flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 text-neutral-500 transition-colors hover:bg-neutral-50 hover:text-neutral-800 focus-visible:outline-2 focus-visible:outline-sem-senal"
              >
                <Info className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <DialogContent className="max-w-[460px] gap-0 overflow-hidden p-0">
                <div className="border-b border-neutral-100 px-5 pb-3 pt-4">
                  <DialogTitle className="text-[15px] font-semibold tracking-tight text-neutral-900">
                    Acerca de esta herramienta
                  </DialogTitle>
                  <DialogDescription className="mt-0.5 text-[11.5px] leading-snug text-neutral-500">
                    Analizador de ECG pediátrico · Proyectos en TICS II (UDP,
                    2S-2026)
                  </DialogDescription>
                </div>

                <div className="flex flex-col gap-3 px-5 py-4 text-[12px] leading-snug">
                  {/* qué hace, en una línea */}
                  <div className="flex gap-2.5">
                    <span
                      className="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-brand/10 text-brand"
                      aria-hidden="true"
                    >
                      <Activity className="h-3.5 w-3.5" />
                    </span>
                    <p className="text-neutral-600">
                      Analiza registros ECG en el navegador con procesamiento
                      digital de señales: detección de picos R, métricas de
                      intervalos RR y un clasificador heurístico de
                      demostración.
                    </p>
                  </div>

                  {/* aviso de uso: destacado, primer plano semántico */}
                  <div className="flex gap-2.5 rounded-lg border border-sem-atencion-borde bg-sem-atencion-suave px-3 py-2.5">
                    <CircleAlert
                      className="mt-px h-4 w-4 shrink-0 text-sem-atencion"
                      aria-hidden="true"
                    />
                    <p className="text-sem-atencion">
                      <span className="font-semibold">
                        No es un dispositivo médico.
                      </span>{" "}
                      No reemplaza la evaluación de un profesional de la salud.
                      Uso exclusivamente académico.
                    </p>
                  </div>

                  {/* qué es WFDB, en dos líneas */}
                  <div className="flex gap-2.5">
                    <span
                      className="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-500"
                      aria-hidden="true"
                    >
                      <Waves className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-neutral-800">
                        Formato WFDB (PhysioNet)
                      </p>
                      <p className="mt-0.5 text-neutral-500">
                        Encabezado{" "}
                        <code className="rounded bg-neutral-100 px-1 font-mono text-[10.5px]">
                          .hea
                        </code>{" "}
                        con los metadatos +{" "}
                        <code className="rounded bg-neutral-100 px-1 font-mono text-[10.5px]">
                          .dat
                        </code>{" "}
                        con las muestras. Corpus del proyecto: ZZU pECG (12
                        derivaciones, 500 Hz).
                      </p>
                    </div>
                  </div>
                </div>

                <div className="border-t border-neutral-100 bg-neutral-50 px-5 py-2.5 text-[10.5px] leading-snug text-neutral-400">
                  Todo el análisis ocurre en su navegador: ningún dato sale de
                  este equipo. Equipo Proyectos TICS II — demo académica sin
                  certificación.
                </div>
              </DialogContent>
            </Dialog>

            {/* confirmación contextual de «Nuevo análisis» */}
            <Dialog
              open={confirmarNuevo !== null}
              onOpenChange={(v) => {
                if (!v) setConfirmarNuevo(null);
              }}
            >
              <DialogContent className="max-w-[400px] gap-0 overflow-hidden p-0">
                <div className="border-b border-neutral-100 px-5 pb-3 pt-4">
                  <DialogTitle className="text-[15px] font-semibold tracking-tight text-neutral-900">
                    {confirmarNuevo === "ejecucion"
                      ? "¿Cancelar el análisis en curso?"
                      : "¿Comenzar un nuevo análisis?"}
                  </DialogTitle>
                  <DialogDescription className="mt-0.5 text-[11.5px] leading-snug text-neutral-500">
                    {confirmarNuevo === "ejecucion"
                      ? "Hay un análisis ejecutándose en este momento: si continúa, se descartará el progreso actual."
                      : "El análisis actual quedará guardado en el historial de este navegador y podrá reabrirlo desde «Registros»."}
                  </DialogDescription>
                </div>
                <div className="flex justify-end gap-2 px-5 py-3">
                  <button
                    type="button"
                    onClick={() => setConfirmarNuevo(null)}
                    className="flex h-8 items-center rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmarNuevo(null);
                      limpiar();
                    }}
                    className="flex h-8 items-center rounded-md bg-neutral-900 px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-neutral-700"
                  >
                    {confirmarNuevo === "ejecucion"
                      ? "Cancelar y reiniciar"
                      : "Nuevo análisis"}
                  </button>
                </div>
              </DialogContent>
            </Dialog>
          </span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* barra lateral (escritorio) */}
          <aside className="hidden w-[178px] shrink-0 flex-col border-r border-neutral-100 bg-white p-2.5 md:flex">
            {campoBusqueda(busquedaRef, true)}
            <p className="mt-4 px-1 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
              Paciente
            </p>
            <div className="mt-1.5">{selectorEdad("edad-sidebar")}</div>
            <p className="mt-1.5 px-1 text-[9px] leading-snug text-neutral-400">
              La edad ajusta los rangos de FC normales al clasificar.
            </p>
            <p className="mt-5 px-1 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
              Historial
            </p>
            <button
              type="button"
              aria-expanded={historialAbierto}
              onClick={() => {
                const abierto = !historialAbierto;
                setHistorialAbierto(abierto);
                setAnuncio(
                  abierto
                    ? "Historial de análisis guardados"
                    : `Paso ${ETIQUETA_PASO[paso]}`,
                );
              }}
              className={`mt-1.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-sem-senal ${
                historialAbierto
                  ? "bg-brand/10 font-semibold text-brand"
                  : "font-medium text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800"
              }`}
            >
              <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Registros</span>
              {guardados.length ? (
                <span className="ml-auto rounded bg-neutral-100 px-1.5 font-mono text-[9px] font-medium text-neutral-500">
                  {guardados.length}
                </span>
              ) : null}
            </button>
          </aside>

          {/* área principal */}
          <div className="ecg-scroll relative h-full min-h-0 min-w-0 flex-1 overflow-y-auto bg-[#F7F8FB] bg-dots-dark">
            {error ? (
              /* pantalla de error explícita: archivo corrupto/inválido
                 o sin picos R detectables */
              <div
                className="flex min-h-full flex-1 items-center justify-center p-6"
                role="alert"
              >
                <div className="tarjeta-ecg w-full max-w-[440px] p-6 text-center shadow-md">
                  <span
                    className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-sem-critico-suave text-sem-critico"
                    aria-hidden="true"
                  >
                    <CircleAlert className="h-5 w-5" />
                  </span>
                  <h3 className="mt-3 text-[15px] font-semibold text-neutral-900">
                    {error.titulo}
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-[46ch] text-[12px] leading-snug text-neutral-500">
                    {error.detalle}
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={limpiar}
                      className="flex h-8 items-center rounded-md bg-neutral-900 px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-neutral-700"
                    >
                      Cargar otro registro
                    </button>
                    {estado ? (
                      <button
                        type="button"
                        onClick={() => setError(null)}
                        className="flex h-8 items-center rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50"
                      >
                        Volver a la señal
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {/* banda de modo revisión: un paso completado visto desde atrás
                (nada se descarta; se puede volver al reporte cuando sea) */}
            {!error && enRevision && !historialAbierto ? (
              <div
                className="flex items-center gap-2 border-b border-sem-senal/30 bg-sem-senal/10 px-3 py-1.5 text-[10.5px] text-neutral-600 sm:px-4"
                role="note"
              >
                <History className="h-3.5 w-3.5 shrink-0 text-sem-senal" aria-hidden="true" />
                Vista de revisión — el análisis no se descarta.
                <button
                  type="button"
                  onClick={irAReporte}
                  className="ml-auto shrink-0 rounded-md border border-sem-senal/40 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-neutral-700 transition-colors hover:bg-neutral-50 focus-visible:outline-2 focus-visible:outline-sem-senal"
                >
                  Volver al Reporte
                </button>
              </div>
            ) : null}

            {/* banner informativo tras restaurar la sesión (refresh) */}
            {avisoSesion ? (
              <div
                className="flex items-center gap-2 border-b border-neutral-100 bg-white px-3 py-1.5 text-[10.5px] text-neutral-600 sm:px-4"
                role="status"
              >
                <Info className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
                <span className="min-w-0 flex-1">{avisoSesion}</span>
                <button
                  type="button"
                  onClick={() => setAvisoSesion(null)}
                  aria-label="Cerrar aviso de sesión"
                  className="shrink-0 rounded p-0.5 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {/* ======== vista Registros: carga de la señal ======== */}
            {!error && (paso === "cargar" || historialAbierto) ? (
              <div className="flex flex-col px-3 pt-4 pb-8 sm:px-6 sm:pt-6 lg:px-10">
                <div className="mx-auto w-full max-w-[1180px]">
                  {/* el historial abierto (sidebar → «Registros») toma el
                      área principal: la carga se oculta sin perder estado */}
                  {!historialAbierto ? (
                  <>
                  {/* ===== zona de carga real: héroe de ancho completo ===== */}
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label="Zona de carga: arrastre o seleccione los archivos del registro WFDB"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        inputArchivoRef.current?.click();
                      }
                    }}
                    className={`tarjeta-ecg flex min-h-[38vh] flex-col items-center justify-center px-4 py-8 text-center transition-colors focus-visible:outline-2 focus-visible:outline-sem-senal ${
                      arrastrando
                        ? "border-sem-senal bg-sem-senal/5 ring-2 ring-sem-senal"
                        : "hover:border-brand/40"
                    }`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setArrastrando(true);
                    }}
                    onDragLeave={() => setArrastrando(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setArrastrando(false);
                      if (e.dataTransfer.files && e.dataTransfer.files.length) {
                        void leerArchivos(e.dataTransfer.files);
                      }
                    }}
                  >
                    <span
                      className={`mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-brand/10 text-brand transition-transform ${
                        arrastrando ? "scale-110 bg-brand/15" : ""
                      }`}
                      aria-hidden="true"
                    >
                      <UploadCloud className="h-6 w-6" />
                    </span>
                    <h3 className="text-[19px] font-semibold tracking-tight text-neutral-900">
                      Analiza tu registro ECG
                    </h3>
                    <p className="mt-1 max-w-[56ch] text-[12px] leading-snug text-neutral-500">
                      Arrastre los archivos WFDB aquí o selecciónelos desde su
                      equipo. El análisis ocurre íntegramente en este navegador.
                    </p>
                    {/* edad integrada al paso de carga: los rangos de FC con
                        que se clasifica se fijan aquí, junto a los archivos,
                        no en un control aparte de la barra lateral */}
                    <div className="mt-4 w-full max-w-[560px]">
                      <p className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                        Edad del paciente
                      </p>
                      <div
                        className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5"
                        role="group"
                        aria-label="Edad del paciente"
                      >
                        {OPCIONES_EDAD.map((o) => {
                          const activo = edad === o;
                          return (
                            <button
                              key={o}
                              type="button"
                              aria-pressed={activo}
                              title={`FC normal ${RANGO_EDAD[o].lo}–${RANGO_EDAD[o].hi} lpm`}
                              onClick={() => cambiarEdad(o)}
                              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sem-senal ${
                                activo
                                  ? "border-brand bg-brand text-white"
                                  : "border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:bg-neutral-50"
                              }`}
                            >
                              {ETIQUETA_EDAD_CORTA[o]}
                            </button>
                          );
                        })}
                      </div>
                      <p
                        className={`mt-1.5 text-[10px] leading-snug ${
                          edad === "desconocida"
                            ? "font-medium text-sem-atencion"
                            : "text-neutral-400"
                        }`}
                      >
                        {edad === "desconocida"
                          ? "Sin edad se clasifica con rangos genéricos de FC (60–160 lpm)."
                          : `Rangos de FC normales ajustados: ${RANGO_EDAD[edad].lo}–${RANGO_EDAD[edad].hi} lpm.`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => inputArchivoRef.current?.click()}
                      disabled={cargandoRegistro}
                      className="mt-4 flex h-9 items-center gap-1.5 rounded-md bg-neutral-900 px-4 text-[12.5px] font-semibold text-white transition-colors hover:bg-neutral-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sem-senal disabled:cursor-wait disabled:opacity-60 disabled:hover:bg-neutral-900"
                    >
                      <UploadCloud className="h-4 w-4" aria-hidden="true" />
                      {cargandoRegistro
                        ? "Procesando en segundo plano…"
                        : "Seleccionar archivos"}
                    </button>
                    {cargandoRegistro ? (
                      <p
                        className="mt-3 text-[11px] font-medium text-brand"
                        role="status"
                      >
                        Leyendo y procesando el registro en segundo plano…
                      </p>
                    ) : null}
                    <p className="mt-4 flex flex-wrap items-center justify-center gap-1.5 text-[10.5px] text-neutral-400">
                      <code className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-neutral-600">
                        .hea
                      </code>
                      <span aria-hidden="true">+</span>
                      <code className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-neutral-600">
                        .dat
                      </code>
                      <span aria-hidden="true">·</span>
                      <span>cualquier Hz → remuestreo a 500 Hz</span>
                      <span aria-hidden="true">·</span>
                      <span>derivación II</span>
                    </p>
                    <input
                      ref={inputArchivoRef}
                      type="file"
                      accept=".hea,.dat"
                      multiple
                      hidden
                      aria-label="Seleccionar archivos WFDB"
                      onChange={(e) => {
                        if (e.target.files?.length) void leerArchivos(e.target.files);
                      }}
                    />
                  </div>

                  {/* ===== casos demo: acordeón colapsado bajo la carga ===== */}
                  <section
                    className="mt-4 tarjeta-ecg overflow-hidden"
                    aria-label="Casos de ejemplo"
                  >
                    <button
                      type="button"
                      aria-expanded={demosAbierto}
                      onClick={() => setDemosAbierto((v) => !v)}
                      className="flex w-full items-center gap-2 px-4 py-2.5 transition-colors hover:bg-neutral-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sem-senal"
                    >
                      <span className="rounded bg-sem-atencion-suave px-1.5 py-px text-[9px] font-bold tracking-[0.08em] text-sem-atencion">
                        DEMO
                      </span>
                      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-neutral-500">
                        Casos de ejemplo ({DEMOS.length})
                      </p>
                      <span className="ml-auto flex items-center gap-2">
                        <span className="font-mono text-[9px] text-neutral-400">
                          datos sintéticos · 10 s @ 500 Hz
                        </span>
                        <ChevronDown
                          className={`h-3.5 w-3.5 text-neutral-400 transition-transform ${
                            demosAbierto ? "rotate-180" : ""
                          }`}
                          aria-hidden="true"
                        />
                      </span>
                    </button>
                    {demosAbierto ? (
                      <div
                        className="border-t border-neutral-100 p-2"
                        role="group"
                        aria-label="Casos de demostración"
                      >
                        {demosFiltradas.length ? (
                          <div className="flex flex-col gap-1">
                            {demosFiltradas.map((d) => {
                              const cargado = demoCargado === d.id;
                              return (
                                <button
                                  key={d.id}
                                  type="button"
                                  onClick={() => cargarDemo(d.id)}
                                  aria-pressed={cargado}
                                  className={`group flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-sem-senal hover:bg-neutral-50 ${
                                    cargado ? "bg-sem-normal-suave" : ""
                                  }`}
                                >
                                  <TiraRitmo
                                    tipo={d.id}
                                    className={`h-8 w-[110px] shrink-0 rounded border border-neutral-100 bg-neutral-50/70 p-0.5 grayscale transition-all group-hover:grayscale-0 ${d.tinta}`}
                                  />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[12.5px] font-semibold text-neutral-800">
                                      {d.nombre}
                                    </span>
                                    <span className="block truncate text-[10.5px] text-neutral-400">
                                      {d.descripcion}
                                    </span>
                                  </span>
                                  <span className="flex shrink-0 items-center gap-2">
                                    <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-neutral-500">
                                      {d.lpm} lpm
                                    </span>
                                    {cargado ? (
                                      <span className="flex items-center gap-0.5 rounded bg-sem-normal-suave px-1.5 py-0.5 text-[10px] font-semibold text-sem-normal">
                                        <Check
                                          className="h-3 w-3"
                                          strokeWidth={3}
                                          aria-hidden="true"
                                        />
                                        Cargado
                                      </span>
                                    ) : (
                                      <span className="rounded-md border border-neutral-200 px-2 py-0.5 text-[10.5px] font-medium text-neutral-500 transition-colors group-hover:border-neutral-300 group-hover:text-neutral-700">
                                        Explorar caso
                                      </span>
                                    )}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="px-2.5 py-3 text-[11.5px] text-neutral-400">
                            Sin resultados para «{consulta}».
                          </p>
                        )}
                        <p className="px-2 pb-1 pt-1.5 text-[9.5px] leading-snug text-neutral-400">
                          Datos sintéticos — no corresponden a pacientes reales.
                        </p>
                      </div>
                    ) : null}
                  </section>
                  </>
                  ) : null}

                  {/* historial abierto desde el sidebar: fila de retorno */}
                  {historialAbierto ? (
                    <div className="flex items-center gap-2 pb-3">
                      <button
                        type="button"
                        onClick={() => setHistorialAbierto(false)}
                        aria-label="Volver al flujo del análisis"
                        className="-ml-1 rounded p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700 focus-visible:outline-2 focus-visible:outline-sem-senal"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <h3 className="text-[14px] font-semibold text-neutral-900">
                        Historial de análisis
                      </h3>
                      <p className="text-[10px] text-neutral-400">
                        guardado local (IndexedDB) · reabrir lleva al reporte
                      </p>
                    </div>
                  ) : null}

                  {/* análisis guardados en este navegador (IndexedDB) */}
                  <section
                    className="mt-5 overflow-hidden rounded-xl border border-neutral-200/80 bg-white shadow-sm"
                    aria-label="Análisis guardados en este navegador"
                  >
                    <header className="flex flex-wrap items-center gap-2 border-b border-neutral-100 px-4 py-2.5">
                      <p className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                        <History className="h-3 w-3" aria-hidden="true" />
                        Análisis guardados en este navegador (IndexedDB)
                      </p>
                      {guardados.length ? (
                        <button
                          type="button"
                          onClick={() =>
                            void limpiarAnalisis().then(refrescarGuardados)
                          }
                          className="ml-auto flex items-center gap-1 rounded border border-neutral-200 px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 transition-colors hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          Limpiar historial
                        </button>
                      ) : null}
                    </header>
                    {guardados.length ? (
                      <ul className="max-h-[240px] overflow-y-auto">
                        {guardados.map((a) => (
                          <li
                            key={a.id}
                            className="flex items-center gap-2 border-b border-neutral-50 px-3 py-1.5 last:border-b-0"
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${CLASES_BARRA[COLOR_CLASE[a.clase]].fill}`}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate text-[11px] text-neutral-700">
                              <span className="font-semibold">{a.registroNombre}</span>
                              <span className="text-neutral-400">
                                {" "}
                                · {a.derivacion} ·{" "}
                                {new Date(a.creadoIso).toLocaleString("es-CL")}
                              </span>
                            </span>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-bold ${CLASES_BARRA[COLOR_CLASE[a.clase]].texto}`}
                            >
                              {a.clase}
                            </span>
                            <span className="hidden shrink-0 font-mono text-[9px] text-neutral-400 sm:block">
                              {a.hash}
                            </span>
                            <button
                              type="button"
                              onClick={() => reabrirGuardado(a)}
                              className="shrink-0 rounded border border-neutral-200 px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 transition-colors hover:bg-neutral-50"
                            >
                              Reabrir
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void borrarAnalisis(a.id).then(refrescarGuardados)
                              }
                              aria-label={`Borrar análisis guardado de ${a.registroNombre}`}
                              className="shrink-0 rounded border border-neutral-200 p-0.5 text-neutral-400 transition-colors hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="flex flex-col items-center gap-1 px-4 py-6 text-center">
                        <History
                          className="h-5 w-5 text-neutral-300"
                          aria-hidden="true"
                        />
                        <p className="text-[11.5px] font-medium text-neutral-500">
                          Aún no hay análisis guardados
                        </p>
                        <p className="max-w-[52ch] text-[10.5px] leading-snug text-neutral-400">
                          Cada «Analizar señal» queda aquí para reabrirlo y
                          compararlo entre sesiones. Nada sale de este equipo.
                        </p>
                      </div>
                    )}
                  </section>
                </div>
              </div>
            ) : null}

            {/* ======== tarjeta sin picos R: el flujo queda en Analizar ======== */}
            {!error && paso === "analizar" && estado && sinPicos && !historialAbierto ? (
              <div className="flex min-h-[50vh] flex-1 items-center justify-center p-6">
                <div className="tarjeta-ecg w-full max-w-[440px] p-6 text-center shadow-md">
                  <span
                    className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-sem-critico-suave text-sem-critico"
                    aria-hidden="true"
                  >
                    <CircleAlert className="h-5 w-5" />
                  </span>
                  <h3 className="mt-3 text-[15px] font-semibold text-neutral-900">
                    No se detectaron picos R en el tramo
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-[46ch] text-[12px] leading-snug text-neutral-500">
                    La ventana analizada no contiene latidos detectables: el
                    registro puede estar vacío, muy ruidoso o con amplitud
                    demasiado baja.
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={reintentarDeteccion}
                      className="flex h-8 items-center rounded-md bg-neutral-900 px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-neutral-700 focus-visible:outline-2 focus-visible:outline-sem-senal"
                    >
                      Reintentar
                    </button>
                    <button
                      type="button"
                      onClick={limpiar}
                      className="flex h-8 items-center rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50"
                    >
                      Cargar otro registro
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {/* ======== vista Señal: lienzo + riel de clasificación (70/30) ======== */}
            {!error && paso === "analizar" && estado && !sinPicos && !historialAbierto ? (
              <div className="flex flex-col">
                <div className="flex flex-wrap items-center gap-2 px-3 pt-3 sm:px-4">
                  <h3 className="min-w-0 truncate text-[14px] font-semibold text-neutral-900">
                    Registro {estado.registroNombre} · {fmt(duracion, 1)} s
                  </h3>
                  <span className="rounded border border-pink-300 bg-pink-50 px-1.5 py-px text-[9px] font-bold tracking-[0.08em] text-pink-600">
                    {fmt(estado.fs, 0)} Hz
                  </span>
                  {estado.aviso ? (
                    <span
                      className="hidden max-w-[220px] truncate text-[10px] text-sem-atencion md:block"
                      title={estado.aviso}
                    >
                      {estado.aviso}
                    </span>
                  ) : null}
                </div>

                {/* notas de validación WFDB del registro cargado */}
                {estado.validacion.length ? (
                  <div className="flex flex-wrap gap-1.5 px-3 pt-1 sm:px-4">
                    {estado.validacion.map((v, i) => (
                      <span
                        key={i}
                        className="rounded border-sem-atencion-borde bg-sem-atencion-suave px-1.5 py-0.5 text-[10px] leading-snug text-sem-atencion"
                      >
                        {v}
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className="grid items-start gap-4 px-3 pb-6 pt-2 sm:px-4 lg:grid-cols-[minmax(0,7fr)_minmax(280px,3fr)]">
                  {/* columna señal (70 %): nunca hay tarjeta flotando sobre la forma de onda */}
                  <div className="flex min-w-0 flex-col gap-3">
                    {/* lienzo + inspector de cadena DSP: chips de etapa sobre
                        el canvas principal, zoom/pan compartido entre etapas */}
                    <div className="tarjeta-ecg relative p-2">
                      <div className="overflow-x-auto">
                        <div className="relative min-w-[720px]">
                          <InspectorCadena
                            senal={estado.senal}
                            picos={estado.picos}
                            rr={estado.rr}
                            fs={estado.fs}
                            inspector={estado.inspector}
                            resetKey={`${estado.registroNombre}|${estado.derivacion}|${idxLead}`}
                            nVentanas={estado.nVentanas}
                          />
                        </div>
                      </div>
                    </div>

                    {/* selector de derivación del registro */}
                    {registroRef.current && registroRef.current.registro.leads.length > 1 ? (
                      <div
                        className="flex flex-wrap items-center gap-1.5"
                        role="group"
                        aria-label="Derivación del registro"
                      >
                        <span className="text-[11px] font-medium text-neutral-500">
                          Derivación:
                        </span>
                        {registroRef.current.registro.leads.map((l, i) => (
                          <button
                            key={i}
                            type="button"
                            aria-pressed={i === idxLead}
                            onClick={() => cambiarLead(i)}
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              i === idxLead
                                ? "border-sem-senal bg-sem-senal/10 font-semibold text-sem-senal"
                                : "border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50"
                            }`}
                          >
                            {l.nombre || `Canal ${i + 1}`}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {/* tiras RR por latido */}
                    <TiraRR rr={estado.rr} />

                    {/* medidas en línea (disponibles antes de clasificar) */}
                    {medidasAhora ? (
                      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                        {[
                          { t: "FC media", v: `${fmt(medidasAhora.ctx.fc, 0)} lpm` },
                          { t: "RR medio", v: `${fmt(medidasAhora.ctx.rrMedio, 0)} ms` },
                          {
                            t: "RMSSD (USHRV)",
                            v: Number.isFinite(medidasAhora.ctx.rmssd)
                              ? `${fmt(medidasAhora.ctx.rmssd, 0)} ms`
                              : "—",
                          },
                          {
                            t: "Ancho QRS",
                            v:
                              medidasAhora.ctx.anchoQRS != null
                                ? `${fmt(medidasAhora.ctx.anchoQRS, 0)} ms`
                                : "n/d",
                          },
                          { t: "Picos R", v: `${estado.picos.length}` },
                        ].map((m) => (
                          <div
                            key={m.t}
                            className="tarjeta-ecg px-2.5 py-2"
                          >
                            <dt className="text-[10px] text-neutral-400">{m.t}</dt>
                            <dd className="text-[13px] font-semibold tabular-nums text-neutral-800">
                              {m.v}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}

                    <p className="hidden max-w-[420px] truncate text-[10px] text-neutral-400 lg:block">
                      {estado.fuente}
                    </p>
                  </div>

                  {/* riel derecho (30 %): clasificación anclada + acciones */}
                  <aside
                    className="flex flex-col gap-3 lg:sticky lg:top-0 lg:self-start"
                    aria-label="Clasificación y acciones"
                  >
                    {resultado ? (
                      <div
                        className="tarjeta-ecg overflow-hidden shadow-md"
                        aria-live="polite"
                      >
                        <div className="flex items-center gap-1.5 border-b border-neutral-100 px-3 py-2">
                          <span
                            className={`flex h-4 w-4 items-center justify-center rounded ${SELLO_CAB[resultado.res.clase]}`}
                          >
                            <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden="true" />
                          </span>
                          <span className="text-[11px] font-semibold text-neutral-800">
                            Clasificación
                          </span>
                        </div>
                        <div className="px-3 py-2.5">
                          <div className="flex items-baseline justify-between gap-2">
                            <p className="text-[15px] font-bold tracking-tight text-neutral-900">
                              {resultado.res.clase}
                            </p>
                            <p
                              className={`text-[11px] font-semibold ${SELLO[resultado.res.clase]}`}
                            >
                              {fmt(Math.round(resultado.res.probs[resultado.res.clase] * 1000) / 10, 1)} %
                            </p>
                          </div>
                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-neutral-100">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${
                                CLASES_BARRA[COLOR_CLASE[resultado.res.clase]].fill
                              }`}
                              style={{
                                width: `${Math.round(resultado.res.probs[resultado.res.clase] * 100)}%`,
                              }}
                            />
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1">
                            <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[8.5px] font-medium text-neutral-500">
                              QRS{" "}
                              {resultado.ctx.anchoQRS != null
                                ? `${fmt(resultado.ctx.anchoQRS, 0)} ms`
                                : "n/d"}
                            </span>
                            <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[8.5px] font-medium text-neutral-500">
                              FC {fmt(resultado.ctx.fc, 0)}
                            </span>
                            <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[8.5px] font-medium text-neutral-500">
                              RR {fmt(resultado.ctx.rrMedio, 0)} ms
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between border-t border-neutral-100 px-3 py-1.5 text-[9px] text-neutral-400">
                          {resultado.res.motor === "f22" ? (
                            <>
                              <span>
                                Modelo F22 (cascada real · 100 % local)
                              </span>
                              <span className="font-medium text-neutral-500">
                                {resultado.res.motorDetalle}
                              </span>
                            </>
                          ) : (
                            <>
                              Motor heurístico (demo)
                              <span className="font-medium text-neutral-500">
                                no es F22
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-dashed border-neutral-200 bg-white/70 shadow-sm">
                        <div className="flex items-center gap-1.5 border-b border-neutral-100 px-3 py-2">
                          <span className="flex h-4 w-4 items-center justify-center rounded bg-neutral-100 text-neutral-400">
                            <Activity className="h-2.5 w-2.5" aria-hidden="true" />
                          </span>
                          <span className="text-[11px] font-semibold text-neutral-500">
                            Clasificación
                          </span>
                        </div>
                        <div className="px-3 py-2.5">
                          {progreso ? (
                            <>
                              <p
                                className="text-[12px] font-semibold text-neutral-700"
                                aria-live="polite"
                              >
                                {progreso}
                              </p>
                              <div
                                className="mt-2 flex gap-1"
                                role="progressbar"
                                aria-label="Progreso del análisis"
                              >
                                {ETAPAS_ANALISIS.map((et, i) => (
                                  <span
                                    key={et}
                                    className={`h-1.5 flex-1 rounded-full transition-colors ${
                                      ETAPAS_ANALISIS.indexOf(progreso) >= i
                                        ? "bg-sem-senal"
                                        : "bg-neutral-200"
                                    }`}
                                  />
                                ))}
                              </div>
                            </>
                          ) : (
                            <>
                              <p className="text-[12px] font-semibold text-neutral-500">
                                Aún sin clasificar
                              </p>
                              <p className="mt-0.5 text-[10px] leading-snug text-neutral-400">
                                Pulse «Analizar señal» para obtener el ritmo sugerido y su certeza.
                              </p>
                            </>
                          )}
                        </div>
                      </div>
                    )}

                    {/* avance al reporte lo decide el usuario; aquí
                        quedan las acciones sobre el análisis actual */}
                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={continuarAlReporte}
                        disabled={!resultado}
                        className="flex h-8 items-center justify-center rounded-md bg-neutral-900 px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Continuar al reporte
                      </button>
                      <button
                        type="button"
                        onClick={() => exportar()}
                        disabled={generandoPdf}
                        className="flex h-8 items-center justify-center rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50 disabled:opacity-50"
                      >
                        {generandoPdf ? "Generando PDF…" : "Exportar PDF"}
                      </button>
                    </div>
                  </aside>
                </div>
              </div>
            ) : null}

            {/* ======== vista Reporte ======== */}
            {!error && paso === "reporte" && resultado && !historialAbierto ? (
              <div className="px-3 py-4 pb-10 sm:px-4 sm:py-5">
                <div className="mx-auto w-full max-w-[1120px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14px] font-semibold text-neutral-900">
                      Reporte del análisis
                    </h3>
                    <span
                      className={`rounded border px-1.5 py-px text-[9px] font-bold tracking-[0.08em] ${
                        SELLO_CAB[resultado.res.clase]
                      }`}
                    >
                      {resultado.res.clase}
                    </span>
                    {/* edad del contexto de clasificación: explícita en el
                        reporte, con aviso si se usaron rangos genéricos */}
                    {edad === "desconocida" ? (
                      <span
                        className="rounded border border-sem-atencion-borde bg-sem-atencion-suave px-1.5 py-px text-[9px] font-bold tracking-[0.08em] text-sem-atencion"
                        title="El reporte usa rangos de FC genéricos (60–160 lpm)"
                      >
                        Edad no indicada · rangos FC genéricos
                      </span>
                    ) : (
                      <span className="rounded border border-neutral-200 bg-white px-1.5 py-px text-[9px] font-medium text-neutral-500">
                        {RANGO_EDAD[edad].label}
                      </span>
                    )}
                  </div>
                  <div className="mt-3 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
                    <div className="flex min-w-0 flex-col gap-4">
                      <div className="rounded-lg border border-neutral-200/80 bg-white p-4 shadow-sm sm:p-5">
                        <ResultadoPanel res={resultado.res} ctx={resultado.ctx} onOtro={limpiar} />
                      </div>
                    </div>
                    <div className="flex flex-col gap-3">
                      <PreviaReportePdf
                        res={resultado.res}
                        ctx={resultado.ctx}
                        fuente={estado?.fuente ?? "—"}
                        edadClave={edad}
                        registro={registroReporte}
                        senal={estado?.senal}
                        picos={estado?.picos}
                        hashTramo={hashEstado ?? undefined}
                        esDemo={demoCargado != null}
                        cadenaDsp={cadenaDspPdf ?? undefined}
                      />
                      {/* descarga dual (PDF + JSON) y resumen para telemedicina */}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={descargarJson}
                          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50"
                        >
                          <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
                          Descargar JSON
                        </button>
                        <button
                          type="button"
                          onClick={copiarResumen}
                          className={`flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border px-3 text-[11.5px] font-medium transition-colors ${
                            copiado
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : "border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50"
                          }`}
                        >
                          {copiado ? (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {copiado ? "Copiado" : "Copiar resumen"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* barra de avisos legales/confianza, siempre visible: unifica
            todos los avisos dispersos (antes en sidebar y vistas) */}
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-neutral-100 bg-white px-3 py-1.5 text-[9.5px] leading-snug text-neutral-400 sm:px-4">
          <span className="flex items-center gap-1.5 font-medium text-neutral-500">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
            Procesamiento 100 % local: nada se envía a un servidor.
          </span>
          <span>
            Demo académica — no es un dispositivo médico ni reemplaza la
            evaluación de un profesional de la salud.
          </span>
        </footer>
      </div>

      {/* anuncios de transición del flujo para lectores de pantalla */}
      <div role="status" aria-live="polite" className="sr-only">
        {anuncio}
      </div>

      {/* avisos no bloqueantes (reapertura de análisis, errores menores) */}
      {toast ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-[11.5px] font-medium text-neutral-700 shadow-lg"
        >
          <Check
            className="h-3.5 w-3.5 shrink-0 text-sem-normal"
            strokeWidth={3}
            aria-hidden="true"
          />
          {toast}
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Cerrar aviso"
            className="rounded p-0.5 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}
