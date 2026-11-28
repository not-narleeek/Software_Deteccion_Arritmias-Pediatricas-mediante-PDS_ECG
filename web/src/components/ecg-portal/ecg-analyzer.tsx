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
  Play,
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
import { preprocesarParaModelo, FS_MODELO, MAX_SEG } from "@/lib/ecg/dsp";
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
  type ClaveEdad,
  type ContextoClasificacion,
  type ResultadoClasificacion,
} from "@/lib/ecg/signal";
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
import { TiraInteractiva } from "./tira-interactiva";
import {
  generarReportePdf,
  type MetadatosRegistro,
} from "@/lib/ecg/reporte-pdf";
import { DEMOS, generarDemoWfdb, type TipoDemo } from "@/lib/ecg/demos";
import { EcgCanvas } from "./ecg-canvas";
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
  /** Todas las derivaciones del registro (anexo de tiras del PDF). */
  leads: TiraLead[];
  /** Notas de validación WFDB (longitudes declaradas, nº derivaciones). */
  validacion: string[];
}

/** Estados de error dedicados, con causa explícita para el usuario. */
interface ErrorCarga {
  tipo: "formato" | "inconsistencia" | "sin-picos" | "aviso";
  titulo: string;
  detalle: string;
}

type Vista = "registros" | "senal" | "reporte";

const OPCIONES_EDAD: ClaveEdad[] = [
  "desconocida",
  "lactante",
  "preescolar",
  "escolarMenor",
  "escolarMayor",
  "adolescente",
];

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

