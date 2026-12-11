import { existsSync } from "node:fs";
import { loadSeedTenants } from "./config/tenants.js";
import { Store } from "./db.js";
import { createApp } from "./app.js";

// Lee .env si existe (Node 22 lo trae incorporado, sin dependencias).
if (existsSync(".env")) process.loadEnvFile(".env");

const PORT = Number(process.env.PORT ?? 3000);
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const APP_SECRET = process.env.APP_SECRET;
if (!VERIFY_TOKEN || !APP_SECRET) {
  console.error("Faltan VERIFY_TOKEN y/o APP_SECRET en el entorno (ver .env.example).");
  process.exit(1);
}

const store = new Store(process.env.DB_FILE ?? "data/bot.db");
// Los JSON solo cargan comercios nuevos; lo que se edite después vive en la base.
for (const t of loadSeedTenants()) if (store.seedTenant(t)) console.log(`Comercio cargado: ${t.id}`);

const app = createApp(store, {
  verifyToken: VERIFY_TOKEN,
  appSecret: APP_SECRET,
  // En producción el panel va por HTTPS: la cookie de sesión no viaja por HTTP.
  panel: { secureCookie: process.env.NODE_ENV === "production" },
});

setInterval(() => store.purge(), 6 * 60 * 60 * 1000).unref();

app.listen(PORT, () => console.log(`Bot escuchando en :${PORT} con ${store.listTenants().length} comercio(s). Panel en /panel`));
