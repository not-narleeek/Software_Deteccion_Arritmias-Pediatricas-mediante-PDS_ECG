# Model card — F22 seed 14

## Identificación

- Versión: `f22-seed14-v1`.
- Población de desarrollo: corpus pediátrico ZZU pECG.
- Entrada: ventana de 10 segundos, 500 Hz, hasta 12 derivaciones, expresada en
  milivoltios.
- Salida: Sinusal, SVT, VT, Paced u Otro.

F22 combina un clasificador morfológico con el especialista F20 para Paced. El
gate Paced solo reemplaza la salida morfológica cuando F20 predice Paced; una
predicción morfológica VT tiene prioridad y queda protegida.

## Resultado de selección

| Métrica de validación | F22 seed 14 |
| --- | ---: |
| F1 macro | 0,6125 |
| F1 Sinusal | 0,6215 |
| F1 SVT | 0,5385 |
| F1 VT | 0,4857 |
| F1 Paced | 0,7368 |
| F1 Otro | 0,6800 |

El candidato superó el gate interno definido para la entrega. Las métricas
corresponden a validación (split activo F20, 5.646 ventanas).

## Evaluación final en test (F24, 28-nov-2026)

Consulta única sobre la partición test ZZU (5.571 ventanas, 1.337
registros), con regla de composición 5-clases y temperature scaling
(T = 1,5031, ajustado en val) congelados de antemano. Evidencia completa:
`results/dl/evaluacion_test_final/`.

| Métrica (ventana) | Test | Val |
| --- | ---: | ---: |
| F1 macro | 0,5098 | 0,6125 |
| F1 Sinusal | 0,6222 | 0,6218 |
| F1 SVT | 0,5053 | 0,5385 |
| F1 VT | 0,7417 | 0,4857 |
| F1 Paced | 0,0000 | 0,7368 |
| F1 Otro | 0,6798 | 0,6801 |
| Brier multiclase | 0,0893 | — |

KPI del acta enmendada: `brier` VERDE; `se_sp` y `f1_por_clase` ROJOS. El
gate Paced no activó en el paciente Paced de test (P11380): la ganancia de
validación (un único paciente, P05281) no transfirió. Reporte de decisión:
soporte de screening académico con certeza calibrada; detalle en
`docs/resultados_dl_f24_test_final.md`.

## Limitaciones

- No es un dispositivo médico ni reemplaza la interpretación de un profesional.
- El número de pacientes Paced y VT es reducido (ZZU: 22 estudios Paced,
  92 VT); el gate Paced demostró no transferir al paciente Paced no visto.
- La estabilidad multisemilla no se logró (F23: 1/3 semillas VERDE); la
  entrega queda fijada a seed 14.
- `confidence` es la probabilidad del especialista que tomó la decisión,
  escalada con T = 1,5031; no debe interpretarse como certeza clínica
  prospectiva.
- Señales con unidades, orden de derivaciones o frecuencia incorrectos producen
  resultados no comparables con la validación.

Uso permitido: investigación, docencia y demostración retrospectiva.
