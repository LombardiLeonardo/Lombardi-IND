import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { menuText } from "../src/core/engine.js";
import { TenantSchema, type Order } from "../src/core/types.js";
import { Store } from "../src/db.js";
import { DUMMY_HASH, LoginLimiter, hashPassword, verifyPassword } from "../src/panel/auth.js";
import { parsePesos, parseSettings, productId } from "../src/panel/forms.js";
import demo from "../src/config/tenants/demo.json" with { type: "json" };

const base = TenantSchema.parse(demo);
const other = TenantSchema.parse({ ...demo, id: "otro", name: "Rotisería Otra", phoneNumberId: "111" });
const PASS = "clave-segura-123";
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-11-21T20:00:00Z");

const order = (tenantId: string, name: string): Order => ({
  tenantId, phone: "5491122223333", customerName: name, items: [{ productId: "muzza", name: "Pizza Muzzarella", unitPrice: 9000, qty: 2 }],
  deliveryType: "delivery", address: "Av. Siempreviva 742", payment: "Efectivo", subtotal: 18000, fee: 1500, total: 19500,
});

let store: Store;
let sent: { tenant: string; to: string; text: string }[];
let server: Server;
let url: string;

beforeEach(async () => {
  store = new Store(":memory:");
  store.seedTenant(base);
  store.seedTenant(other);
  const hash = await hashPassword(PASS);
  store.setPanelUser("demo", "leo", hash);
  store.setPanelUser("otro", "ana", hash);
  sent = [];
  const senderFor = (t: { id: string }) => async (to: string, text: string) => void sent.push({ tenant: t.id, to, text });
  const app = createApp(store, { verifyToken: "v", appSecret: "s", panel: { now: () => NOW, limiter: new LoginLimiter(3), senderFor } });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.close();
  store.close();
});

const form = (data: Record<string, string>) => ({
  method: "POST", redirect: "manual" as const, headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data).toString(),
});

async function login(username = "leo", password = PASS) {
  const res = await fetch(`${url}/panel/login`, form({ username, password }));
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  return { res, cookie };
}

/** Sesión logueada: get/post con la cookie y el token anti-CSRF de la página. */
async function session(username = "leo") {
  const { cookie } = await login(username);
  const get = (path: string) => fetch(`${url}${path}`, { headers: { cookie: cookie! }, redirect: "manual" });
  const page = await (await get("/panel/carta")).text();
  const csrf = /name="_csrf" value="([^"]+)"/.exec(page)![1]!;
  const post = (path: string, data: Record<string, string> = {}) => {
    const f = form({ _csrf: csrf, ...data });
    return fetch(`${url}${path}`, { ...f, headers: { ...f.headers, cookie: cookie! } });
  };
  return { get, post, csrf, cookie: cookie! };
}

describe("contraseñas", () => {
  it("scrypt: verifica la correcta y rechaza la incorrecta", async () => {
    const h = await hashPassword(PASS);
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(h).not.toContain(PASS);
    expect(await verifyPassword(PASS, h)).toBe(true);
    expect(await verifyPassword("otra-cosa", h)).toBe(false);
    expect(await verifyPassword(PASS, DUMMY_HASH)).toBe(false);
    expect(await hashPassword(PASS)).not.toBe(h); // sal distinta cada vez
  });
});

