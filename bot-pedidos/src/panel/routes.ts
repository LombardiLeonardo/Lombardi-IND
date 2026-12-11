import express, { type NextFunction, type Request, type Response } from "express";
import type { Tenant } from "../core/types.js";
import type { Sender } from "../bot.js";
import type { Store } from "../db.js";
import { advanceOrder, cancelOrder } from "../status.js";
import { CSS, JS } from "./assets.js";
import { DUMMY_HASH, LoginLimiter, newToken, tokenHash, verifyPassword } from "./auth.js";
import { parseProduct, parseSettings, productId, productToForm, settingsToForm, type Body } from "./forms.js";
import type { Html } from "./html.js";
import { loginPage, menuPage, notFoundPage, orderCard, ordersPage, productPage, settingsPage, type PageCtx } from "./views.js";

const COOKIE = "panel_sesion";
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const ORDERS_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface PanelOptions {
  /** Cookie solo por HTTPS. Activado en producción. */
  secureCookie?: boolean;
  /** Reloj inyectable para los tests. */
  now?: () => number;
  limiter?: LoginLimiter;
  /** Cómo se le escribe a un cliente por WhatsApp desde este comercio (avisos de estado). */
  senderFor?: (t: Tenant) => Sender;
}

const noSender: Sender = async () => {
  throw new Error("El panel no tiene configurado el envío por WhatsApp");
};

