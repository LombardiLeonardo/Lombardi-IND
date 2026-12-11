import { handleMessage } from "./core/engine.js";
import type { Order, Tenant } from "./core/types.js";
import type { Store } from "./db.js";

export type Sender = (to: string, text: string) => Promise<void>;

export function orderNotification(t: Tenant, id: number, o: Order): string {
  const money = (n: number) => `${t.currency}${n.toLocaleString("es-AR")}`;
  const items = o.items.map((i) => `• ${i.qty} x ${i.name}`).join("\n");
  return [
    `🔔 *Nuevo pedido #${id}*`,
    items,
    o.deliveryType === "delivery" ? `📍 Envío a: ${o.address}` : "🏪 Retira en el local",
    `👤 ${o.customerName} (+${o.phone})`,
    `💳 ${o.payment}`,
    `Total: *${money(o.total)}*`,
  ].join("\n");
}

/** Procesa un mensaje entrante: corre el motor, guarda estado y manda las respuestas. */
export async function processIncoming(
  store: Store,
  send: Sender,
  tenant: Tenant,
  phone: string,
  text: string,
  now = Date.now(),
): Promise<void> {
  const prev = store.getSession(tenant.id, phone);
  const result = handleMessage(tenant, phone, prev, text, now);
  store.saveSession(result.session);

  if (result.order) {
    const id = store.saveOrder(result.order, now);
    // El aviso al dueño no debe impedir que el cliente reciba su confirmación.
    try {
      await send(tenant.ownerPhone, orderNotification(tenant, id, result.order));
    } catch (err) {
      console.error(`[${tenant.id}] no se pudo avisar al dueño del pedido #${id}:`, err);
    }
  }
  for (const reply of result.replies) await send(phone, reply);
}
