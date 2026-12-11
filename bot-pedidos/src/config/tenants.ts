import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { TenantSchema, type Tenant } from "../core/types.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "tenants");

/** Lee y valida los JSON de comercios (datos iniciales). Falla al arrancar si alguno está mal armado. */
export function loadSeedTenants(): Tenant[] {
  const tenants = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const parsed = TenantSchema.safeParse(JSON.parse(readFileSync(join(dir, f), "utf8")));
      if (!parsed.success) throw new Error(`Config inválida en ${f}: ${parsed.error.message}`);
      return parsed.data;
    });

  const ids = new Set<string>();
  const phones = new Set<string>();
  for (const t of tenants) {
    if (ids.has(t.id)) throw new Error(`id de comercio repetido: ${t.id}`);
    if (phones.has(t.phoneNumberId)) throw new Error(`phoneNumberId repetido: ${t.phoneNumberId}`);
    ids.add(t.id);
    phones.add(t.phoneNumberId);
    const productIds = new Set(t.products.map((p) => p.id));
    if (productIds.size !== t.products.length) throw new Error(`${t.id}: hay productos con id repetido`);
  }
  return tenants;
}