describe("login del panel", () => {
  it("sin sesión manda al login", async () => {
    const res = await fetch(`${url}/panel/pedidos`, { redirect: "manual" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/panel/login");
    expect((await fetch(`${url}/panel/pedidos.json`)).status).toBe(401);
  });

  it("entra con la contraseña correcta, con cookie segura", async () => {
    const { res, cookie } = await login();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/panel/pedidos");
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax/);
    const page = await fetch(`${url}/panel/pedidos`, { headers: { cookie: cookie! } });
    expect(await page.text()).toContain("Pizzería Don Leo");
  });

  it("rechaza contraseña o usuario incorrectos sin decir cuál falló", async () => {
    const a = await login("leo", "mal");
    const b = await login("nadie", PASS);
    expect(a.res.status).toBe(401);
    expect(b.res.status).toBe(401);
    expect(await a.res.text()).toContain("Usuario o contraseña incorrectos");
    expect(a.cookie).toBeUndefined();
  });

  it("bloquea después de varios intentos fallidos", async () => {
    for (let i = 0; i < 3; i++) await login("leo", "mal");
    const { res } = await login("leo", PASS);
    expect(res.status).toBe(429);
  });

  it("salir invalida la sesión", async () => {
    const s = await session();
    await s.post("/panel/salir");
    expect((await s.get("/panel/pedidos")).status).toBe(303);
  });

  it("un POST sin token anti-CSRF se rechaza", async () => {
    const s = await session();
    const res = await fetch(`${url}/panel/carta/muzza/disponible`, { ...form({ available: "0" }), headers: { ...form({}).headers, cookie: s.cookie } });
    expect(res.status).toBe(403);
    expect(store.getTenant("demo")!.products.find((p) => p.id === "muzza")!.available).toBe(true);
  });
});

describe("pedidos en vivo", () => {
  it("muestra los pedidos del comercio y solo los nuevos al consultar", async () => {
    const viejo = store.saveOrder(order("demo", "Ayer"), NOW - 30 * HOUR);
    const id1 = store.saveOrder(order("demo", "Marta <b>"), NOW - HOUR);
    store.saveOrder(order("otro", "De otro comercio"), NOW - HOUR);
    const s = await session();

    const html = await (await s.get("/panel/pedidos")).text();
    expect(html).toContain("Marta &lt;b&gt;"); // escapado
    expect(html).toContain("Av. Siempreviva 742");
    expect(html).toContain("$19.500");
    expect(html).not.toContain("Ayer");
    expect(html).not.toContain("De otro comercio");
    expect(viejo).toBeLessThan(id1);

    const id2 = store.saveOrder(order("demo", "Nuevo"), NOW);
    const data = (await (await s.get(`/panel/pedidos.json?desde=${id1}`)).json()) as { last: number; orders: { id: number; html: string }[] };
    expect(data.orders.map((o) => o.id)).toEqual([id2]);
    expect(data.last).toBe(id2);
    expect(data.orders[0]!.html).toContain("Nuevo");

    const none = (await (await s.get(`/panel/pedidos.json?desde=${id2}`)).json()) as { last: number; orders: unknown[] };
    expect(none).toEqual({ last: id2, orders: [] });
  });
});

describe("estados del pedido", () => {
  const recent = () => store.saveSession({ phone: "5491122223333", tenantId: "demo", state: "menu", cart: [], updatedAt: NOW - HOUR });

  it("un toque avanza el pedido y le avisa al cliente", async () => {
    const id = store.saveOrder(order("demo", "Marta"), NOW - HOUR);
    recent();
    const s = await session();
    let html = await (await s.get("/panel/pedidos")).text();
    expect(html).toContain("Empezar a preparar");
    expect(html).toContain(`action="/panel/pedidos/${id}/estado"`);

    const res = await s.post(`/panel/pedidos/${id}/estado`, { from: "nuevo" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/panel/pedidos?aviso=enviado#p${id}`);
    expect(sent).toEqual([{ tenant: "demo", to: "5491122223333", text: `👨‍🍳 Ya estamos preparando tu pedido #${id}.` }]);

    html = await (await s.get("/panel/pedidos?aviso=enviado")).text();
    expect(html).toContain("En preparación");
    expect(html).toContain("Marcar listo");
    expect(html).toContain("Cliente avisado por WhatsApp");
    expect(html).toContain("Le avisamos al cliente");

    // Repetir el mismo toque (doble clic o pantalla vieja) no hace nada.
    const again = await s.post(`/panel/pedidos/${id}/estado`, { from: "nuevo" });
    expect(again.headers.get("location")).toBe(`/panel/pedidos?aviso=ya-cambio#p${id}`);
    expect(sent).toHaveLength(1);
  });

  it("fuera de las 24 h deja el aviso pendiente con un link para avisar a mano", async () => {
    const id = store.saveOrder(order("demo", "Marta"), NOW - 2 * HOUR);
    store.saveSession({ phone: "5491122223333", tenantId: "demo", state: "menu", cart: [], updatedAt: NOW - 25 * HOUR });
    const s = await session();
    const res = await s.post(`/panel/pedidos/${id}/estado`, { from: "nuevo" });
    expect(res.headers.get("location")).toBe(`/panel/pedidos?aviso=pendiente#p${id}`);
    expect(sent).toEqual([]);
    const html = await (await s.get("/panel/pedidos")).text();
    expect(html).toContain("Aviso pendiente");
    expect(html).toContain("https://wa.me/5491122223333?text=");
  });

  it("cancelar pide confirmación, avisa al cliente y deja el pedido sin botones", async () => {
    const id = store.saveOrder(order("demo", "Marta"), NOW - HOUR);
    recent();
    const s = await session();
    let html = await (await s.get("/panel/pedidos")).text();
    expect(html).toContain('name="to" value="cancelado"');
    expect(html).toContain(`data-confirm="¿Cancelar el pedido #${id}?`);

    const res = await s.post(`/panel/pedidos/${id}/estado`, { from: "nuevo", to: "cancelado" });
    expect(res.headers.get("location")).toBe(`/panel/pedidos?aviso=enviado#p${id}`);
    expect(sent).toEqual([{ tenant: "demo", to: "5491122223333", text: `Tu pedido #${id} en Pizzería Don Leo fue cancelado. Si tenés dudas, escribinos por acá.` }]);
    expect(store.getOrder("demo", id)!.status).toBe("cancelado");

    html = await (await s.get("/panel/pedidos")).text();
    expect(html).toContain("st-cancelado");
    expect(html).toContain(">Cancelado<");
    expect(html).not.toContain('value="cancelado"');
    expect(html).not.toContain("Empezar a preparar");

    // Ni repetir la cancelación ni avanzarlo con una pantalla vieja.
    expect((await s.post(`/panel/pedidos/${id}/estado`, { from: "nuevo", to: "cancelado" })).headers.get("location")).toBe(`/panel/pedidos?aviso=ya-cambio#p${id}`);
    expect((await s.post(`/panel/pedidos/${id}/estado`, { from: "nuevo" })).headers.get("location")).toBe(`/panel/pedidos?aviso=ya-cambio#p${id}`);
    expect(sent).toHaveLength(1);
  });

  it("un pedido entregado no muestra Cancelar ni se puede cancelar", async () => {
    const id = store.saveOrder(order("demo", "Marta"), NOW - HOUR);
    store.setOrderStatus("demo", id, "nuevo", "entregado");
    const s = await session();
    expect(await (await s.get("/panel/pedidos")).text()).not.toContain('value="cancelado"');
    const res = await s.post(`/panel/pedidos/${id}/estado`, { from: "entregado", to: "cancelado" });
    expect(res.headers.get("location")).toBe(`/panel/pedidos?aviso=ya-cambio#p${id}`);
    expect(store.getOrder("demo", id)!.status).toBe("entregado");
    // Cualquier otro destino se rechaza.
    expect((await s.post(`/panel/pedidos/${id}/estado`, { from: "entregado", to: "nuevo" })).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("el JSON en vivo trae el botón con el token anti-CSRF y no deja tocar pedidos ajenos", async () => {
    const id = store.saveOrder(order("demo", "Marta"), NOW);
    const s = await session();
    const data = (await (await s.get("/panel/pedidos.json?desde=0")).json()) as { orders: { html: string }[] };
    expect(data.orders[0]!.html).toContain(`value="${s.csrf}"`);

    const ana = await session("ana");
    expect((await ana.post(`/panel/pedidos/${id}/estado`, { from: "nuevo" })).status).toBe(404);
    expect(store.getOrder("demo", id)!.status).toBe("nuevo");
    expect(sent).toEqual([]);
  });
});

describe("carta", () => {
  it("marca agotado con un toque y el bot deja de mostrarlo", async () => {
    const s = await session();
    expect((await s.post("/panel/carta/napo/disponible", { available: "0" })).status).toBe(303);
    const t = store.getTenant("demo")!;
    expect(t.products.find((p) => p.id === "napo")!.available).toBe(false);
    expect(menuText(t)).not.toContain("Napolitana");
    await s.post("/panel/carta/napo/disponible", { available: "1" });
    expect(store.getTenant("demo")!.products.find((p) => p.id === "napo")!.available).toBe(true);
  });

  it("alta, edición y baja de productos", async () => {
    const s = await session();
    const nuevo = await s.post("/panel/carta/nuevo", { name: "Flan casero", price: "$ 3.500", category: "Postres", available: "1" });
    expect(nuevo.status).toBe(303);
    expect(store.getTenant("demo")!.products.find((p) => p.id === "flan-casero")).toMatchObject({ price: 3500, category: "Postres", available: true });

    await s.post("/panel/carta/flan-casero/editar", { name: "Flan con dulce", price: "4000", category: "Postres" });
    expect(store.getTenant("demo")!.products.find((p) => p.id === "flan-casero")).toMatchObject({ name: "Flan con dulce", price: 4000, available: false });

    const malo = await s.post("/panel/carta/nuevo", { name: "Algo", price: "12,50" });
    expect(malo.status).toBe(400);
    expect(await malo.text()).toContain("número entero de pesos");

    await s.post("/panel/carta/flan-casero/borrar");
    expect(store.getTenant("demo")!.products.find((p) => p.id === "flan-casero")).toBeUndefined();
  });

  it("no deja tocar productos de otro comercio ni borrar el último", async () => {
    const s = await session("ana");
    for (const id of ["muzza", "napo", "fuga", "emp", "empj"]) store.deleteProduct("otro", id);
    expect((await s.post("/panel/carta/coca/borrar")).status).toBe(400);
    expect(store.getTenant("otro")!.products).toHaveLength(1);
    // Ana solo ve su comercio: su carta ya no tiene "muzza", aunque Don Leo sí.
    expect((await s.post("/panel/carta/muzza/disponible", { available: "0" })).status).toBe(404);
    expect(store.getTenant("demo")!.products.find((p) => p.id === "muzza")!.available).toBe(true);
  });
});

describe("ajustes", () => {
  const ok = {
    h_fri_0: "12:00", h_fri_1: "15:00", h_fri_2: "20:00", h_fri_3: "01:00",
    deliveryEnabled: "1", deliveryFee: "2.000", deliveryMin: "8000", pickup: "1",
    payments: "Efectivo\r\nTransferencia\r\n", welcome: "¡Hola! <script>", closedMessage: "",
  };

  it("guarda horarios, envío, pagos y bienvenida", async () => {
    const s = await session();
    expect((await s.post("/panel/ajustes", ok)).status).toBe(303);
    const t = store.getTenant("demo")!;
    expect(t.hours).toEqual({ fri: [["12:00", "15:00"], ["20:00", "01:00"]] });
    expect(t.delivery).toEqual({ enabled: true, fee: 2000, minOrder: 8000 });
    expect(t.payments).toEqual(["Efectivo", "Transferencia"]);
    expect(t.welcome).toBe("¡Hola! <script>");
    expect(t.closedMessage).toBeUndefined();
    const html = await (await s.get("/panel/ajustes")).text();
    expect(html).toContain("¡Hola! &lt;script&gt;");
    expect(html).toContain('value="20:00"');
  });

  it("no guarda datos inválidos y explica qué revisar", async () => {
    const s = await session();
    const res = await s.post("/panel/ajustes", { ...ok, h_fri_3: "" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Revisá el horario del viernes");
    expect(store.getTenant("demo")!.hours).toBeUndefined();
    expect((await s.post("/panel/ajustes", { ...ok, deliveryEnabled: "", pickup: "" })).status).toBe(400);
    expect((await s.post("/panel/ajustes", { ...ok, payments: " \n " })).status).toBe(400);
  });

  it("abierto siempre borra los horarios", () => {
    const withHours = { ...base, hours: { mon: [["10:00", "20:00"]] as [string, string][] } };
    const r = parseSettings({ ...ok, alwaysOpen: "1" }, withHours);
    expect(r.changes?.hours).toBeUndefined();
    expect(r.error).toBeUndefined();
  });
});

describe("ayudas de formularios", () => {
  it("pesos enteros y ids de producto", () => {
    expect(parsePesos("$ 10.500")).toBe(10500);
    expect(parsePesos("10,5")).toBeUndefined();
    expect(parsePesos("-3")).toBeUndefined();
    expect(productId("Empanada de jamón y queso", new Set())).toBe("empanada-de-jamon-y-queso");
    expect(productId("Coca", new Set(["coca", "coca-2"]))).toBe("coca-3");
  });
});
