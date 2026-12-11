import { beforeEach, describe, expect, it } from "vitest";
import demo from "../src/config/tenants/demo.json" with { type: "json" };
import { TenantSchema, type Order } from "../src/core/types.js";
import { Store } from "../src/db.js";
import { advanceOrder, canCancel, cancelOrder, insideWindow, nextStatus, statusMessage } from "../src/status.js";

const t = TenantSchema.parse(demo);
const other = TenantSchema.parse({ ...demo, id: "otro", name: "Rotisería Otra", phoneNumberId: "111" });
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-11-21T20:00:00Z");
const PHONE = "5491122223333";

const order = (deliveryType: "delivery" | "pickup" = "delivery"): Order => ({
  tenantId: "demo", phone: PHONE, customerName: "Marta", items: [{ productId: "muzza", name: "Pizza Muzzarella", unitPrice: 9000, qty: 1 }],
  deliveryType, address: deliveryType === "delivery" ? "Av. Siempreviva 742" : undefined, payment: "Efectivo", subtotal: 9000, fee: 0, total: 9000,
});

let store: Store;
let sent: { to: string; text: string }[];
const send = async (to: string, text: string) => void sent.push({ to, text });
/** Simula que el cliente nos escribió por última vez en `at`. */
const lastMessage = (at: number) => store.saveSession({ phone: PHONE, tenantId: "demo", state: "menu", cart: [], updatedAt: at });

beforeEach(() => {
  store = new Store(":memory:");
  store.seedTenant(t);
  store.seedTenant(other);
  sent = [];
});

describe("estados del pedido", () => {
  it("van en orden y el último no tiene siguiente", () => {
    expect(nextStatus("nuevo")).toBe("preparando");
    expect(nextStatus("preparando")).toBe("listo");
    expect(nextStatus("listo")).toBe("entregado");
    expect(nextStatus("entregado")).toBeUndefined();
    expect(nextStatus("cualquiera")).toBeUndefined();
    expect(nextStatus("cancelado")).toBeUndefined();
  });

  it("solo se cancela antes de entregar", () => {
    expect(["nuevo", "preparando", "listo"].every(canCancel)).toBe(true);
    expect(canCancel("entregado")).toBe(false);
    expect(canCancel("cancelado")).toBe(false);
    expect(canCancel("cualquiera")).toBe(false);
  });

  it("los textos cambian según envío o retiro", () => {
    expect(statusMessage(t, 7, order(), "preparando")).toBe("👨‍🍳 Ya estamos preparando tu pedido #7.");
    expect(statusMessage(t, 7, order("delivery"), "listo")).toContain("sale para tu casa");
    expect(statusMessage(t, 7, order("pickup"), "listo")).toContain("Ya podés pasar a buscarlo");
    expect(statusMessage(t, 7, order(), "entregado")).toContain("Gracias por elegir Pizzería Don Leo");
    expect(statusMessage(t, 7, order(), "nuevo")).toBeUndefined();
    expect(statusMessage(t, 7, order(), "cancelado")).toBe("Tu pedido #7 en Pizzería Don Leo fue cancelado. Si tenés dudas, escribinos por acá.");
  });

  it("ventana de 24 h con margen", () => {
    expect(insideWindow(undefined, NOW)).toBe(false);
    expect(insideWindow(NOW - HOUR, NOW)).toBe(true);
    expect(insideWindow(NOW - 24 * HOUR + 10 * 60 * 1000, NOW)).toBe(true);
    expect(insideWindow(NOW - 24 * HOUR + 60 * 1000, NOW)).toBe(false);
    expect(insideWindow(NOW - 30 * HOUR, NOW)).toBe(false);
  });
});

