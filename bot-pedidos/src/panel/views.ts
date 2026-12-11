import type { Tenant } from "../core/types.js";
import type { StoredOrder } from "../db.js";
import { NEXT_ACTION, canCancel, nextStatus, statusLabel } from "../status.js";
import { DAY_NAME, WEEK, type ProductForm, type SettingsForm } from "./forms.js";
import { html, type Html } from "./html.js";

type Section = "pedidos" | "carta" | "ajustes";

export interface PageCtx { tenant: Tenant; csrf: string; section: Section }

const money = (t: Tenant, n: number) => `${t.currency}${n.toLocaleString("es-AR")}`;
const csrfField = (csrf: string) => html`<input type="hidden" name="_csrf" value="${csrf}">`;

function shell(title: string, body: Html, header: Html | string = ""): Html {
  return html`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<link rel="stylesheet" href="/panel/estilos.css">
<script src="/panel/app.js" defer></script>
</head>
<body>
${header}
<main>${body}</main>
</body>
</html>`;
}

export function page(ctx: PageCtx, title: string, body: Html): Html {
  const tab = (s: Section, label: string) => html`<a href="/panel/${s}" class="${ctx.section === s ? "on" : ""}">${label}</a>`;
  const header = html`<header>
  <div class="top"><strong>${ctx.tenant.name}</strong>
    <form method="post" action="/panel/salir">${csrfField(ctx.csrf)}<button class="link">Salir</button></form>
  </div>
  <nav>${tab("pedidos", "Pedidos")}${tab("carta", "Carta")}${tab("ajustes", "Ajustes")}</nav>
</header>`;
  return shell(`${title} · ${ctx.tenant.name}`, body, header);
}

const notice = (msg?: string, kind: "error" | "ok" = "error") => (msg ? html`<p class="msg ${kind}" role="alert">${msg}</p>` : "");

// ---------- Login ----------

export function loginPage(error?: string, username = ""): Html {
  return shell(
    "Ingresar",
    html`<h1>Panel del comercio</h1>
${notice(error)}
<form method="post" action="/panel/login" class="card">
  <label>Usuario <input name="username" value="${username}" autocomplete="username" autocapitalize="none" required></label>
  <label>Contraseña <input name="password" type="password" autocomplete="current-password" required></label>
  <button>Ingresar</button>
</form>`,
  );
}

// ---------- Pedidos ----------

/** Link para que el dueño le escriba al cliente desde su propio WhatsApp, con el texto ya armado. */
const waLink = (phone: string, text: string) => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;

function noticeLine(o: StoredOrder): Html | string {
  const n = o.notice;
  if (!n || n.status !== o.status) return "";
  if (n.result === "enviado") return html`<p class="muted">✓ Cliente avisado por WhatsApp.</p>`;
  const why = n.result === "pendiente" ? "Aviso pendiente: pasaron más de 24 h desde el último mensaje del cliente y WhatsApp no deja escribirle desde el bot." : "No se pudo mandar el aviso por WhatsApp.";
  return html`<div class="msg warn">${why} <a class="button" href="${waLink(o.order.phone, n.text)}">Avisale desde tu WhatsApp</a></div>`;
}

