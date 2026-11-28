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
  ChevronRight,
  CircleAlert,
  ClipboardCopy,
  FileJson,
  FileText,
  History,
  House,
  Play,
  Search,
  Trash2,
  UploadCloud,
  Waves,
  X,
} from "lucide-react";
import { leerRegistro, elegirLead, type RegistroWfdb } from "@/lib/ecg/wfdb";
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
   Carga de registros WFDB (.hea + .dat) o casos demo,
   detección de picos R, métricas RR y clasificador
   heurístico. Todo en el navegador: ningún dato del
   paciente sale del equipo.
   ============================================================ */

const MAX_SEG = 10; // segundos analizados (ventana del proyecto)

/** Tira de una derivación: señal recortada a la ventana analizada. */
interface TiraLead {
  nombre: string;
  senal: Float32Array;
  picos: number[];
}

interface EstadoSenal {
  senal: Float32Array;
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
  tipo: "formato" | "frecuencia" | "inconsistencia" | "sin-picos" | "aviso";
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
  const [idxLead, setIdxLead] = useState(0);
  const registroRef = useRef<{ registro: RegistroWfdb; fuente: string } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const mostrarToast = (texto: string) => {
    setToast(texto);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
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
  ) => {
    /* el corpus del proyecto (ZZU pECG) trabaja a 500 Hz: se rechaza
       cualquier otra frecuencia con una causa explícita */
    if (Math.abs(registro.fs - 500) > 0.5) {
      setError({
        tipo: "frecuencia",
        titulo: "Frecuencia de muestreo no compatible",
        detalle: `El registro declara ${fmt(registro.fs, 1)} Hz; el corpus ZZU pECG y el pipeline del proyecto trabajan a 500 Hz. Re-muestree el registro o elija otro.`,
      });
      return;
    }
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
    const fs = lead.fs;
    const maxN = Math.round(MAX_SEG * fs);
    const recorte = (s: Float32Array) =>
      s.length > maxN ? s.subarray(0, maxN) : s;
    const senal = recorte(lead.senal);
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
    /* tiras de todas las derivaciones para el anexo del PDF */
    const leads: TiraLead[] = registro.leads.map((l, i) => {
      const s = recorte(l.senal);
      return {
        nombre: l.nombre || `Canal ${i + 1}`,
        senal: Float32Array.from(s),
        picos: detectarPicos(s, fs),
      };
    });
    setEstado({
      senal: Float32Array.from(senal),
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
      registroRef.current = { registro, fuente };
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

  const leerArchivos = async (archivos: FileList | null) => {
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
    try {
      const textoHeader = await hea.text();
      const buffers = new Map<string, ArrayBuffer>();
      for (const f of lista.filter((f) => /\.dat$/i.test(f.name))) {
        buffers.set(f.name.toLowerCase(), await f.arrayBuffer());
      }
      const registro = leerRegistro(textoHeader, (nombre) =>
        buffers.get(nombre.toLowerCase()),
      );
      const fuente = `Registro WFDB: ${hea.name.replace(/\.hea$/i, "")}`;
      registroRef.current = { registro, fuente };
      setDemoCargado(null);
      mostrarRegistro(registro, fuente);
    } catch (e) {
      setError({
        tipo: "formato",
        titulo: "Archivo WFDB no legible",
        detalle: e instanceof Error ? e.message : String(e),
      });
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
      espiculas: hayEspiculas(e.senal, e.fs, e.picos),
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
          <span className="ml-auto flex shrink-0 items-center gap-2">
            <span className="hidden items-center gap-1.5 rounded-md border border-neutral-200 px-2 py-1 text-[10px] font-medium text-neutral-600 sm:flex">
              <Waves className="h-3 w-3 text-neutral-500" aria-hidden="true" />
              WFDB
              {estado
                ? ` · ${fmt(estado.fs, 0)} Hz · ${fmt(duracion, 1)} s`
                : " · 500 Hz · 10 s"}
            </span>
            <span
              className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-teal-400 to-emerald-300 text-[10px] font-bold text-white"
              aria-hidden="true"
            >
              P
            </span>
            <ChevronDown className="hidden h-3 w-3 text-neutral-400 sm:block" aria-hidden="true" />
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
          <div className="relative min-w-0 flex-1 bg-[#F7F8FB] bg-dots-dark">
            {error ? (
              /* pantalla de error explícita: archivo corrupto/inválido,
                 frecuencia incompatible o sin picos R detectables */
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
                  {/* encabezado de la vista */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-[17px] font-semibold tracking-tight text-neutral-900">
                      Cargar registro
                    </h3>
                    <span className="rounded border border-pink-300 bg-pink-50 px-1.5 py-px text-[9px] font-bold tracking-[0.08em] text-pink-600">
                      WFDB
                    </span>
                  </div>
                  <p className="mt-1.5 max-w-[62ch] text-[12px] leading-snug text-neutral-500">
                    Un caso de demostración o su propio registro{" "}
                    <code className="rounded bg-white px-1 text-neutral-600 ring-1 ring-neutral-200">
                      .hea + .dat
                    </code>{" "}
                    del corpus ZZU pECG. El análisis ocurre íntegramente en este navegador.
                  </p>

                  <div className="mt-5 grid items-stretch gap-4 lg:grid-cols-[1.35fr_1fr]">
                    {/* casos de demostración: tira de ritmo real por caso */}
                    <section className="flex flex-col overflow-hidden rounded-xl border border-neutral-200/80 bg-white shadow-sm">
                      <header className="flex items-baseline justify-between border-b border-neutral-100 px-4 py-2.5">
                        <p className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                          Casos de demostración
                        </p>
                        <p className="font-mono text-[9px] text-neutral-400">10 s @ 500 Hz</p>
                      </header>
                      <div
                        className="flex flex-1 flex-col justify-center p-1.5"
                        role="group"
                        aria-label="Casos de demostración"
                      >
                        {demosFiltradas.length ? (
                          <div className="grid gap-2 p-2 sm:grid-cols-2">
                            {demosFiltradas.map((d) => {
                              const cargado = demoCargado === d.id;
                              return (
                                <button
                                  key={d.id}
                                  type="button"
                                  onClick={() => cargarDemo(d.id)}
                                  aria-pressed={cargado}
                                  className={`tarjeta-ecg group flex flex-col gap-2 p-2 text-left transition-all focus-visible:outline-2 focus-visible:outline-sem-senal hover:-translate-y-0.5 hover:border-sem-senal hover:shadow-md ${
                                    cargado
                                      ? "border-sem-normal ring-1 ring-sem-normal"
                                      : ""
                                  }`}
                                >
                                  <TiraRitmo
                                    tipo={d.id}
                                    className={`h-14 w-full rounded-md border border-neutral-100 bg-neutral-50/70 p-1 ${d.tinta}`}
                                  />
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <span className="min-w-0 flex-1">
                                      <span className="block truncate text-[13px] font-semibold text-neutral-800">
                                        {d.nombre}
                                      </span>
                                      <span className="block truncate text-[11px] text-neutral-400">
                                        {d.descripcion}
                                      </span>
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1">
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
                                        <ChevronRight
                                          className="h-3.5 w-3.5 shrink-0 text-neutral-300 transition-colors group-hover:text-sem-senal"
                                          aria-hidden="true"
                                        />
                                      )}
                                    </span>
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
                      </div>
                    </section>

                    {/* carga de archivos propios */}
                    <section className="flex flex-col gap-3">
                      <div
                        className={`flex flex-1 flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
                          arrastrando
                            ? "border-brand bg-brand/5"
                            : "border-neutral-200 bg-white shadow-sm"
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
                          className={`mb-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-brand/10 text-brand transition-transform ${
                            arrastrando ? "scale-110 bg-brand/15" : ""
                          }`}
                          aria-hidden="true"
                        >
                          <UploadCloud className="h-5 w-5" />
                        </span>
                        <p className="text-[13px] font-medium text-neutral-700">
                          Arrastre el registro aquí
                        </p>
                        <p className="mt-1 text-[11.5px] text-neutral-500">
                          o{" "}
                          <button
                            type="button"
                            className="font-semibold text-brand underline underline-offset-2 hover:text-brand-deep"
                            onClick={() => inputArchivoRef.current?.click()}
                          >
                            seleccione los archivos
                          </button>{" "}
                          desde su equipo
                        </p>
                        <p className="mt-3 flex items-center gap-1.5 text-[10.5px] text-neutral-400">
                          <code className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-neutral-600">
                            .hea
                          </code>
                          <span aria-hidden="true">+</span>
                          <code className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-neutral-600">
                            .dat
                          </code>
                          <span className="ml-1">· sin CSV</span>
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

                      {/* resumen del formato esperado */}
                      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-neutral-200/60 bg-white/60 px-4 py-3 text-[10.5px] leading-snug">
                        <dt className="font-medium text-neutral-500">Encabezado</dt>
                        <dd className="text-neutral-400">
                          <code className="rounded bg-neutral-100 px-1 text-neutral-600">.hea</code>{" "}
                          define las señales y la frecuencia de muestreo
                        </dd>
                        <dt className="font-medium text-neutral-500">Muestras</dt>
                        <dd className="text-neutral-400">
                          <code className="rounded bg-neutral-100 px-1 text-neutral-600">.dat</code>{" "}
                          con los valores digitalizados
                        </dd>
                        <dt className="font-medium text-neutral-500">Derivación</dt>
                        <dd className="text-neutral-400">
                          II del registro, o la primera disponible
                        </dd>
                      </dl>
                      <p className="px-1 text-[9.5px] leading-snug text-neutral-400">
                        WFDB es el estándar de registros de PhysioNet que usa el corpus ZZU pECG.
                      </p>

                      <div className="md:hidden">
                        <p className="mb-1 px-1 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                          Paciente · edad
                        </p>
                        {selectorEdad("edad-movil")}
                      </div>
                    </section>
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
              <div className="h-full overflow-y-auto px-3 py-4 pb-10 sm:px-4 sm:py-5">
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
          <span className="ml-auto hidden items-center gap-1 sm:flex">
            <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden="true" />
            {resultado
              ? "Analizado en el navegador"
              : estado
                ? "Señal procesada en el navegador"
                : "WFDB · 500 Hz · 10 s"}
          </span>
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