describe("avanzar un pedido", () => {
  it("recorre todos los estados y avisa al cliente en cada paso", async () => {
    const id = store.saveOrder(order(), NOW - HOUR);
    lastMessage(NOW - HOUR);
    for (const [from, to] of [["nuevo", "preparando"], ["preparando", "listo"], ["listo", "entregado"]] as const) {
      expect(await advanceOrder(store, send, t, id, from, NOW)).toEqual({ ok: true, status: to, notice: "enviado" });
    }
    expect(sent.map((m) => m.to)).toEqual([PHONE, PHONE, PHONE]);
    expect(sent[1]!.text).toBe(`🛵 Tu pedido #${id} está listo y sale para tu casa.`);
    const stored = store.getOrder("demo", id)!;
    expect(stored.status).toBe("entregado");
    expect(stored.notice).toMatchObject({ status: "entregado", result: "enviado" });
    expect(await advanceOrder(store, send, t, id, "entregado", NOW)).toEqual({ ok: false, reason: "ya-cambio" });
  });

  it("fuera de la ventana de 24 h no manda nada y deja el aviso pendiente", async () => {
    const id = store.saveOrder(order("pickup"), NOW - 30 * HOUR);
    lastMessage(NOW - 30 * HOUR);
    expect(await advanceOrder(store, send, t, id, "nuevo", NOW)).toEqual({ ok: true, status: "preparando", notice: "pendiente" });
    expect(sent).toEqual([]);
    expect(store.getOrder("demo", id)).toMatchObject({ status: "preparando", notice: { result: "pendiente", text: `👨‍🍳 Ya estamos preparando tu pedido #${id}.` } });
  });

  it("si no hay registro del último mensaje, también queda pendiente", async () => {
    const id = store.saveOrder(order(), NOW);
    expect((await advanceOrder(store, send, t, id, "nuevo", NOW)) as object).toMatchObject({ notice: "pendiente" });
    expect(sent).toEqual([]);
  });

  it("si Meta falla, el estado se guarda igual y el aviso queda como error", async () => {
    const id = store.saveOrder(order(), NOW);
    lastMessage(NOW - HOUR);
    const failing = async () => { throw new Error("WhatsApp API 500"); };
    expect(await advanceOrder(store, failing, t, id, "nuevo", NOW)).toEqual({ ok: true, status: "preparando", notice: "error" });
    expect(store.getOrder("demo", id)).toMatchObject({ status: "preparando", notice: { result: "error" } });
  });

  it("un doble toque no avanza dos veces ni manda dos avisos", async () => {
    const id = store.saveOrder(order(), NOW);
    lastMessage(NOW);
    const [a, b] = await Promise.all([advanceOrder(store, send, t, id, "nuevo", NOW), advanceOrder(store, send, t, id, "nuevo", NOW)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(sent).toHaveLength(1);
    expect(store.getOrder("demo", id)!.status).toBe("preparando");
  });

  it("un comercio no puede tocar pedidos de otro", async () => {
    const id = store.saveOrder(order(), NOW);
    expect(await advanceOrder(store, send, other, id, "nuevo", NOW)).toEqual({ ok: false, reason: "no-existe" });
    expect(store.getOrder("demo", id)!.status).toBe("nuevo");
    expect(store.getOrder("otro", id)).toBeUndefined();
  });
});

describe("cancelar un pedido", () => {
  for (const from of ["nuevo", "preparando", "listo"] as const) {
    it(`se puede cancelar desde ${from} y el cliente recibe el aviso`, async () => {
      const id = store.saveOrder(order(), NOW - HOUR);
      lastMessage(NOW - HOUR);
      if (from !== "nuevo") store.setOrderStatus("demo", id, "nuevo", from);
      expect(await cancelOrder(store, send, t, id, from, NOW)).toEqual({ ok: true, status: "cancelado", notice: "enviado" });
      expect(sent).toEqual([{ to: PHONE, text: `Tu pedido #${id} en Pizzería Don Leo fue cancelado. Si tenés dudas, escribinos por acá.` }]);
      expect(store.getOrder("demo", id)).toMatchObject({ status: "cancelado", notice: { status: "cancelado", result: "enviado" } });
    });
  }

  it("no se puede cancelar un pedido entregado", async () => {
    const id = store.saveOrder(order(), NOW);
    lastMessage(NOW);
    store.setOrderStatus("demo", id, "nuevo", "entregado");
    expect(await cancelOrder(store, send, t, id, "entregado", NOW)).toEqual({ ok: false, reason: "ya-cambio" });
    expect(store.getOrder("demo", id)!.status).toBe("entregado");
    expect(sent).toEqual([]);
  });

  it("un cancelado no se vuelve a cancelar ni avanza", async () => {
    const id = store.saveOrder(order(), NOW);
    lastMessage(NOW);
    await cancelOrder(store, send, t, id, "nuevo", NOW);
    expect(await cancelOrder(store, send, t, id, "cancelado", NOW)).toEqual({ ok: false, reason: "ya-cambio" });
    expect(await advanceOrder(store, send, t, id, "cancelado", NOW)).toEqual({ ok: false, reason: "ya-cambio" });
    // Una pantalla vieja que todavía lo muestra como "nuevo" tampoco lo mueve.
    expect(await advanceOrder(store, send, t, id, "nuevo", NOW)).toEqual({ ok: false, reason: "ya-cambio" });
    expect(store.getOrder("demo", id)!.status).toBe("cancelado");
    expect(sent).toHaveLength(1);
  });

  it("fuera de la ventana de 24 h el aviso de cancelación queda pendiente", async () => {
    const id = store.saveOrder(order(), NOW - 30 * HOUR);
    lastMessage(NOW - 30 * HOUR);
    expect(await cancelOrder(store, send, t, id, "nuevo", NOW)).toEqual({ ok: true, status: "cancelado", notice: "pendiente" });
    expect(sent).toEqual([]);
    expect(store.getOrder("demo", id)).toMatchObject({ status: "cancelado", notice: { result: "pendiente" } });
  });

  it("un comercio no puede cancelar pedidos de otro", async () => {
    const id = store.saveOrder(order(), NOW);
    expect(await cancelOrder(store, send, other, id, "nuevo", NOW)).toEqual({ ok: false, reason: "no-existe" });
    expect(store.getOrder("demo", id)!.status).toBe("nuevo");
  });
});
