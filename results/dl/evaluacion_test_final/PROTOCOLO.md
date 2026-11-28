# Protocolo — Evaluación final única en test (F22 seed 14)

**Fecha de autorización:** 2026-11-28 · **Rama:** `evaluacion-test-final` ·
**Script:** `scripts/evaluar_test_final.py`

## Decisión del equipo

Ante el cierre del proyecto (30-nov-2026) y con el objetivo 5 del alcance v2.0
(validación única en test) aún sin ejecutar, el equipo autorizó la evaluación
final del candidato congelado **F22 seed 14** (release `f22-seed14-v1`,
checkpoints verificados por SHA-256 contra `manifest.json`). Alternativas
evaluadas y descartadas para esta ventana: reentrenamiento con datos
sintéticos (F18/F21 ya midieron su efecto: Paced 0,0000 en 3 semillas y
degradación de VT) y campaña Optuna en Colab free (fuera de presupuesto de
tiempo; quedó documentada como trabajo futuro).

## Protocolo (D6 del plan DL)

1. **Congelación previa a la consulta de test:**
   - Regla de composición de la distribución 5-clases, definida a priori: la
     distribución final de cada ventana es la del especialista que toma la
     decisión en la cascada (gate Paced F20 cuando el gate se aplica; red
     morfológica en caso contrario) — semántica de
     `inference.combine_predictions` del bundle.
   - Temperature scaling ajustado por NLL **sobre validación** (5.646
     ventanas del split activo F20) y congelado en `temperature.json`.
2. **Preflight de reproducción:** la cascada debe reproducir sobre val las
   métricas publicadas del candidato (model card: macro 0,6125; Sinusal
   0,6215; SVT 0,5385; VT 0,4857; Paced 0,7368; Otro 0,6800) con tolerancia
   ±0,005. Si falla, el script aborta (exit ≠ 0) y el test **no** se consulta.
3. **Consulta única:** inferencia sobre las 5.571 ventanas test (1.115
   pacientes), una sola vez, con la configuración congelada.
4. **Batería §8.2:** Se/Sp/F1 por clase y macro a nivel ventana; voto
   mayoritario por registro; matrices de confusión (ventana y registro);
   Brier multiclase; IC bootstrap por clusters de registro (1.000
   remuestreos, semilla 42, mismo esquema de
   `results/fase2_pipeline/experimento_corpus/`); curvas de confiabilidad.
5. **KPI** (`kpi.json`): mismos tres flags del experimento clásico —
   `se_sp` (macro Se y Sp ≥ 0,85), `f1_por_clase` (F1 ≥ 0,80 en Sinusal y SVT
   según la enmienda aprobada por el experto; VT y Paced son detectores
   binarios de caso de estudio), `brier` (< 0,2). **Los resultados se
   comprometen tal cual, sin ajuste posterior** (convención 2 del repo).

## Semántica de entrada (idéntica al entrenamiento F15/F20/F22)

- Morfología: ZZU crudo → cadena F6 sobre el registro completo → ventana
  10 s → cuantización int16 1 µV/LSB → z-score por derivación (estadísticos
  train) → derivaciones ausentes en cero.
- Rama HF: ventanas desde el ECG crudo sin filtrar → 8 variables
  (`extraer_features_hf`) → log1p → z-score (split activo) → recorte ±8.

## Resultado de la reproducción en val

Corrida completa del 2026-11-28 (5.646 ventanas, 1.347 registros, split
activo F20). La cascada reproduce las métricas publicadas del candidato con
desvíos ≤ 0,0003 (redondeo de la fuente) → preflight VERDE:

| Métrica | Publicada | Reproducida |
|---|---:|---:|
| F1 macro | 0,6125 | 0,61258 |
| F1 Sinusal | 0,6215 | 0,62178 |
| F1 SVT | 0,5385 | 0,53846 |
| F1 VT | 0,4857 | 0,48571 |
| F1 Paced | 0,7368 | 0,73684 |
| F1 Otro | 0,6800 | 0,68010 |

Temperature scaling ajustado por NLL en val: **T = 1,5031** (congelado en
`temperature.json` junto con la regla de composición antes de consultar test).
Evidencia completa: `reproduccion_val.json`, `predicciones_val.csv`.

## Resultado de test

Consulta única ejecutada el 2026-11-28 (5.571 ventanas, 1.337 registros), con
T = 1,5031 y la regla de composición congeladas de antemano. **Los tres flags
del kpi.json: `se_sp` ROJO, `f1_por_clase` ROJO, `brier` VERDE.**

| Métrica (ventana) | Test | Val (referencia) |
|---|---:|---:|
| F1 macro | 0,5098 | 0,6125 |
| F1 Sinusal | 0,6222 | 0,6218 |
| F1 SVT | 0,5053 | 0,5385 |
| F1 VT | 0,7417 | 0,4857 |
| F1 Paced | 0,0000 | 0,7368 |
| F1 Otro | 0,6798 | 0,6801 |
| Brier multiclase | 0,0893 | — |
| IC 95 % F1 macro (bootstrap por registro) | [0,4564; 0,6514] | — |

Lecturas principales (detalle en `docs/resultados_dl_f24_test_final.md`):

- El gap val→test de macro (−0,103) se concentra en la caída de Paced: el
  gate HF **no activó en ninguna ventana del paciente Paced de test**
  (P11380; Se 0,000, probabilidad gate máxima 0,0014 — las 10 ventanas
  terminaron en SVT). En todo el test el gate se activó en 1 ventana de
  5.571 (una VT real, protegida por la prioridad VT). La ganancia F20,
  medida sobre un único paciente de val, no transfirió al paciente no visto.
- VT generaliza mejor en test que en val (F1 0,742 vs 0,486).
- La calibración con la distribución compuesta y T = 1,5031 cumple el KPI
  del acta (Brier 0,089 < 0,2) — sustenta el reposicionamiento como
  screening con certeza calibrada (opción c del gate F19).
