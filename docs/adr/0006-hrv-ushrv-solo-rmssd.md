# ADR 0006 — HRV ultra-short-term (USHRV): reportar solo RMSSD en el portal

- Estado: aceptado
- Fecha: 2026-11-28

## Contexto

El portal (`web/`) reporta SDNN, RMSSD y pNN50 sobre la ventana de análisis de
10 s, con un aviso INFO (`hrv-ventana-corta`, `web/src/lib/ecg/signal.ts`)
que ya declaraba que no es HRV clínica válida (los estándares Task Force
ESC/NASPE 1996 exigen ≥5 min de señal continua).

Los tres índices no son igual de fiables en tramos ultra-cortos:

| Índice | Comportamiento con ~8–15 intervalos RR (10 s) |
|---|---|
| RMSSD | El más robusto; literatura de HRV ultra-corta lo considera aproximable desde ~30 s con error creciente |
| SDNN | Sesgado por la longitud de la ventana (depende explícitamente de la duración del registro) |
| pNN50 | Granularidad de 10 % por latido; un solo diferencial ≥50 ms la mueve 10 puntos |

El corpus ZZU pECG tiene el 92,9 % de los registros entre 20 y 40 s
(`docs/metodologia_zzu_pecg.md`), por lo que el estándar de ≥5 min es
inaplicable en este proyecto. Reportar SDNN y pNN50 con dos decimales de
precisión aparente invita a comparaciones que el dato no sostiene.

Alcance de este ADR: **solo superficies de reporte** del portal web (panel de
resultados, medidas en línea, JSON exportado, PDF y resumen plano). No cambia
el modelo DL (la señal cruda es su entrada) ni el pipeline clásico
(`src/ecg_pipeline/features.py`), donde `rr_sdnn_s`/`rr_pnn50` son *features*
internas del RF y no reporte — modificarlas alteraría resultados ya
documentados (techo F1 macro 0,518) sin beneficio de reporte.

## Decisión

1. El reporte del portal expone **únicamente RMSSD**, rotulado
   «RMSSD (USHRV)» y con tooltip/nota que declara que es una aproximación
   ultra-short-term de la ventana de 10 s, no HRV clínica.
2. **SDNN y pNN50 se omiten** de toda superficie de reporte: panel,
   medidas en línea del analizador, fila del PDF, línea del resumen plano
   (telemedicina) y esquema JSON exportado.
3. El esquema JSON `ecg-portal.analisis` sube a `versionEsquema: 2`;
   `medidas.sdnnMs` y `medidas.pnn50Pct` se eliminan y `medidas.rmssdMs`
   pasa a `medidas.rmssdUshrvMs`.
4. El aviso `hrv-ventana-corta` en el motor se reformula para explicar la
   omisión: la variabilidad es referencia cualitativa del tramo y SDNN/pNN50
   se omiten por no ser fiables en tramos ultra-cortos.
5. El cálculo interno de `sdnn`/`pnn50` en
   `web/src/lib/ecg/signal.ts` se conserva: `ContextoClasificacion` sigue
   computándolos (no se reportan) para no romper la auditoría del pipeline y
   permitir futuro umbral de supresión por `n` de RR.

## Consecuencias

- El reporte pierde dos columnas: cualquier consumidor externo del JSON v1
  que lea `sdnnMs`/`pnn50Pct` debe migrar a v2 (campo renombrado, dos
  eliminados).
- Si el portal llega a aceptar tramos ≥5 min con SQI sostenido, este ADR se
  revisa: RMSSD pasaría de «aproximación USHRV» a HRV de corto plazo y
  podrían reintroducirse SDNN/pNN50 con base estándar.
- Un cambio futuro a esta política de reporte exige ADR nuevo (regla viva:
  «cambios de diseño = ADR nuevo»).

## Reversión

Restaurar las tarjetas/filas SDNN y pNN50, el texto previo del aviso
`hrv-ventana-corta`, los campos del esquema JSON (v1) y los rótulos sin
«USHRV». El cálculo interno nunca se eliminó, así que la reversión es solo de
superficies de reporte y versionado de esquema.