interface Auth { tenant: Tenant; csrf: string; token: string }

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.header("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

const send = (res: Response, body: Html, status = 200) => res.status(status).type("html").send(body.value);

export function panelRouter(store: Store, opts: PanelOptions = {}): express.Router {
  const now = opts.now ?? Date.now;
  const limiter = opts.limiter ?? new LoginLimiter();
  const r = express.Router();
  r.use(express.urlencoded({ extended: false, limit: "50kb" }));

  // Cabeceras de seguridad para todo el panel.
  r.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Cache-Control": "no-store",
    });
    next();
  });

  r.get("/estilos.css", (_req, res) => res.type("css").set("Cache-Control", "public, max-age=3600").send(CSS));
  r.get("/app.js", (_req, res) => res.type("js").set("Cache-Control", "public, max-age=3600").send(JS));

  const setCookie = (res: Response, value: string, maxAgeMs: number) =>
    res.append(
      "Set-Cookie",
      `${COOKIE}=${value}; Path=/panel; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${opts.secureCookie ? "; Secure" : ""}`,
    );

  // ---------- Login ----------

  r.get("/login", (_req, res) => send(res, loginPage()));

  r.post("/login", async (req, res) => {
    const b = (req.body ?? {}) as Body;
    const username = typeof b.username === "string" ? b.username.trim().toLowerCase() : "";
    const password = typeof b.password === "string" ? b.password : "";
    const key = `${req.ip}|${username}`;
    if (limiter.blocked(key, now())) return send(res, loginPage("Demasiados intentos. Esperá 15 minutos y probá de nuevo.", username), 429);

    const user = store.getPanelUser(username);
    // Calculamos el hash igual aunque el usuario no exista, para no revelar cuáles existen.
    const ok = (await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH)) && !!user;
    if (!ok || !store.getTenant(user.tenantId)) {
      limiter.fail(key, now());
      return send(res, loginPage("Usuario o contraseña incorrectos.", username), 401);
    }
    limiter.reset(key);
    const token = newToken();
    store.createPanelSession(tokenHash(token), user.username, newToken(), now() + SESSION_MS);
    setCookie(res, token, SESSION_MS);
    res.redirect(303, "/panel/pedidos");
  });

  // ---------- Desde acá, todo requiere sesión ----------

  r.use((req: Request, res: Response, next: NextFunction) => {
    const token = readCookie(req, COOKIE);
    const session = token ? store.getPanelSession(tokenHash(token), now()) : undefined;
    const tenant = session && store.getTenant(session.tenantId);
    if (!token || !session || !tenant) {
      if (req.path.endsWith(".json")) return res.status(401).json({ error: "sesion" });
      return res.redirect(303, "/panel/login");
    }
    res.locals.auth = { tenant, csrf: session.csrf, token } satisfies Auth;
    // Todo POST lleva el token anti-CSRF de la sesión.
    if (req.method === "POST" && (req.body as Body | undefined)?._csrf !== session.csrf) {
      return res.status(403).type("text").send("El formulario venció. Volvé atrás y recargá la página.");
    }
    next();
  });

  const auth = (res: Response) => res.locals.auth as Auth;
  const ctx = (res: Response, section: PageCtx["section"]): PageCtx => ({ tenant: auth(res).tenant, csrf: auth(res).csrf, section });

  r.post("/salir", (_req, res) => {
    store.deletePanelSession(tokenHash(auth(res).token));
    setCookie(res, "", 0);
    res.redirect(303, "/panel/login");
  });

  r.get("/", (_req, res) => res.redirect(303, "/panel/pedidos"));

  // ---------- Pedidos ----------

  r.get("/pedidos", (req, res) => {
    const t = auth(res).tenant;
    const orders = store.listOrders(t.id, { since: now() - ORDERS_WINDOW_MS });
    send(res, ordersPage(ctx(res, "pedidos"), orders, store.lastOrderId(t.id), String(req.query.aviso ?? "")));
  });

  // Un toque avanza el pedido al estado siguiente (o lo cancela, con to=cancelado) y le avisa al cliente.
  r.post("/pedidos/:id/estado", async (req, res) => {
    const t = auth(res).tenant;
    const id = Number(req.params.id);
    const { from, to } = req.body as Body;
    if (!Number.isInteger(id) || typeof from !== "string" || (to !== undefined && to !== "cancelado")) {
      return send(res, notFoundPage(ctx(res, "pedidos")), 404);
    }
    const change = to === "cancelado" ? cancelOrder : advanceOrder;
    const r = await change(store, (opts.senderFor ?? (() => noSender))(t), t, id, from, now());
    if (!r.ok && r.reason === "no-existe") return send(res, notFoundPage(ctx(res, "pedidos")), 404);
    res.redirect(303, `/panel/pedidos?aviso=${r.ok ? r.notice : "ya-cambio"}#p${id}`);
  });

  r.get("/pedidos.json", (req, res) => {
    const t = auth(res).tenant;
    const afterId = Number(req.query.desde) || 0;
    const orders = store.listOrders(t.id, { afterId, since: now() - ORDERS_WINDOW_MS, limit: 50 });
    res.json({ last: Math.max(afterId, ...orders.map((o) => o.id)), orders: orders.map((o) => ({ id: o.id, html: orderCard(t, o, auth(res).csrf).value })) });
  });

  // ---------- Carta ----------

  r.get("/carta", (req, res) => {
    const msg = req.query.ok === "borrado" ? "Producto borrado." : req.query.ok === "guardado" ? "Producto guardado." : undefined;
    send(res, menuPage(ctx(res, "carta"), msg));
  });

  r.get("/carta/nuevo", (_req, res) => send(res, productPage(ctx(res, "carta"), productToForm())));

  r.post("/carta/nuevo", (req, res) => {
    const t = auth(res).tenant;
    const { form, data, error } = parseProduct(req.body as Body);
    if (!data) return send(res, productPage(ctx(res, "carta"), form, undefined, error), 400);
    store.upsertProduct(t.id, { id: productId(data.name, new Set(t.products.map((p) => p.id))), ...data });
    res.redirect(303, "/panel/carta?ok=guardado");
  });

  const findProduct = (res: Response, id: string) => auth(res).tenant.products.find((p) => p.id === id);

  r.get("/carta/:id/editar", (req, res) => {
    const p = findProduct(res, req.params.id);
    if (!p) return send(res, notFoundPage(ctx(res, "carta")), 404);
    send(res, productPage(ctx(res, "carta"), productToForm(p), p.id));
  });

  r.post("/carta/:id/editar", (req, res) => {
    const p = findProduct(res, req.params.id);
    if (!p) return send(res, notFoundPage(ctx(res, "carta")), 404);
    const { form, data, error } = parseProduct(req.body as Body);
    if (!data) return send(res, productPage(ctx(res, "carta"), form, p.id, error), 400);
    store.upsertProduct(auth(res).tenant.id, { id: p.id, ...data });
    res.redirect(303, "/panel/carta?ok=guardado");
  });

  r.post("/carta/:id/disponible", (req, res) => {
    const p = findProduct(res, req.params.id);
    if (!p) return send(res, notFoundPage(ctx(res, "carta")), 404);
    store.setProductAvailable(auth(res).tenant.id, p.id, (req.body as Body).available === "1");
    res.redirect(303, "/panel/carta");
  });

  r.post("/carta/:id/borrar", (req, res) => {
    const t = auth(res).tenant;
    const p = findProduct(res, req.params.id);
    if (!p) return send(res, notFoundPage(ctx(res, "carta")), 404);
    // El bot necesita al menos un producto en la carta.
    if (t.products.length === 1) {
      return send(res, productPage(ctx(res, "carta"), productToForm(p), p.id, "No podés borrar el último producto. Marcalo agotado o agregá otro antes."), 400);
    }
    store.deleteProduct(t.id, p.id);
    res.redirect(303, "/panel/carta?ok=borrado");
  });

  // ---------- Ajustes ----------

  r.get("/ajustes", (req, res) => {
    const ok = req.query.ok === "1" ? "Ajustes guardados." : undefined;
    send(res, settingsPage(ctx(res, "ajustes"), settingsToForm(auth(res).tenant), { ok }));
  });

  r.post("/ajustes", (req, res) => {
    const t = auth(res).tenant;
    const { form, changes, error } = parseSettings(req.body as Body, t);
    if (!changes) return send(res, settingsPage(ctx(res, "ajustes"), form, { error }), 400);
    store.updateTenantSettings(t.id, changes);
    res.redirect(303, "/panel/ajustes?ok=1");
  });

  r.use((_req, res) => send(res, notFoundPage(ctx(res, "pedidos")), 404));

  return r;
}
