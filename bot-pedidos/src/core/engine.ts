import { isOpen, scheduleText } from "./hours.js";
import type { CartItem, EngineResult, Order, Product, Session, Tenant } from "./types.js";

/** Pasados estos ms sin actividad, la conversación vuelve a empezar. */
export const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_QTY = 50;

export function newSession(tenantId: string, phone: string, now = Date.now()): Session {
  return { phone, tenantId, state: "menu", cart: [], updatedAt: now };
}

/** Minúsculas, sin tildes ni espacios sobrantes: "  SÍ " -> "si". */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const money = (t: Tenant, n: number) => `${t.currency}${n.toLocaleString("es-AR")}`;

const subtotalOf = (cart: CartItem[]) => cart.reduce((s, i) => s + i.unitPrice * i.qty, 0);

/** Productos que se muestran en la carta (sin los agotados). El número que ve el cliente es su posición acá. */
export function listed(t: Tenant): Product[] {
  return t.products.filter((p) => p.available);
}

/** Saca del pedido lo que se agotó mientras el cliente decidía. Devuelve los nombres sacados. */
function dropUnavailable(t: Tenant, s: Session): string[] {
  const ok = new Set(listed(t).map((p) => p.id));
  const gone = s.cart.filter((i) => !ok.has(i.productId));
  if (gone.length) s.cart = s.cart.filter((i) => ok.has(i.productId));
  return gone.map((i) => i.name);
}

function closedText(t: Tenant): string {
  const schedule = scheduleText(t);
  return [t.closedMessage ?? `Ahora estamos cerrados en *${t.name}* 😴`, schedule && `Nuestros horarios:\n${schedule}`]
    .filter(Boolean)
    .join("\n\n");
}

export function menuText(t: Tenant): string {
  const lines: string[] = [];
  let lastCategory = "";
  listed(t).forEach((p, i) => {
    if (p.category !== lastCategory) {
      lines.push(`\n*${p.category}*`);
      lastCategory = p.category;
    }
    lines.push(`${i + 1}. ${p.name} — ${money(t, p.price)}${p.description ? `\n    _${p.description}_` : ""}`);
  });
  return lines.join("\n").trim();
}

export function cartText(t: Tenant, cart: CartItem[]): string {
  if (cart.length === 0) return "Tu pedido está vacío.";
  const lines = cart.map((i, n) => `${n + 1}. ${i.qty} x ${i.name} — ${money(t, i.unitPrice * i.qty)}`);
  return `🛒 *Tu pedido*\n${lines.join("\n")}\n\nSubtotal: ${money(t, subtotalOf(cart))}`;
}

const HELP =
  "Podés escribir:\n• el *número* de un producto para agregarlo\n• *menu* para ver la carta\n• *pedido* para ver lo que llevás\n• *quitar 2* para sacar el ítem 2\n• *listo* para finalizar\n• *cancelar* para empezar de nuevo";

const greeting = (t: Tenant) => t.welcome ?? `¡Hola! Bienvenido a *${t.name}* 👋`;

function menuPrompt(t: Tenant, intro?: string): string[] {
  const out = [];
  if (intro) out.push(intro);
  out.push(menuText(t));
  out.push("Respondé con el *número* del producto que querés. Cuando termines, escribí *listo*.");
  return out;
}

function checkoutPrompt(t: Tenant, s: Session): EngineResult {
  const subtotal = subtotalOf(s.cart);
  if (t.delivery.enabled && t.delivery.minOrder > subtotal && !t.pickup) {
    s.state = "menu";
    return {
      session: s,
      replies: [`El pedido mínimo es ${money(t, t.delivery.minOrder)}. Sumá algo más 🙂`],
    };
  }
  const options: string[] = [];
  if (t.delivery.enabled) options.push(`1. Envío a domicilio${t.delivery.fee ? ` (+${money(t, t.delivery.fee)})` : ""}`);
  if (t.pickup) options.push(`${options.length + 1}. Retiro en el local`);
  s.state = "delivery";
  return { session: s, replies: [cartText(t, s.cart), `¿Cómo lo querés?\n${options.join("\n")}`] };
}

