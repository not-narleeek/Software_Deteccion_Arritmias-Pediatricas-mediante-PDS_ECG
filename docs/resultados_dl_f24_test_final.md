# Resultados DL F24 — evaluación final única en test (F22 seed 14)

**Fecha:** 28-nov-2026 · **Rama:** `evaluacion-test-final` · **Autorización:**
equipo, 2026-11-28. Cierra el objetivo 5 del alcance v2.0: el conjunto test
ZZU se consulta **una única vez**, tras congelar la configuración de
evaluación (protocolo completo, preflight y semántica de entrada:
`results/dl/evaluacion_test_final/PROTOCOLO.md`).

## Configuración congelada antes de la consulta

- Modelo: candidato de entrega **F22 seed 14** (release `f22-seed14-v1`,
  checkpoints verificados por SHA-256).
- Regla de composición 5-clases definida a priori: distribución final =
  la del especialista decidor de la cascada (gate F20 si se aplica;
  morfología en caso contrario).
- Temperature scaling ajustado por NLL sobre las 5.646 ventanas de val del
  split activo F20: **T = 1,5031** (`temperature.json`, `congelado: true`).
- Preflight de reproducción: la cascada reprodujo en val las métricas
  publicadas con desvío ≤ 0,0003 (macro 0,61258 vs 0,6125) — sin ese paso el
  test no se ejecuta (exit ≠ 0).

## Resultado en test (5.571 ventanas · 1.337 registros · nivel ventana)

| Clase | Se | Sp | F1 | Soporte |
|---|---:|---:|---:|---:|
| Sinusal | 0,5058 | 0,8583 | 0,6222 | 3.017 |
| SVT | 0,5625 | 0,9844 | 0,5053 | 128 |
| VT | 0,7467 | 0,9964 | 0,7417 | 75 |
| Paced | 0,0000 | 0,9998 | 0,0000 | 10 |
| Otro | 0,8407 | 0,5415 | 0,6798 | 2.341 |
| **Macro** | **0,5311** | **0,8761** | **0,5098** | 5.571 |

- Brier multiclase (con T): **0,0893**.
- IC 95 % del F1 macro (bootstrap por registro, 1.000 remuestreos, semilla
  42): **[0,4564; 0,6514]**.
- Voto mayoritario por registro (macro): Se 0,5335 · Sp 0,8786 · F1 0,5059.

## KPI (kpi.json, mismo esquema de `experimento_corpus`)

| Flag | Resultado | Criterio |
|---|---|---|
| `se_sp` | **ROJO** | macro Se 0,531 < 0,85 (Sp 0,876 ≥ 0,85) |
| `f1_por_clase` | **ROJO** | F1 Sinusal 0,622 < 0,80; SVT 0,505 < 0,80 (enmienda: exigible solo a Sinusal y SVT) |
| `brier` | **VERDE** | 0,0893 < 0,2 con temperature scaling |

## Lecturas

1. **Gap val→test de macro: −0,103** (0,6125 → 0,5098), concentrado en
   Paced. El gate HF no activó en ninguna ventana del paciente Paced de test
   (P11380; probabilidad gate máxima 0,0014; las 10 ventanas terminaron en
   SVT). En todo el test el gate se activó 1 vez en 5.571 ventanas (una VT
   real, protegida por la prioridad VT). La ganancia F20 (Paced 0,7368 en
   val) estaba medida sobre un único paciente (P05281) y **no transfirió al
   paciente no visto** — consistente con la auditoría F18: el corpus tiene
   solo 22 estudios Paced y parte de sus etiquetas son dudosas (P05649 sin
   evidencia HF de estimulación).
2. **VT generaliza mejor en test que en val** (F1 0,742 vs 0,486; Se 0,747,
   Sp 0,996). Es la mejor noticia del modelo: el detector de la arritmia más
   grave sostiene alta especificidad fuera de desarrollo.
3. **La calibración cumple el KPI del acta** (Brier 0,089 < 0,2) con la
   distribución compuesta y T ajustada en val — sustenta el reposicionamiento
   como **screening con certeza calibrada** (opción c del gate F19) y el
   badge de confiabilidad del portal (ADR 0005).
4. Sinusal degrada por confusión Sinusal→Otro (1.444 ventanas), la frontera
   estructural ya documentada en F14 (SVT/EAT↔sinuso-taquicardia y ritmos
   heterogéneos en 'Otro').
5. F1 macro de test (0,510, IC [0,456; 0,651]) es comparable al techo
   clásico histórico (RF 0,518 en F14, protocolo distinto: GroupKFold-5 vs
   partición fija) — el DL no supera al clásico en test, solo en val.

## Decisión y trabajo futuro

- El candidato de entrega queda F22 seed 14 con sus métricas de **test**
  comprometidas; no se itera sobre test (protocolo D6, convención 2).
- Para el FPS: reportar el sistema como soporte de screening retrospectivo
  con certeza calibrada (Brier VERDE), limitaciones explícitas (Paced sin
  transferencia, desbalance severo, corpus ZZU-only).
- Trabajo futuro documentado (no ejecutado por ventana de tiempo):
  reentrenamiento con ampliación de datos reales (más estudios Paced/VT;
  preentrenamiento externo + fine-tuning ZZU como en F19/F20) y la
  exploración sintética descartada para esta entrega (F18/F21 ya midieron su
  efecto negativo/neutral; ver conversación de planificación 2026-11-28).

## Evidencia

`results/dl/evaluacion_test_final/`: `PROTOCOLO.md`, `kpi.json`,
`metricas_test.json`, `temperature.json`, `reproduccion_val.json`,
`predicciones_val.csv`, `predicciones_test.csv`, `matriz_confusion_ventanas.csv`,
`matriz_confusion_registros.csv`, `voto_registros.csv`, `confiabilidad.png`.
Script: `scripts/evaluar_test_final.py` (inferencia CPU con el bundle;
`uv run --with torch --with wfdb --with matplotlib`).
