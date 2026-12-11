import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { TenantSchema, type Order, type Product, type Session, type Tenant } from "./core/types.js";

interface TenantRow { id: string; config: string }
interface ProductRow { id: string; name: string; price: number; category: string; description: string | null; available: number }
interface OrderRow { id: number; data: string; status: string; created_at: number; n_status: string | null; n_result: string | null; n_text: string | null }

/** Cómo terminó el aviso al cliente: mandado, pendiente (fuera de la ventana de 24 h) o fallido. */
export type NoticeResult = "enviado" | "pendiente" | "error";
/** Último aviso de cambio de estado que se intentó mandar al cliente. */
export interface OrderNotice { status: string; result: NoticeResult; text: string }
/** Pedido tal como lo ve el panel. */
export interface StoredOrder { id: number; status: string; createdAt: number; order: Order; notice?: OrderNotice }
export interface PanelUser { username: string; tenantId: string; passwordHash: string }
export interface PanelSession { username: string; tenantId: string; csrf: string; expiresAt: number }

export class Store {
  private db: Database.Database;

  constructor(file = "data/bot.db") {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY,
        phone_number_id TEXT NOT NULL UNIQUE,
        config TEXT NOT NULL -- ajustes del comercio en JSON, sin productos
      );
      CREATE TABLE IF NOT EXISTS products (
        tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        price INTEGER NOT NULL,
        category TEXT NOT NULL,
        description TEXT,
        available INTEGER NOT NULL DEFAULT 1,
        position INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, id)
      );
      CREATE TABLE IF NOT EXISTS sessions (
        tenant_id TEXT NOT NULL,
        phone TEXT NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, phone)
      );
      CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        phone TEXT NOT NULL,
        total INTEGER NOT NULL,
        data TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'nuevo',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orders_tenant ON orders (tenant_id, created_at);
      -- Avisos al cliente por cada cambio de estado. "pendiente" = no se mandó porque pasaron
      -- más de 24 h desde su último mensaje (WhatsApp solo deja escribir libre dentro de esa ventana).
      CREATE TABLE IF NOT EXISTS order_notices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        result TEXT NOT NULL CHECK (result IN ('enviado', 'pendiente', 'error')),
        text TEXT NOT NULL,
        detail TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_notices_order ON order_notices (order_id);
      -- Meta reintenta los webhooks: guardamos los ids ya procesados para no duplicar pedidos.
      CREATE TABLE IF NOT EXISTS processed_messages (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
      -- Usuarios del panel. El nombre de usuario es único en todo el sistema.
      CREATE TABLE IF NOT EXISTS panel_users (
        username TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
        password_hash TEXT NOT NULL
      );
      -- Guardamos el hash del token de sesión, nunca el token en sí.
      CREATE TABLE IF NOT EXISTS panel_sessions (
        token_hash TEXT PRIMARY KEY,
        username TEXT NOT NULL REFERENCES panel_users (username) ON DELETE CASCADE,
        csrf TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);
  }

  // ---------- Comercios ----------

  /** Carga un comercio solo si todavía no existe (no pisa lo editado desde el panel). */
  seedTenant(t: Tenant): boolean {
    if (this.db.prepare("SELECT 1 FROM tenants WHERE id = ?").get(t.id)) return false;
    const { products, ...config } = t;
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO tenants (id, phone_number_id, config) VALUES (?, ?, ?)").run(t.id, t.phoneNumberId, JSON.stringify(config));
      products.forEach((p) => this.insertProduct(t.id, p, this.nextPosition(t.id)));
    })();
    return true;
  }

  getTenant(id: string): Tenant | undefined {
    return this.loadTenant(this.db.prepare("SELECT id, config FROM tenants WHERE id = ?").get(id) as TenantRow | undefined);
  }

  getTenantByPhoneId(phoneNumberId: string): Tenant | undefined {
    return this.loadTenant(
      this.db.prepare("SELECT id, config FROM tenants WHERE phone_number_id = ?").get(phoneNumberId) as TenantRow | undefined,
    );
  }

  listTenants(): Tenant[] {
    const rows = this.db.prepare("SELECT id, config FROM tenants ORDER BY id").all() as TenantRow[];
    return rows.map((r) => this.loadTenant(r)!);
  }

  /** Actualiza ajustes (horarios, envío, pagos, mensajes...). Valida todo antes de guardar. */
  updateTenantSettings(id: string, changes: Partial<Omit<Tenant, "id" | "products">>): Tenant {
    const current = this.getTenant(id);
    if (!current) throw new Error(`Comercio inexistente: ${id}`);
    const { products, ...rest } = current;
    const next = TenantSchema.parse({ ...rest, ...changes, id, products });
    const { products: _omit, ...config } = next;
    this.db.prepare("UPDATE tenants SET phone_number_id = ?, config = ? WHERE id = ?").run(next.phoneNumberId, JSON.stringify(config), id);
    return next;
  }

  // ---------- Productos ----------

  private nextPosition(tenantId: string): number {
    const r = this.db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS n FROM products WHERE tenant_id = ?").get(tenantId) as { n: number };
    return r.n;
  }

  private insertProduct(tenantId: string, p: Product, position: number): void {
    this.db
      .prepare("INSERT INTO products (tenant_id, id, name, price, category, description, available, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(tenantId, p.id, p.name, p.price, p.category, p.description ?? null, p.available ? 1 : 0, position);
  }

  /** Crea el producto o, si el id ya existe, actualiza sus datos manteniendo el orden. */
  upsertProduct(tenantId: string, p: Product): void {
    const exists = this.db.prepare("SELECT 1 FROM products WHERE tenant_id = ? AND id = ?").get(tenantId, p.id);
    if (!exists) return this.insertProduct(tenantId, p, this.nextPosition(tenantId));
    this.db
      .prepare("UPDATE products SET name = ?, price = ?, category = ?, description = ?, available = ? WHERE tenant_id = ? AND id = ?")
      .run(p.name, p.price, p.category, p.description ?? null, p.available ? 1 : 0, tenantId, p.id);
  }

  setProductAvailable(tenantId: string, productId: string, available: boolean): boolean {
    return this.db.prepare("UPDATE products SET available = ? WHERE tenant_id = ? AND id = ?").run(available ? 1 : 0, tenantId, productId).changes === 1;
  }

  deleteProduct(tenantId: string, productId: string): boolean {
    return this.db.prepare("DELETE FROM products WHERE tenant_id = ? AND id = ?").run(tenantId, productId).changes === 1;
  }

  private loadTenant(row: TenantRow | undefined): Tenant | undefined {
    if (!row) return undefined;
    const rows = this.db
      .prepare("SELECT id, name, price, category, description, available FROM products WHERE tenant_id = ? ORDER BY position")
      .all(row.id) as ProductRow[];
    // La carta numerada agrupa por categoría: ordenamos por orden de primera aparición de cada una.
    const order = [...new Set(rows.map((r) => r.category))];
    rows.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
    const products = rows.map((r) => ({
      id: r.id, name: r.name, price: r.price, category: r.category,
      description: r.description ?? undefined, available: r.available === 1,
    }));
    return TenantSchema.parse({ ...JSON.parse(row.config), products });
  }

  // ---------- Sesiones y pedidos ----------

  getSession(tenantId: string, phone: string): Session | undefined {
    const row = this.db
      .prepare("SELECT data FROM sessions WHERE tenant_id = ? AND phone = ?")
      .get(tenantId, phone) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as Session) : undefined;
  }

  saveSession(s: Session): void {
    this.db
      .prepare(
        `INSERT INTO sessions (tenant_id, phone, data, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (tenant_id, phone) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(s.tenantId, s.phone, JSON.stringify(s), s.updatedAt);
  }

  saveOrder(o: Order, now = Date.now()): number {
    const r = this.db
      .prepare("INSERT INTO orders (tenant_id, phone, total, data, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(o.tenantId, o.phone, o.total, JSON.stringify(o), now);
    return Number(r.lastInsertRowid);
  }

  private static ORDER_SELECT = `
    SELECT o.id, o.data, o.status, o.created_at, n.status AS n_status, n.result AS n_result, n.text AS n_text
    FROM orders o LEFT JOIN order_notices n ON n.id = (SELECT MAX(id) FROM order_notices WHERE order_id = o.id)`;

  private static toStored(r: OrderRow): StoredOrder {
    const notice = r.n_status && r.n_result && r.n_text !== null ? { status: r.n_status, result: r.n_result as NoticeResult, text: r.n_text } : undefined;
    return { id: r.id, status: r.status, createdAt: r.created_at, order: JSON.parse(r.data) as Order, ...(notice && { notice }) };
  }

  /** Pedidos del comercio desde `since` (ms), o posteriores a `afterId`. Los más nuevos primero. */
  listOrders(tenantId: string, opts: { since?: number; afterId?: number; limit?: number } = {}): StoredOrder[] {
    const rows = this.db
      .prepare(`${Store.ORDER_SELECT} WHERE o.tenant_id = ? AND o.created_at >= ? AND o.id > ? ORDER BY o.id DESC LIMIT ?`)
      .all(tenantId, opts.since ?? 0, opts.afterId ?? 0, opts.limit ?? 200) as OrderRow[];
    return rows.map(Store.toStored);
  }

  /** Un pedido, solo si es de ese comercio. */
  getOrder(tenantId: string, id: number): StoredOrder | undefined {
    const r = this.db.prepare(`${Store.ORDER_SELECT} WHERE o.tenant_id = ? AND o.id = ?`).get(tenantId, id) as OrderRow | undefined;
    return r && Store.toStored(r);
  }

  /** Cambia el estado solo si sigue siendo `from`: un doble toque o dos celulares no lo avanzan dos veces. */
  setOrderStatus(tenantId: string, id: number, from: string, to: string): boolean {
    return this.db.prepare("UPDATE orders SET status = ? WHERE tenant_id = ? AND id = ? AND status = ?").run(to, tenantId, id, from).changes === 1;
  }

  saveNotice(orderId: number, n: OrderNotice & { detail?: string }, now = Date.now()): void {
    this.db
      .prepare("INSERT INTO order_notices (order_id, status, result, text, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(orderId, n.status, n.result, n.text, n.detail ?? null, now);
  }

  /**
   * Cuándo nos escribió el cliente por última vez (ms), para la ventana de 24 h de WhatsApp.
   * La sesión se actualiza solo con mensajes entrantes, así que su updated_at es justo eso.
   */
  lastInboundAt(tenantId: string, phone: string): number | undefined {
    const r = this.db.prepare("SELECT updated_at FROM sessions WHERE tenant_id = ? AND phone = ?").get(tenantId, phone) as { updated_at: number } | undefined;
    return r?.updated_at;
  }

  /** Id del último pedido del comercio (0 si no hay). */
  lastOrderId(tenantId: string): number {
    const r = this.db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM orders WHERE tenant_id = ?").get(tenantId) as { n: number };
    return r.n;
  }

  // ---------- Panel: usuarios y sesiones ----------

  /** Crea el usuario o le cambia la contraseña (y lo desloguea de todos lados). */
  setPanelUser(tenantId: string, username: string, passwordHash: string): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM panel_sessions WHERE username = ?").run(username);
      this.db
        .prepare(
          `INSERT INTO panel_users (username, tenant_id, password_hash) VALUES (?, ?, ?)
           ON CONFLICT (username) DO UPDATE SET tenant_id = excluded.tenant_id, password_hash = excluded.password_hash`,
        )
        .run(username, tenantId, passwordHash);
    })();
  }

  getPanelUser(username: string): PanelUser | undefined {
    const r = this.db.prepare("SELECT username, tenant_id, password_hash FROM panel_users WHERE username = ?").get(username) as
      | { username: string; tenant_id: string; password_hash: string }
      | undefined;
    return r && { username: r.username, tenantId: r.tenant_id, passwordHash: r.password_hash };
  }

  createPanelSession(tokenHash: string, username: string, csrf: string, expiresAt: number): void {
    this.db.prepare("INSERT INTO panel_sessions (token_hash, username, csrf, expires_at) VALUES (?, ?, ?, ?)").run(tokenHash, username, csrf, expiresAt);
  }

  getPanelSession(tokenHash: string, now = Date.now()): PanelSession | undefined {
    const r = this.db
      .prepare(
        `SELECT s.username, u.tenant_id, s.csrf, s.expires_at FROM panel_sessions s
         JOIN panel_users u ON u.username = s.username WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(tokenHash, now) as { username: string; tenant_id: string; csrf: string; expires_at: number } | undefined;
    return r && { username: r.username, tenantId: r.tenant_id, csrf: r.csrf, expiresAt: r.expires_at };
  }

  deletePanelSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM panel_sessions WHERE token_hash = ?").run(tokenHash);
  }

  /** Devuelve true si el mensaje es nuevo (y lo marca como visto). */
  markProcessed(messageId: string, now = Date.now()): boolean {
    const r = this.db
      .prepare("INSERT OR IGNORE INTO processed_messages (id, created_at) VALUES (?, ?)")
      .run(messageId, now);
    return r.changes === 1;
  }

  /** Limpieza periódica de ids viejos y sesiones inactivas. */
  purge(olderThanMs = 7 * 24 * 60 * 60 * 1000, now = Date.now()): void {
    this.db.prepare("DELETE FROM processed_messages WHERE created_at < ?").run(now - olderThanMs);
    this.db.prepare("DELETE FROM sessions WHERE updated_at < ?").run(now - olderThanMs);
    this.db.prepare("DELETE FROM panel_sessions WHERE expires_at < ?").run(now);
  }

  close(): void {
    this.db.close();
  }
}