export function EcgAnalyzer() {
  const [estado, setEstado] = useState<EstadoSenal | null>(null);
  const [edad, setEdad] = useState<ClaveEdad>("desconocida");
  const [resultado, setResultado] = useState<{
    res: ResultadoClasificacion;
    ctx: ContextoClasificacion;
  } | null>(null);
  const [error, setError] = useState<ErrorCarga | null>(null);
  const [hashEstado, setHashEstado] = useState<string | null>(null);
  const [guardados, setGuardados] = useState<AnalisisGuardado[]>([]);
  const [copiado, setCopiado] = useState(false);
  const [arrastrando, setArrastrando] = useState(false);
  const [vista, setVista] = useState<Vista>("registros");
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
  const [idxLead, setIdxLead] = useState(0);
  /* registro cargado + caché de tiras DSP por derivación: cada lead se
     preprocesa una sola vez (recarga o cambio de derivación = instantáneo) */
  const registroRef = useRef<{
    registro: RegistroWfdb;
    fuente: string;
    tiras: Map<number, TiraLead>;
  } | null>(null);
  const toastTimer = useRef<number | null>(null);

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

  /* ---------- vista efectiva según el estado disponible ---------- */
  const vistaEfectiva: Vista =
    vista === "reporte" && resultado
      ? "reporte"
      : vista === "reporte" && estado
        ? "senal"
        : vista === "senal" && estado
          ? "senal"
          : "registros";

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
       F6 (HP 0,5 / notch 50 / LP 40, fase cero) antes de clasificar.
       Con carga por worker ya viene preprocesado: solo se ensambla. */
    const pre = previo
      ? {
          senal: previo.tiras[idx].senal,
          senalCruda: previo.crudas[idx],
          fs: FS_MODELO,
          pasos: previo.pasos,
        }
      : preprocesarParaModelo(recorte(lead.senal), fsOriginal);
    const senal = pre.senal;
    const fs = pre.fs;
    const validacion: string[] = [];
    let aviso = "";
    if (lead.senal.length > maxN) {
      aviso = "Se analizó solo el primer tramo de 10 segundos.";
    } else if (lead.senal.length < maxN) {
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
    if (Math.abs(fsOriginal - FS_MODELO) > 0.5) {
      validacion.push(
        `El registro declara ${fmt(fsOriginal, 1)} Hz; el corpus ZZU pECG y el modelo trabajan a 500 Hz: se remuestreó a 500 Hz antes de clasificar.`,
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
    /* tiras de todas las derivaciones para el anexo del PDF: mismo
       remuestreo + cadena DSP que la derivación analizada; caché por
       derivación para no repetir el DSP en cambios de lead */
    const cache = registroRef.current?.registro === registro
      ? registroRef.current.tiras
      : new Map<number, TiraLead>();
    const leads: TiraLead[] = previo
      ? previo.tiras
      : registro.leads.map((l, i) => {
          const enCache = cache.get(i);
          if (enCache) return enCache;
          const p =
            i === idx
              ? pre
              : preprocesarParaModelo(recorte(l.senal), fsOriginal);
          const tira: TiraLead = {
            nombre: l.nombre || `Canal ${i + 1}`,
            senal: p.senal,
            picos: detectarPicos(p.senal, fs),
          };
          cache.set(i, tira);
          return tira;
        });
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
    });
    setIdxLead(idx);
    setResultado(null);
    setHashEstado(null);
    if (picos.length < 2) {
      setError({
        tipo: "sin-picos",
        titulo: "No se detectaron picos R en el tramo",
        detalle:
          "La ventana analizada no contiene latidos detectables: el registro puede estar vacío, muy ruidoso o con amplitud demasiado baja. Revise la calidad de la señal o cargue otro registro.",
      });
    } else {
      setError(null);
    }
    setVista("senal");
  };

  useEffect(() => {
    if (estado) {
      ventanaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [estado]);

  useEffect(() => {
    if (vistaEfectiva === "reporte") {
      ventanaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [vistaEfectiva]);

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
    const tiras = new Map<number, TiraLead>();
    if (previo) previo.tiras.forEach((t, i) => tiras.set(i, t));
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
        const r = await lector.leer({
          heaTexto: textoHeader,
          dats,
          ventanaSegundos: MAX_SEG,
          margenSegundos: 2,
        });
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
    setVista("registros");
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
  const computarSobre = (e: EstadoSenal, edadClave: ClaveEdad) => {
    const met = metricas(e.rr);
    const ctx: ContextoClasificacion = {
      ...met,
      anchoQRS: anchoQRSmedio(e.senal, e.fs, e.picos),
      /* espículas sobre la señal sin filtrar, como en preprocess.py */
      espiculas: hayEspiculas(e.senalCruda ?? e.senal, e.fs, e.picos),
      edad: edadClave,
      sqi: calidadSenal(e.senal, e.fs, e.picos),
    };
    return { res: clasificar(ctx), ctx };
  };

  const computar = () => (estado ? computarSobre(estado, edad) : null);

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

  /* análisis con progreso por etapas visible: el cómputo es rápido,
     pero el usuario ve qué ocurre (y el botón queda bloqueado) */
  const analizar = () => {
    if (!estado || progreso) return;
    setProgreso(ETAPAS_ANALISIS[0]);
    let etapa = 0;
    const avanzar = () => {
      etapa += 1;
      if (etapa < ETAPAS_ANALISIS.length) {
        setProgreso(ETAPAS_ANALISIS[etapa]);
        window.setTimeout(avanzar, 220);
        return;
      }
      const r = computar();
      setProgreso(null);
      if (!r) return;
      setResultado(r);
      /* persiste el análisis en el navegador (IndexedDB) para la
         sección «Registros» y la comparación entre sesiones */
      if (estado.picos.length >= 2) {
        void (async () => {
          const hash =
            hashEstado ??
            (await calcularHashTramo(estado.senal, estado.fs, estado.derivacion));
          await guardarAnalisis({
            creadoIso: new Date().toISOString(),
            hash,
            registroNombre: estado.registroNombre,
            derivacion: estado.derivacion,
            fs: estado.fs,
            duracionS:
              Math.round((estado.senal.length / estado.fs) * 100) / 100,
            nPicos: estado.picos.length,
            nRR: estado.rr.length,
            nDerivaciones: estado.leads.length,
            fuente: estado.fuente,
            edadClave: edad,
            clase: r.res.clase,
            probs: r.res.probs,
            margen: r.res.margen,
            senal: estado.senal,
            picos: estado.picos,
          });
          refrescarGuardados();
        })();
      }
    };
    window.setTimeout(avanzar, 220);
  };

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
    };
    setEdad(a.edadClave);
    setEstado(e);
    setResultado(computarSobre(e, a.edadClave));
    setHashEstado(a.hash);
    setDemoCargado(null);
    registroRef.current = null;
    setError(null);
    setVista("senal");
    /* el aviso de reapertura va a un toast, no interpone una barra */
    mostrarToast("Análisis reabierto del historial local.");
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
        senalPorLead: estado.leads,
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
    /* sin picos R no hay reporte: el estado de error lo explica */
    if (!estado || estado.picos.length < 2) return;
    if (!resultado) {
      const r = computar();
      if (!r) return;
      setResultado(r);
    }
    setVista("reporte");
  };

  /* ---------- elementos de la barra lateral ---------- */
  const navegacion: {
    id: Vista;
    label: string;
    icon: typeof House;
    deshabilitado: boolean;
  }[] = [
    { id: "registros", label: "Registros", icon: House, deshabilitado: false },
    {
      id: "senal",
      label: estado ? estado.derivacion : "Derivación II",
      icon: Activity,
      deshabilitado: !estado,
    },
    {
      id: "reporte",
      label: "Reporte",
      icon: FileText,
      deshabilitado: !estado || estado.picos.length < 2,
    },
  ];

  const itemNav = (
    item: (typeof navegacion)[number],
    compacto: boolean,
  ) => {
    const activo = vistaEfectiva === item.id;
    return (
      <button
        key={item.id}
        type="button"
        disabled={item.deshabilitado}
        aria-current={activo ? "page" : undefined}
        onClick={() => {
          if (item.id === "reporte") {
            irAReporte(); // calcula el resultado si falta antes de entrar
          } else {
            setVista(item.id);
          }
        }}
        className={`flex ${compacto ? "flex-1" : "w-full"} items-center gap-2 rounded-md px-2 py-1.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
          activo
            ? "bg-brand/10 font-semibold text-brand"
            : "font-medium text-neutral-500 hover:bg-neutral-50 hover:text-neutral-800 disabled:hover:bg-transparent"
        }`}
      >
        <item.icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">{item.label}</span>
      </button>
    );
  };

  const selectorEdad = (id: string) => (
    <Select value={edad} onValueChange={(v) => setEdad(v as ClaveEdad)}>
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
              src="/images/logo-proyecto.svg"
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
          {/* indicador de flujo: Cargar → Analizar → Reporte */}
          <nav
            className="hidden items-center gap-1 lg:flex"
            aria-label="Flujo de análisis"
          >
            {(
              [
                { id: 1, label: "Cargar", icon: UploadCloud },
                { id: 2, label: "Analizar", icon: Activity },
                { id: 3, label: "Reporte", icon: FileText },
              ] as const
            ).map((paso, i) => {
              const actual =
                (paso.id === 1 && vistaEfectiva === "registros") ||
                (paso.id === 2 && vistaEfectiva === "senal") ||
                (paso.id === 3 && vistaEfectiva === "reporte");
              const hecho =
                paso.id === 1 ? !!estado : paso.id === 2 ? !!resultado : false;
              const alcanzable =
                paso.id === 1 ||
                (paso.id === 2 && !!estado) ||
                (paso.id === 3 && !!estado && estado.picos.length >= 2);
              return (
                <span key={paso.id} className="flex items-center gap-1">
                  {i > 0 ? (
                    <span className="mx-1 h-px w-4 bg-neutral-200" aria-hidden="true" />
                  ) : null}
                  <button
                    type="button"
                    disabled={!alcanzable || actual}
                    aria-current={actual ? "step" : undefined}
                    onClick={() => {
                      if (paso.id === 1) setVista("registros");
                      else if (paso.id === 2) setVista("senal");
                      else irAReporte();
                    }}
                    className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      actual
                        ? "bg-brand text-white"
                        : hecho
                          ? "text-sem-normal hover:bg-sem-normal-suave"
                          : "text-neutral-400 hover:bg-neutral-100"
                    }`}
                  >
                    {hecho && !actual ? (
                      <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                    ) : (
                      <paso.icon className="h-3 w-3" aria-hidden="true" />
                    )}
                    {paso.label}
                  </button>
                </span>
              );
            })}
          </nav>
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
          </span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* barra lateral (escritorio) */}
          <aside className="hidden w-[178px] shrink-0 flex-col border-r border-neutral-100 bg-white p-2.5 md:flex">
            {campoBusqueda(busquedaRef, true)}
            <p className="mt-4 px-1 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
              Estudio
            </p>
            <nav
              className="mt-1.5 flex flex-col gap-0.5"
              aria-label="Vistas del analizador"
            >
              {navegacion.map((item) => itemNav(item, false))}
            </nav>
            <p className="mt-5 px-1 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
              Paciente
            </p>
            <div className="mt-1.5">{selectorEdad("edad-sidebar")}</div>
            <p className="mt-1.5 px-1 text-[9px] leading-snug text-neutral-400">
              La edad ajusta los rangos de FC normales en pediatría al clasificar.
            </p>
            <div className="mt-auto">
              <div className="flex items-center gap-1.5 rounded-md bg-neutral-50 px-2 py-1.5 text-[9px] font-medium text-neutral-400">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                Procesamiento 100 % local
              </div>
            </div>
          </aside>

          {/* pestañas (móvil) */}
          <div
            className="flex items-center gap-1 border-b border-neutral-100 bg-white px-2 py-1.5 md:hidden"
            role="tablist"
            aria-label="Vistas del analizador"
          >
            {navegacion.map((item) => itemNav(item, true))}
          </div>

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

            {/* ======== vista Registros: carga de la señal ======== */}
            {!error && vistaEfectiva === "registros" ? (
              <div className="flex flex-col px-3 pt-4 pb-8 sm:px-6 sm:pt-6 lg:px-10">
                <div className="mx-auto w-full max-w-[1180px]">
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

                  <div className="mt-3 md:hidden">
                    <p className="mb-1 px-1 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                      Paciente · edad
                    </p>
                    {selectorEdad("edad-movil")}
                  </div>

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

            {/* ======== vista Señal: lienzo + riel de clasificación (70/30) ======== */}
            {!error && vistaEfectiva === "senal" && estado ? (
              <div className="flex flex-col">
                <div className="flex flex-wrap items-center gap-2 px-3 pt-3 sm:px-4">
                  <button
                    type="button"
                    onClick={() => setVista("registros")}
                    aria-label="Volver a los registros"
                    className="-ml-1 rounded p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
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
                    {/* lienzo con la señal; desplazable/zoomable bajo 1024 px */}
                    <div className="tarjeta-ecg relative p-2">
                      <div className="overflow-x-auto">
                        <div className="relative min-w-[720px]">
                          <EcgCanvas
                            senal={estado.senal}
                            fs={estado.fs}
                            picos={estado.picos}
                            altura={260}
                          />
                          {estado.rr.length > 0 && estado.picos.length > 1 ? (
                            <span
                              className="pointer-events-none absolute top-[6px] z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-neutral-200/80 bg-white px-2 py-0.5 text-[9.5px] font-semibold text-neutral-600 shadow-sm"
                              style={{
                                left: `${Math.min(85, Math.max(10, (estado.picos[1] / estado.senal.length) * 100))}%`,
                              }}
                            >
                              <span className="h-1.5 w-1.5 rounded-full bg-sem-senal" aria-hidden="true" />
                              RR {fmt(estado.rr[0], 0)} ms
                            </span>
                          ) : null}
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
                            t: "SDNN",
                            v: Number.isFinite(medidasAhora.ctx.sdnn)
                              ? `${fmt(medidasAhora.ctx.sdnn, 0)} ms`
                              : "—",
                          },
                          {
                            t: "RMSSD",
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
                          Motor heurístico (demo)
                          <span className="font-medium text-neutral-500">
                            no es F22
                          </span>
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

                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={analizar}
                        disabled={!!progreso}
                        className="flex h-8 items-center justify-center gap-1.5 rounded-md bg-neutral-900 px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-neutral-700 disabled:cursor-wait disabled:opacity-60"
                      >
                        <Play className="h-3 w-3 fill-white" aria-hidden="true" />
                        {progreso ? "Analizando…" : "Analizar señal"}
                      </button>
                      <button
                        type="button"
                        onClick={irAReporte}
                        disabled={estado.picos.length < 2}
                        title={
                          estado.picos.length < 2
                            ? "Sin picos R detectables no hay reporte"
                            : undefined
                        }
                        className="flex h-8 items-center justify-center rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Ver reporte
                      </button>
                      <button
                        type="button"
                        onClick={exportar}
                        disabled={generandoPdf}
                        className="flex h-8 items-center justify-center rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50 disabled:opacity-50"
                      >
                        {generandoPdf ? "Generando PDF…" : "Exportar PDF"}
                      </button>
                      <button
                        type="button"
                        onClick={limpiar}
                        className="flex h-8 items-center justify-center gap-1.5 rounded-md border border-neutral-200 bg-white px-3 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-neutral-50"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                        Limpiar
                      </button>
                    </div>
                  </aside>
                </div>
              </div>
            ) : null}

            {/* ======== vista Reporte ======== */}
            {!error && vistaEfectiva === "reporte" && resultado ? (
              <div className="px-3 py-4 pb-10 sm:px-4 sm:py-5">
                <div className="mx-auto w-full max-w-[1120px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setVista("senal")}
                      aria-label="Volver a la señal"
                      className="-ml-1 rounded p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </button>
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
                  </div>
                  <div className="mt-3 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
                    <div className="flex min-w-0 flex-col gap-4">
                      <div className="rounded-lg border border-neutral-200/80 bg-white p-4 shadow-sm sm:p-5">
                        <ResultadoPanel res={resultado.res} ctx={resultado.ctx} onOtro={limpiar} />
                      </div>
                      {estado ? (
                        <div className="rounded-lg border border-neutral-200/80 bg-white p-4 shadow-sm sm:p-5">
                          <TiraInteractiva
                            senal={estado.senal}
                            fs={estado.fs}
                            picos={estado.picos}
                          />
                        </div>
                      ) : null}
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
                        senalPorLead={estado?.leads}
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
                      <p className="px-1 text-[9.5px] leading-snug text-neutral-400">
                        El JSON contiene probabilidades, medidas, advertencias,
                        versión del motor y hash del tramo: permite reanálisis y
                        alimenta la sección «Registros» entre sesiones.
                      </p>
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
          {estado ? (
            <span className="ml-auto hidden items-center gap-1 sm:flex">
              <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden="true" />
              {resultado
                ? "Analizado en el navegador"
                : "Señal procesada en el navegador"}
            </span>
          ) : null}
        </footer>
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
