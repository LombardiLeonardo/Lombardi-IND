// Uso: npm run crear-usuario <comercio> <usuario>
// La contraseña se toma de PANEL_PASSWORD; si no está, se genera una al azar y se muestra una sola vez.
// Si el usuario ya existe, le cambia la contraseña y cierra sus sesiones abiertas.
import { existsSync } from "node:fs";
import { loadSeedTenants } from "../config/tenants.js";
import { Store } from "../db.js";
import { MIN_PASSWORD, hashPassword, randomPassword } from "./auth.js";

if (existsSync(".env")) process.loadEnvFile(".env"); // para usar el mismo DB_FILE que el servidor

const [tenantId, rawUser] = process.argv.slice(2);
const username = rawUser?.trim().toLowerCase();
if (!tenantId || !username || !/^[a-z0-9._-]{3,40}$/.test(username)) {
  console.error("Uso: npm run crear-usuario <comercio> <usuario>\nEl usuario: de 3 a 40 letras minúsculas, números, punto, guion o guion bajo.");
  process.exit(1);
}

const store = new Store(process.env.DB_FILE ?? "data/bot.db");
for (const t of loadSeedTenants()) store.seedTenant(t);
if (!store.getTenant(tenantId)) {
  console.error(`No existe el comercio "${tenantId}". Comercios: ${store.listTenants().map((t) => t.id).join(", ")}`);
  process.exit(1);
}

const given = process.env.PANEL_PASSWORD;
if (given !== undefined && given.length < MIN_PASSWORD) {
  console.error(`La contraseña tiene que tener al menos ${MIN_PASSWORD} caracteres.`);
  process.exit(1);
}
const password = given ?? randomPassword();
const existed = !!store.getPanelUser(username);
store.setPanelUser(tenantId, username, await hashPassword(password));
store.close();

console.log(`${existed ? "Contraseña cambiada" : "Usuario creado"}: ${username} (comercio ${tenantId})`);
if (!given) console.log(`Contraseña: ${password}\nGuardala ahora, no se vuelve a mostrar.`);
