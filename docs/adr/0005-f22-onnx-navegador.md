# ADR 0005 — modelo F22 en el navegador vía ONNX (portal web)

- Estado: aceptada e implementada (2026-11-28, hito F24)
- Fecha: 2026-11-27

## Implementación (2026-11-28)

- Exportación: `ops/scripts/exportar_f22_onnx.py` — valida SHA-256 de los
  checkpoints del Release, exporta con opset 17 en forma espacial 2-D
  `[1,12,1,5000]` (compatible WASM), verifica paridad ONNX vs PyTorch sobre
  34 ventanas reales de validación (desvío máx 6,3e-07, 34/34 decisiones
  iguales), escribe `web/public/modelos/*.onnx` + `f22_onnx.json` y
  `contrib/carlos/f22_seed14/manifest_onnx.json`, y copia las variantes WASM
  de onnxruntime-web a `web/public/modelos/ort/`. Los pesos no van a git.
- Runtime: `onnxruntime-web` (WASM, 1 hilo) importado dinámicamente;
  inferencia en el hilo principal (ventana única de 10 s ≈ instantánea);
  fallback explícito al heurístico si el modelo no carga.
- Features HF portadas 1:1 de `pacing.py` a TypeScript con paridad exacta
  contra scipy (peor Δ 4,2e-17 sobre ventanas reales; estados iniciales
  `sosfilt_zi` y extensión impar idénticos).
- UI honesta: badge «Modelo F22 (cascada real · 100 % local) ·
  f22-seed14-v1 · Brier 0.0893 (test F24) · T 1.503»; el fallback muestra el
  rótulo «Motor heurístico (demo) · no es F22». Reportes PDF/JSON declaran
  el motor usado. Brier del badge = evaluación única en test (F24).
- Verificación en navegador: registro real ZZU `P05281_E01` (paciente Paced
  de validación) → **Paced 94,2 %** vía gate F20; demo sintética funciona
  con rótulo correcto. Despliegue local: tras `bun run build` + export,
  sincronizar `web/public/modelos` en `web/.next/standalone/public/` (el
  standalone sirve la copia del build).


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
