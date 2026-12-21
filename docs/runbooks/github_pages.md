# Publicar el portal

El administrador debe seleccionar GitHub Actions en Settings → Pages. Integrar la rama en main dispara el workflow `Publicar portal ECG`, que instala dependencias con Bun, compila `web/out` y lo publica. Revisar el resultado en Actions.

Para validar localmente, ejecutar `bun install --frozen-lockfile` y `bun run build` desde `web/`. Sin los ONNX verificados de ADR 0005, la interfaz usa el motor heurístico académico explícito.