export function orderCard(t: Tenant, o: StoredOrder, csrf: string): Html {
  const d = o.order;
  const when = new Intl.DateTimeFormat("es-AR", { timeZone: t.timezone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(o.createdAt);
  const next = nextStatus(o.status);
  const action = NEXT_ACTION[o.status as keyof typeof NEXT_ACTION];
  return html`<article class="card order st-${o.status}" data-id="${o.id}" id="p${o.id}">
  <div class="row"><strong>#${o.id} · ${d.customerName}</strong><span class="badge">${statusLabel(o.status)}</span></div>
  <div class="muted">${when} · <a href="https://wa.me/${d.phone}">+${d.phone}</a></div>
  <ul>${d.items.map((i) => html`<li>${i.qty} x ${i.name}</li>`)}</ul>
  <div>${d.deliveryType === "delivery" ? html`🛵 Envío a: <strong>${d.address ?? ""}</strong>` : "🏪 Retira en el local"}</div>
  <div class="row"><span>💳 ${d.payment}</span><strong>${money(t, d.total)}</strong></div>
  ${noticeLine(o)}
  ${next && action
    ? html`<form method="post" action="/panel/pedidos/${o.id}/estado">${csrfField(csrf)}
    <input type="hidden" name="from" value="${o.status}"><button>${action}</button>
  </form>`
    : ""}
  ${canCancel(o.status)
    ? html`<form method="post" action="/panel/pedidos/${o.id}/estado" data-confirm="¿Cancelar el pedido #${o.id}? Al cliente le llega un aviso.">${csrfField(csrf)}
    <input type="hidden" name="from" value="${o.status}"><input type="hidden" name="to" value="cancelado"><button class="secondary cancel">Cancelar</button>
  </form>`
    : ""}
</article>`;
}

const AVISO: Record<string, [string, "ok" | "error"]> = {
  enviado: ["Listo. Le avisamos al cliente por WhatsApp.", "ok"],
  pendiente: ["Estado guardado. El aviso quedó pendiente porque pasaron más de 24 h desde el último mensaje del cliente.", "error"],
  error: ["Estado guardado, pero no se pudo mandar el WhatsApp. Avisale desde el botón del pedido.", "error"],
  "ya-cambio": ["Ese pedido ya había cambiado de estado. Fijate cómo quedó.", "error"],
};

export function ordersPage(ctx: PageCtx, orders: StoredOrder[], lastId: number, aviso = ""): Html {
  const msg = AVISO[aviso];
  return page(
    ctx,
    "Pedidos",
    html`<div class="row"><h1>Pedidos</h1><button type="button" id="sound" class="secondary">🔔 Activar sonido</button></div>
${msg ? notice(msg[0], msg[1]) : ""}
<p class="muted">Últimas 24 horas. Los pedidos nuevos aparecen solos. Tocá el botón de cada pedido para avanzarlo: al cliente le llega un WhatsApp.</p>
<p id="offline" class="msg error" hidden>Sin conexión. Reintentando…</p>
<section id="orders" data-last="${lastId}">
${orders.length ? orders.map((o) => orderCard(ctx.tenant, o, ctx.csrf)) : html`<p class="muted" id="empty">Todavía no hay pedidos.</p>`}
</section>`,
  );
}

// ---------- Carta ----------

export function menuPage(ctx: PageCtx, msg?: string): Html {
  const t = ctx.tenant;
  const categories = [...new Set(t.products.map((p) => p.category))];
  return page(
    ctx,
    "Carta",
    html`<div class="row"><h1>Carta</h1><a class="button" href="/panel/carta/nuevo">+ Agregar</a></div>
${notice(msg, "ok")}
${categories.map(
  (c) => html`<h2>${c}</h2>
${t.products
  .filter((p) => p.category === c)
  .map(
    (p) => html`<div class="card product ${p.available ? "" : "off"}">
  <a href="/panel/carta/${p.id}/editar" class="grow"><strong>${p.name}</strong><br><span class="muted">${money(t, p.price)}</span></a>
  <form method="post" action="/panel/carta/${p.id}/disponible">${csrfField(ctx.csrf)}
    <input type="hidden" name="available" value="${p.available ? "0" : "1"}">
    <button class="${p.available ? "secondary" : "danger"}">${p.available ? "Hay" : "Agotado"}</button>
  </form>
</div>`,
  )}`,
)}
<p class="muted">Tocá "Hay" para marcarlo agotado. Los agotados no aparecen en la carta del bot.</p>`,
  );
}

export function productPage(ctx: PageCtx, f: ProductForm, id?: string, error?: string): Html {
  const categories = [...new Set(ctx.tenant.products.map((p) => p.category))];
  const action = id ? `/panel/carta/${id}/editar` : "/panel/carta/nuevo";
  return page(
    ctx,
    id ? "Editar producto" : "Nuevo producto",
    html`<p><a href="/panel/carta">← Volver a la carta</a></p>
<h1>${id ? "Editar producto" : "Nuevo producto"}</h1>
${notice(error)}
<form method="post" action="${action}" class="card">${csrfField(ctx.csrf)}
  <label>Nombre <input name="name" value="${f.name}" maxlength="80" required></label>
  <label>Precio en pesos <input name="price" value="${f.price}" inputmode="numeric" required></label>
  <label>Categoría <input name="category" value="${f.category}" list="cats" placeholder="Pizzas, Empanadas, Bebidas…"></label>
  <datalist id="cats">${categories.map((c) => html`<option value="${c}">`)}</datalist>
  <label>Descripción (opcional) <input name="description" value="${f.description}" maxlength="200"></label>
  <label class="check"><input type="checkbox" name="available" value="1" ${f.available ? html`checked` : ""}> Disponible</label>
  <button>Guardar</button>
</form>
${id
  ? html`<form method="post" action="/panel/carta/${id}/borrar" data-confirm="¿Borrar ${f.name} de la carta?">${csrfField(ctx.csrf)}
  <button class="danger">Borrar producto</button>
</form>`
  : ""}`,
  );
}

// ---------- Ajustes ----------

export function settingsPage(ctx: PageCtx, f: SettingsForm, opts: { error?: string; ok?: string } = {}): Html {
  const time = (d: string, i: number, v: string) => html`<input type="time" name="h_${d}_${i}" value="${v}" aria-label="${DAY_NAME[d as keyof typeof DAY_NAME]}">`;
  return page(
    ctx,
    "Ajustes",
    html`<h1>Ajustes</h1>
${notice(opts.error)}${notice(opts.ok, "ok")}
<form method="post" action="/panel/ajustes">${csrfField(ctx.csrf)}
<section class="card">
  <h2>Horarios</h2>
  <label class="check"><input type="checkbox" name="alwaysOpen" value="1" ${f.alwaysOpen ? html`checked` : ""}> Abierto siempre (sin horarios)</label>
  <p class="muted">Una o dos franjas por día. Si el cierre es antes que la apertura (20:00 a 02:00), cruza la medianoche. Día vacío = cerrado.</p>
  <table class="hours">
  ${WEEK.map(
    (d) => html`<tr><th>${DAY_NAME[d]}</th>
    <td>${time(d, 0, f.hours[d][0]!)} a ${time(d, 1, f.hours[d][1]!)}</td>
    <td>${time(d, 2, f.hours[d][2]!)} a ${time(d, 3, f.hours[d][3]!)}</td></tr>`,
  )}
  </table>
</section>
<section class="card">
  <h2>Entrega</h2>
  <label class="check"><input type="checkbox" name="deliveryEnabled" value="1" ${f.deliveryEnabled ? html`checked` : ""}> Envío a domicilio</label>
  <label>Costo de envío <input name="deliveryFee" value="${f.deliveryFee}" inputmode="numeric"></label>
  <label>Pedido mínimo para envío <input name="deliveryMin" value="${f.deliveryMin}" inputmode="numeric"></label>
  <label class="check"><input type="checkbox" name="pickup" value="1" ${f.pickup ? html`checked` : ""}> Retiro en el local</label>
</section>
<section class="card">
  <h2>Medios de pago</h2>
  <label>Uno por renglón <textarea name="payments" rows="4">${f.payments}</textarea></label>
</section>
<section class="card">
  <h2>Mensajes</h2>
  <label>Bienvenida (opcional) <textarea name="welcome" rows="3" maxlength="500" placeholder="¡Hola! Bienvenido a ${ctx.tenant.name} 👋">${f.welcome}</textarea></label>
  <label>Cuando está cerrado (opcional) <textarea name="closedMessage" rows="3" maxlength="500" placeholder="Ahora estamos cerrados en ${ctx.tenant.name} 😴">${f.closedMessage}</textarea></label>
</section>
<button>Guardar ajustes</button>
</form>`,
  );
}

export function notFoundPage(ctx: PageCtx): Html {
  return page(ctx, "No encontrado", html`<h1>No encontramos eso</h1><p><a href="/panel/pedidos">Volver a los pedidos</a></p>`);
}
