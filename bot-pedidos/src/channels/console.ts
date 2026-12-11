import { createInterface } from "node:readline/promises";
import { loadSeedTenants } from "../config/tenants.js";
import { Store } from "../db.js";
import { processIncoming } from "../bot.js";

/** Simulador: chateás con el bot desde la terminal, sin Meta ni internet. */
const tenantId = process.argv[2] ?? "demo";
const store = new Store(":memory:");
for (const t of loadSeedTenants()) store.seedTenant(t);
const tenant = store.getTenant(tenantId);
if (!tenant) {
  console.error(`No existe el comercio "${tenantId}".`);
  process.exit(1);
}
const customer = "5491122223333";
const send = async (to: string, text: string) => {
  const who = to === customer ? "🤖 Bot" : "🔔 Dueño";
  console.log(`\n${who}:\n${text}`);
};

console.log(`Simulador de ${tenant.name}. Escribí tus mensajes (Ctrl+C para salir).`);
const rl = createInterface({ input: process.stdin, output: process.stdout });
for await (const line of rl) {
  if (line.trim()) await processIncoming(store, send, tenant, customer, line);
}