function summary(t: Tenant, s: Session): { text: string; order: Order } {
  const subtotal = subtotalOf(s.cart);
  const fee = s.deliveryType === "delivery" ? t.delivery.fee : 0;
  const order: Order = {
    tenantId: t.id,
    phone: s.phone,
    customerName: s.customerName ?? "",
    items: s.cart,
    deliveryType: s.deliveryType ?? "pickup",
    address: s.address,
    payment: s.payment ?? "",
    subtotal,
    fee,
    total: subtotal + fee,
  };
  const text = [
    cartText(t, s.cart),
    order.deliveryType === "delivery" ? `Envío: ${money(t, fee)}\n📍 ${order.address}` : "🏪 Retiro en el local",
    `Total: *${money(t, order.total)}*`,
    `👤 ${order.customerName}`,
    `💳 ${order.payment}`,
    "¿Confirmás el pedido? Respondé *si* o *no*.",
  ].join("\n");
  return { text, order };
}

/**
 * Cerebro del bot. Es una función pura: recibe la sesión y el mensaje, devuelve la sesión
 * nueva y las respuestas. No toca red ni base de datos, así se prueba sin WhatsApp.
 */
export function handleMessage(
  t: Tenant,
  phone: string,
  prev: Session | undefined,
  rawText: string,
  now = Date.now(),
): EngineResult {
  const expired = !prev || now - prev.updatedAt > SESSION_TTL_MS;
  const isNew = expired;
  const s: Session = expired ? newSession(t.id, phone, now) : { ...prev, cart: [...prev.cart] };
  s.updatedAt = now;

  const text = normalize(rawText);

  if (!isOpen(t, now)) return { session: s, replies: [closedText(t)] };

  if (isNew) return { session: s, replies: menuPrompt(t, greeting(t)) };

  // Comandos globales (valen en cualquier paso)
  if (text === "cancelar" || text === "reiniciar") {
    const fresh = newSession(t.id, s.phone, now);
    return { session: fresh, replies: menuPrompt(t, "Pedido cancelado. Empecemos de nuevo.") };
  }
  if (text === "ayuda") return { session: s, replies: [HELP] };
  if (text === "menu" || text === "carta") {
    s.state = "menu";
    return { session: s, replies: menuPrompt(t) };
  }
  if (text === "pedido" || text === "carrito") return { session: s, replies: [cartText(t, s.cart)] };

  switch (s.state) {
    case "menu":
      return onMenu(t, s, text);
    case "qty":
      return onQty(t, s, text);
    case "delivery":
      return onDelivery(t, s, text);
    case "address":
      return onAddress(t, s, rawText.trim());
    case "name":
      return onName(t, s, rawText.trim());
    case "payment":
      return onPayment(t, s, text);
    case "confirm":
      return onConfirm(t, s, text);
  }
}

function onMenu(t: Tenant, s: Session, text: string): EngineResult {
  if (/^(listo|finalizar|confirmar|pedir|eso es todo)$/.test(text)) {
    const gone = dropUnavailable(t, s);
    if (gone.length) {
      return { session: s, replies: [`Se agotó: ${gone.join(", ")}. Lo saqué de tu pedido.`, cartText(t, s.cart), "Escribí *listo* para seguir o elegí otro producto."] };
    }
    if (s.cart.length === 0) return { session: s, replies: ["Todavía no agregaste nada. Elegí un número de la carta 🙂"] };
    return checkoutPrompt(t, s);
  }

  const remove = text.match(/^(?:quitar|sacar|borrar)\s+(\d+)$/);
  if (remove) {
    const idx = Number(remove[1]) - 1;
    const item = s.cart[idx];
    if (!item) return { session: s, replies: ["No encontré ese ítem. Escribí *pedido* para ver la lista."] };
    s.cart.splice(idx, 1);
    return { session: s, replies: [`Saqué ${item.name}.`, cartText(t, s.cart)] };
  }
  if (text === "vaciar") {
    s.cart = [];
    return { session: s, replies: ["Vacié tu pedido.", "Elegí un número de la carta cuando quieras."] };
  }

  if (/^\d+$/.test(text)) {
    const product = listed(t)[Number(text) - 1];
    if (!product) return { session: s, replies: [`No tengo el número ${text}. Escribí *menu* para ver la carta.`] };
    s.pendingProductId = product.id;
    s.state = "qty";
    return { session: s, replies: [`¿Cuántas unidades de *${product.name}* querés? (1 a ${MAX_QTY})`] };
  }

  // Con el pedido vacío (por ejemplo, si escribió cuando estaba cerrado y vuelve a escribir), saludamos y mostramos la carta.
  if (s.cart.length === 0) return { session: s, replies: menuPrompt(t, greeting(t)) };
  return { session: s, replies: ["No te entendí 😅", HELP] };
}

