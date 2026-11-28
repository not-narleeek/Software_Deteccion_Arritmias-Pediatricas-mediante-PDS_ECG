/**
 * Abre el navegador del sistema en la web de presentación del portal
 * (la ruta `/`) una vez que el servidor local responde en su puerto.
 *
 * Uso: bun scripts/abrir-navegador.mjs [puerto]
 *   - Puerto: primer argumento; si falta, variable de entorno PORT;
 *     por defecto 3000 (el puerto del portal).
 *
 * Lo invocan los scripts `dev` y `start` de package.json en segundo
 * plano, junto al arranque del servidor. Nunca interrumpe ni demora
 * el servidor: si el puerto no responde a tiempo o no hay navegador
 * disponible, solo lo informa por stdout y termina con código 0.
 */
import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";

const puerto = Number(process.argv[2] ?? process.env.PORT ?? 3000);
const url = `http://localhost:${puerto}`;
const INTERVALO_MS = 500;
const INTENTOS = 180; // 180 × 500 ms = 90 s máximo de espera

const dormir = (ms) => new Promise((resuelto) => setTimeout(resuelto, ms));

/** Resuelve si el puerto ya acepta conexiones TCP en localhost. */
function puertoListo() {
  return new Promise((resuelto) => {
    const socket = createConnection({ host: "127.0.0.1", port: puerto });
    socket.once("connect", () => {
      socket.destroy();
      resuelto(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resuelto(false);
    });
  });
}

/** Abre la URL con el navegador por defecto del sistema operativo. */
function abrirNavegador() {
  const comando =
    process.platform === "darwin"
      ? { cmd: "open", args: [url] }
      : process.platform === "win32"
        ? { cmd: "cmd", args: ["/c", "start", "", url] }
        : { cmd: "xdg-open", args: [url] };
  // Sincrónico para detectar de inmediato la falta de navegador;
  // estos comandos delegan la apertura y retornan al instante.
  const res = spawnSync(comando.cmd, comando.args, {
    stdio: "ignore",
    timeout: 10_000,
  });
  if (res.error || res.status !== 0) {
    console.log(
      `No se pudo abrir el navegador automáticamente; abra ${url} manualmente.`,
    );
  }
}

console.log(`Esperando el servidor en ${url} para abrir la web de presentación…`);

for (let intento = 0; intento < INTENTOS; intento += 1) {
  if (process.ppid === 1) process.exit(0); // huérfano: el servidor terminó
  if (await puertoListo()) {
    abrirNavegador();
    console.log(`Navegador abierto en ${url} (web de presentación).`);
    process.exit(0);
  }
  await dormir(INTERVALO_MS);
}

console.log(
  `El servidor no respondió en ${INTENTOS * INTERVALO_MS / 1000} s; abra ${url} manualmente.`,
);
