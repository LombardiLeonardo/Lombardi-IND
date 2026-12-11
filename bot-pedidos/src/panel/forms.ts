import { DAYS, TenantSchema, type Day, type Product, type Tenant } from "../core/types.js";

/** Lo que viene de un formulario urlencoded. */
export type Body = Record<string, unknown>;
const str = (b: Body, k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
const checked = (b: Body, k: string) => b[k] !== undefined && b[k] !== "";

/** "$ 9.000" -> 9000. Pesos enteros: rechaza decimales y negativos. */
export function parsePesos(s: string): number | undefined {
  const clean = s.replace(/[$\s.]/g, "");
  return /^\d{1,9}$/.test(clean) ? Number(clean) : undefined;
}

/** "Pizza Napolitana" -> "pizza-napolitana", sin repetir ids existentes. */
export function productId(name: string, taken: Set<string>): string {
  const base =
    name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "producto";
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

// ---------- Productos ----------

export interface ProductForm { name: string; price: string; category: string; description: string; available: boolean }

export const productToForm = (p?: Product): ProductForm => ({
  name: p?.name ?? "", price: p ? String(p.price) : "", category: p?.category ?? "", description: p?.description ?? "", available: p?.available ?? true,
});

export function parseProduct(b: Body): { form: ProductForm; data?: Omit<Product, "id">; error?: string } {
  const form: ProductForm = {
    name: str(b, "name"), price: str(b, "price"), category: str(b, "category"), description: str(b, "description"), available: checked(b, "available"),
  };
  const price = parsePesos(form.price);
  if (!form.name) return { form, error: "Poné un nombre." };
  if (form.name.length > 80) return { form, error: "El nombre es muy largo (máximo 80 letras)." };
  if (price === undefined) return { form, error: "El precio tiene que ser un número entero de pesos, por ejemplo 9000." };
  if (form.description.length > 200) return { form, error: "La descripción es muy larga (máximo 200 letras)." };
  return {
    form,
    data: { name: form.name, price, category: form.category || "Menú", description: form.description || undefined, available: form.available },
  };
}

// ---------- Ajustes ----------

/** Orden en que se muestran los días en el formulario. */
export const WEEK: Day[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const DAY_NAME: Record<Day, string> = {
  mon: "Lunes", tue: "Martes", wed: "Miércoles", thu: "Jueves", fri: "Viernes", sat: "Sábado", sun: "Domingo",
};

export interface SettingsForm {
  welcome: string;
  closedMessage: string;
  deliveryEnabled: boolean;
  deliveryFee: string;
  deliveryMin: string;
  pickup: boolean;
  payments: string;
  alwaysOpen: boolean;
  /** Por día: [desde1, hasta1, desde2, hasta2]; vacío = sin franja. */
  hours: Record<Day, string[]>;
}

export function settingsToForm(t: Tenant): SettingsForm {
  const hours = Object.fromEntries(
    DAYS.map((d) => {
      const r = t.hours?.[d] ?? [];
      return [d, [r[0]?.[0] ?? "", r[0]?.[1] ?? "", r[1]?.[0] ?? "", r[1]?.[1] ?? ""]];
    }),
  ) as Record<Day, string[]>;
  return {
    welcome: t.welcome ?? "",
    closedMessage: t.closedMessage ?? "",
    deliveryEnabled: t.delivery.enabled,
    deliveryFee: String(t.delivery.fee),
    deliveryMin: String(t.delivery.minOrder),
    pickup: t.pickup,
    payments: t.payments.join("\n"),
    alwaysOpen: !t.hours,
    hours,
  };
}

type SettingsChanges = Partial<Omit<Tenant, "id" | "products">>;

export function parseSettings(b: Body, current: Tenant): { form: SettingsForm; changes?: SettingsChanges; error?: string } {
  const hours = Object.fromEntries(DAYS.map((d) => [d, [0, 1, 2, 3].map((i) => str(b, `h_${d}_${i}`))])) as Record<Day, string[]>;
  const form: SettingsForm = {
    welcome: str(b, "welcome"),
    closedMessage: str(b, "closedMessage"),
    deliveryEnabled: checked(b, "deliveryEnabled"),
    deliveryFee: str(b, "deliveryFee") || "0",
    deliveryMin: str(b, "deliveryMin") || "0",
    pickup: checked(b, "pickup"),
    payments: typeof b.payments === "string" ? b.payments : "",
    alwaysOpen: checked(b, "alwaysOpen"),
    hours,
  };

  const fee = parsePesos(form.deliveryFee);
  const minOrder = parsePesos(form.deliveryMin);
  if (fee === undefined || minOrder === undefined) return { form, error: "El costo de envío y el pedido mínimo van en pesos enteros, por ejemplo 1500." };
  if (!form.deliveryEnabled && !form.pickup) return { form, error: "Tiene que haber envío a domicilio, retiro en el local o las dos cosas." };
  const payments = form.payments.split("\n").map((s) => s.trim()).filter(Boolean);
  if (payments.length === 0) return { form, error: "Poné al menos un medio de pago." };
  if (form.welcome.length > 500 || form.closedMessage.length > 500) return { form, error: "Los mensajes pueden tener hasta 500 letras." };

  let parsedHours: Tenant["hours"];
  if (!form.alwaysOpen) {
    parsedHours = {};
    for (const d of WEEK) {
      const v = hours[d];
      const ranges: [string, string][] = [];
      for (const i of [0, 2]) {
        const from = v[i]!, to = v[i + 1]!;
        if (!from && !to) continue;
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(from) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(to) || from === to)
          return { form, error: `Revisá el horario del ${DAY_NAME[d].toLowerCase()}: cada franja necesita apertura y cierre distintos, en formato 20:00.` };
        ranges.push([from, to]);
      }
      if (ranges.length) parsedHours[d] = ranges;
    }
    if (Object.keys(parsedHours).length === 0)
      return { form, error: "No cargaste ningún horario. Si atendés siempre, marcá \"Abierto siempre\"." };
  }

  const changes: SettingsChanges = {
    welcome: form.welcome || undefined,
    closedMessage: form.closedMessage || undefined,
    delivery: { enabled: form.deliveryEnabled, fee, minOrder },
    pickup: form.pickup,
    payments,
    hours: parsedHours,
  };
  // Última red: el mismo esquema que usa el bot.
  const check = TenantSchema.safeParse({ ...current, ...changes });
  if (!check.success) return { form, error: "Hay un dato que no es válido. Revisá el formulario." };
  return { form, changes };
}