function onQty(t: Tenant, s: Session, text: string): EngineResult {
  const product = listed(t).find((p) => p.id === s.pendingProductId);
  if (!product) {
    s.state = "menu";
    return { session: s, replies: menuPrompt(t) };
  }
  const qty = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
    return { session: s, replies: [`Decime una cantidad entre 1 y ${MAX_QTY}.`] };
  }
  const existing = s.cart.find((i) => i.productId === product.id);
  if (existing) existing.qty = Math.min(MAX_QTY, existing.qty + qty);
  else s.cart.push({ productId: product.id, name: product.name, unitPrice: product.price, qty });
  s.pendingProductId = undefined;
  s.state = "menu";
  return {
    session: s,
    replies: [
      `✅ Agregué ${qty} x ${product.name}.`,
      cartText(t, s.cart),
      "Elegí otro número para seguir sumando, o escribí *listo* para finalizar.",
    ],
  };
}

function onDelivery(t: Tenant, s: Session, text: string): EngineResult {
  const opts: Array<"delivery" | "pickup"> = [];
  if (t.delivery.enabled) opts.push("delivery");
  if (t.pickup) opts.push("pickup");

  let choice: "delivery" | "pickup" | undefined;
  if (/^\d+$/.test(text)) choice = opts[Number(text) - 1];
  else if (/envio|domicilio|delivery/.test(text)) choice = opts.includes("delivery") ? "delivery" : undefined;
  else if (/retiro|retirar|local|busco/.test(text)) choice = opts.includes("pickup") ? "pickup" : undefined;

  if (!choice) return { session: s, replies: ["Elegí una de las opciones con su número, por favor."] };

  s.deliveryType = choice;
  if (choice === "delivery") {
    const subtotal = subtotalOf(s.cart);
    if (subtotal < t.delivery.minOrder) {
      return {
        session: s,
        replies: [`Para envío el pedido mínimo es ${money(t, t.delivery.minOrder)}. Elegí retiro o escribí *menu* para sumar más.`],
      };
    }
    s.state = "address";
    return { session: s, replies: ["Pasame la *dirección* de entrega (calle, número y barrio)."] };
  }
  s.state = "name";
  return { session: s, replies: ["¿A nombre de quién dejamos el pedido?"] };
}

function onAddress(t: Tenant, s: Session, raw: string): EngineResult {
  if (raw.length < 6 || raw.length > 200) {
    return { session: s, replies: ["Necesito la dirección completa (calle y número) para el envío."] };
  }
  s.address = raw;
  s.state = "name";
  return { session: s, replies: ["¿A nombre de quién dejamos el pedido?"] };
}

function onName(t: Tenant, s: Session, raw: string): EngineResult {
  if (raw.length < 2 || raw.length > 60) return { session: s, replies: ["Decime tu nombre, por favor."] };
  s.customerName = raw;
  s.state = "payment";
  const opts = t.payments.map((p, i) => `${i + 1}. ${p}`).join("\n");
  return { session: s, replies: [`¿Cómo vas a pagar?\n${opts}`] };
}

function onPayment(t: Tenant, s: Session, text: string): EngineResult {
  let payment: string | undefined;
  if (/^\d+$/.test(text)) payment = t.payments[Number(text) - 1];
  else payment = t.payments.find((p) => normalize(p) === text);
  if (!payment) return { session: s, replies: ["Elegí una forma de pago con su número, por favor."] };
  s.payment = payment;
  s.state = "confirm";
  return { session: s, replies: [summary(t, s).text] };
}

function onConfirm(t: Tenant, s: Session, text: string): EngineResult {
  if (/^(si|sí|s|ok|dale|confirmo|confirmar)$/.test(text)) {
    const gone = dropUnavailable(t, s);
    if (gone.length) {
      s.state = "menu";
      return { session: s, replies: [`Justo se agotó: ${gone.join(", ")}. Lo saqué de tu pedido.`, cartText(t, s.cart), "Escribí *listo* para seguir o elegí otro producto."] };
    }
    const { order } = summary(t, s);
    const fresh = newSession(t.id, s.phone, s.updatedAt);
    return {
      session: fresh,
      order,
      replies: [`¡Listo, ${order.customerName}! Recibimos tu pedido 🎉 Te avisamos cuando esté ${order.deliveryType === "delivery" ? "en camino" : "listo para retirar"}. Gracias por elegir *${t.name}*.`],
    };
  }
  if (/^(no|n)$/.test(text)) {
    const fresh = newSession(t.id, s.phone, s.updatedAt);
    return { session: fresh, replies: menuPrompt(t, "Sin problema, cancelé el pedido.") };
  }
  return { session: s, replies: ["Respondé *si* para confirmar o *no* para cancelar."] };
}
