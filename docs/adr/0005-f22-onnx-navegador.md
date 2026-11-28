# ADR 0005 — modelo F22 en el navegador vía ONNX (portal web)

- Estado: propuesto
- Fecha: 2026-11-27

## Contexto

El portal (`web/`) clasifica con un heurístico didáctico; la regla 7 de
`AGENTS.md` fija que su salida «no se presenta nunca como el modelo F22». El
reporte muestra probabilidades del heurístico y el propio disclaimer lo dice.
La propuesta de mejora de la vista «Reporte» pide conectar el reporte al
modelo real (F22, ResNet-1D) manteniendo el «100 % local» del footer.

Restricciones vigentes:

- El bundle `contrib/carlos/f22_seed14/` está congelado: `manifest.json` fija
  nombre, tamaño y SHA-256 de los checkpoints del Release `f22-seed14-v1`; los
  pesos nunca van al historial de git y no hay checkpoints locales (se
  descargan del Release con `descargar_modelo.py`).
- F23 (ADR 0004) añadirá un especialista VT binario; esta propuesta cubre solo
  la cascada F22, no el especialista.
- El corpus tiene registros de 9 derivaciones (menores de 7 años, RF-05) y el
  modelo espera 12.

## Decisión (propuesta)

Ejecutar F22 como inferencia local en el navegador, sin backend:

1. **Exportación versionada**: script `ops/scripts/exportar_f22_onnx.py` que
   descarga el checkpoint del Release (validando SHA-256 contra
   `manifest.json`), exporta a ONNX con opset fijado y registra en el
   manifiesto del bundle el par `(checkpoint → onnx, SHA-256 del .onnx)`. El
   `.onnx` se publica en `web/public/modelos/` (excluido de git por
   `.gitignore`; el historial solo guarda su hash).
2. **Runtime**: `onnxruntime-web` con backend WASM (WebGPU opcional) dentro de
   un Web Worker; lectura del registro por chunks para no bloquear la UI.
3. **Inferencia por registro**: el mismo protocolo de ventanas de 10 s del
   pipeline: N ventanas → probabilidad promedio (voto por registro, RF-05);
   los registros de 9 derivaciones se rellenan con ceros en las derivaciones
   faltantes y el reporte lo notifica.
4. **UI honesta**: badge «modelo cargado · versión · Brier» en el header del
   reporte; si el modelo no carga, fallback explícito (no silencioso) al
   clasificador heurístico con el disclaimer actual. Metadatos de inferencia
   visibles: nº de ventanas, voto por registro, hash SHA-256 del tramo
   (ya implementado en el portal).
5. **Intervalos de confianza**: con el modelo real cargado, IC95 por clase por
   bootstrap de la batería F18 (el heurístico no tiene batería de calibración,
   así que mientras el F22 no cargue se muestra el margen top1−top2).
6. **Contrato**: se actualiza la regla 7 de `AGENTS.md` para permitir la
   salida F22 en el portal cuando el modelo está cargado, manteniendo el aviso
   de uso académico/no certificado y el fallback heurístico rotulado.

## Consecuencias

- Nueva dependencia `onnxruntime-web` y assets WASM servidos desde `public/`
  (varios MB: primera carga más lenta; evaluar caché de Service Worker).
- El `.onnx` debe validar contra el Release cada vez que se regenere; cualquier
  cambio de arquitectura exige versionar el bundle (regla 6 vigente).
- Paridad numérica exigida: el export debe pasar una prueba de paridad ONNX vs
  PyTorch sobre ventanas de muestra antes de publicar el asset.
- La calibración del Brier mostrado en el badge viene de `results/dl/` (F18);
  si cambia el modelo, cambia el Brier comprometido o el badge no se muestra.
- El heurístico queda como fallback y como herramienta didáctica; ambos motores
  coexisten con rótulos distintos en la UI.

## Reversión

Quitar el runtime ONNX, el worker y el badge; el portal vuelve al heurístico
completo (que permanece intacto como ruta por defecto).
