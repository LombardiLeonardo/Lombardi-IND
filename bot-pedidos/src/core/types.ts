import { z } from "zod";

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "formato HH:MM");
/** Franja horaria [apertura, cierre]. Si el cierre es menor que la apertura, cruza la medianoche. */
const Range = z.tuple([Time, Time]).refine(([a, b]) => a !== b, "apertura y cierre iguales");
export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Day = (typeof DAYS)[number];
/** Días sin entrada se consideran cerrados. */
export const HoursSchema = z.object(Object.fromEntries(DAYS.map((d) => [d, z.array(Range)])) as Record<Day, z.ZodArray<typeof Range>>).partial();
export type Hours = z.infer<typeof HoursSchema>;

/** Config de un comercio. Un archivo JSON por cliente en src/config/tenants/. */
export const TenantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** phone_number_id de Meta Cloud API (identifica a qué comercio llegó el mensaje) */
  phoneNumberId: z.string().min(1),
  /** Nombre de la variable de entorno que guarda el token de acceso de este comercio */
  tokenEnv: z.string().min(1),
  /** WhatsApp del dueño (solo dígitos, con código de país) para avisarle de cada pedido */
  ownerPhone: z.string().min(6),
  currency: z.string().default("$"),
  welcome: z.string().optional(),
  /** Zona horaria IANA para evaluar los horarios */
  timezone: z.string().default("America/Argentina/Buenos_Aires"),
  /** Sin "hours" el comercio está siempre abierto */
  hours: HoursSchema.optional(),
  closedMessage: z.string().optional(),
  delivery: z.object({
    enabled: z.boolean(),
    fee: z.number().int().nonnegative().default(0),
    minOrder: z.number().int().nonnegative().default(0),
  }),
  pickup: z.boolean().default(true),
  payments: z.array(z.string().min(1)).min(1),
  products: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        price: z.number().int().nonnegative(),
        category: z.string().default("Menú"),
        description: z.string().optional(),
        /** false = agotado: no aparece en la carta */
        available: z.boolean().default(true),
      }),
    )
    .min(1),
});
export type Tenant = z.infer<typeof TenantSchema>;
export type Product = Tenant["products"][number];

export type State =
  | "menu"
  | "qty"
  | "delivery"
  | "address"
  | "name"
  | "payment"
  | "confirm";

export interface CartItem {
  productId: string;
  name: string;
  unitPrice: number;
  qty: number;
}

export interface Session {
  phone: string;
  tenantId: string;
  state: State;
  cart: CartItem[];
  pendingProductId?: string;
  deliveryType?: "delivery" | "pickup";
  address?: string;
  customerName?: string;
  payment?: string;
  updatedAt: number;
}

export interface Order {
  tenantId: string;
  phone: string;
  customerName: string;
  items: CartItem[];
  deliveryType: "delivery" | "pickup";
  address?: string;
  payment: string;
  subtotal: number;
  fee: number;
  total: number;
}

export interface EngineResult {
  session: Session;
  replies: string[];
  /** Presente solo cuando el cliente confirmó el pedido */
  order?: Order;
}
