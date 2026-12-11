import type { Order, Tenant } from "./core/types.js";
import type { NoticeResult, Store } from "./db.js";
import type { Sender } from "./bot.js";

/** Camino normal del pedido, en orden. Desde el panel solo se avanza de a un paso. */
const FLOW = ["nuevo", "preparando", "listo", "entregado"] as const;
/** Todos los estados. "cancelado" es terminal y no forma parte del camino normal. */
export const ORDER_STATUSES = [...FLOW, "cancelado"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STATUS_LABEL: Record<OrderStatus, string> = {
  nuevo: "Nuevo",
  preparando: "En preparación",
  listo: "Listo",
  entregado: "Entregado",
  cancelado: "Cancelado",
};

/** Texto del botón del panel para pasar al estado siguiente. */
export const NEXT_ACTION: Partial<Record<OrderStatus, string>> = {
  nuevo: "Empezar a preparar",
  preparando: "Marcar listo",
  listo: "Marcar entregado",
};

const isStatus = (s: string): s is OrderStatus => (ORDER_STATUSES as readonly string[]).includes(s);

export function statusLabel(s: string): string {
  return isStatus(s) ? STATUS_LABEL[s] : s;
}

export function nextStatus(s: string): OrderStatus | undefined {
  const i = (FLOW as readonly string[]).indexOf(s);
  return i === -1 ? undefined : FLOW[i + 1];
}

/** Se puede cancelar mientras no esté entregado ni cancelado. */
export function canCancel(s: string): boolean {
  return s === "nuevo" || s === "preparando" || s === "listo";
}

/** Mensaje al cliente cuando el pedido pasa a `status`. */
export function statusMessage(t: Tenant, id: number, o: Order, status: OrderStatus): string | undefined {
  switch (status) {
    case "preparando":
      return `👨‍🍳 Ya estamos preparando tu pedido #${id}.`;
    case "listo":
      return o.deliveryType === "delivery"
        ? `🛵 Tu pedido #${id} está listo y sale para tu casa.`
        : `✅ Tu pedido #${id} está listo. Ya podés pasar a buscarlo.`;
    case "entregado":
      return `¡Pedido #${id} entregado! Gracias por elegir ${t.name}. Que lo disfrutes.`;
    case "cancelado":
      return `Tu pedido #${id} en ${t.name} fue cancelado. Si tenés dudas, escribinos por acá.`;
    default:
      return undefined;
  }
}

/**
 * WhatsApp deja mandar mensajes libres solo dentro de las 24 h desde el último mensaje del cliente.
 * Fuera de esa ventana hace falta una plantilla aprobada por Meta (todavía no las usamos).
 * Dejamos 5 minutos de margen para no mandar justo en el borde.
 */
export const WINDOW_MS = 24 * 60 * 60 * 1000;
const MARGIN_MS = 5 * 60 * 1000;

export function insideWindow(lastInboundAt: number | undefined, now: number): boolean {
  return lastInboundAt !== undefined && now - lastInboundAt < WINDOW_MS - MARGIN_MS;
}

export type AdvanceResult =
  | { ok: true; status: OrderStatus; notice: NoticeResult }
  | { ok: false; reason: "no-existe" | "ya-cambio" };

/**
 * Avanza el pedido al estado siguiente y avisa al cliente.
 * El estado se guarda siempre; el aviso queda registrado como enviado, pendiente (fuera de la ventana
 * de 24 h) o error (falló Meta), para que el panel muestre qué pasó y el dueño pueda avisar a mano.
 */
export function advanceOrder(store: Store, send: Sender, tenant: Tenant, orderId: number, from: string, now = Date.now()): Promise<AdvanceResult> {
  return changeStatus(store, send, tenant, orderId, from, nextStatus(from), now);
}

/** Cancela el pedido (desde nuevo, preparando o listo) y avisa al cliente, igual que al avanzar. */
export function cancelOrder(store: Store, send: Sender, tenant: Tenant, orderId: number, from: string, now = Date.now()): Promise<AdvanceResult> {
  return changeStatus(store, send, tenant, orderId, from, canCancel(from) ? "cancelado" : undefined, now);
}

async function changeStatus(
  store: Store,
  send: Sender,
  tenant: Tenant,
  orderId: number,
  from: string,
  to: OrderStatus | undefined,
  now: number,
): Promise<AdvanceResult> {
  const stored = store.getOrder(tenant.id, orderId);
  if (!stored) return { ok: false, reason: "no-existe" };
  // El UPDATE condicionado a `from` evita que un doble toque cambie dos veces el estado.
  if (stored.status !== from || !to || !store.setOrderStatus(tenant.id, orderId, from, to)) return { ok: false, reason: "ya-cambio" };

  const text = statusMessage(tenant, orderId, stored.order, to);
  if (!text) return { ok: true, status: to, notice: "enviado" };

  const phone = stored.order.phone;
  if (!insideWindow(store.lastInboundAt(tenant.id, phone), now)) {
    store.saveNotice(orderId, { status: to, result: "pendiente", text, detail: "fuera de la ventana de 24 h" }, now);
    return { ok: true, status: to, notice: "pendiente" };
  }
  try {
    await send(phone, text);
    store.saveNotice(orderId, { status: to, result: "enviado", text }, now);
    return { ok: true, status: to, notice: "enviado" };
  } catch (err) {
    console.error(`[${tenant.id}] no se pudo avisar al cliente del pedido #${orderId}:`, err);
    store.saveNotice(orderId, { status: to, result: "error", text, detail: String(err).slice(0, 500) }, now);
    return { ok: true, status: to, notice: "error" };
  }
}
