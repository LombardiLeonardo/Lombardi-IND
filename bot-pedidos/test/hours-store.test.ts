import { describe, expect, it } from "vitest";
import { handleMessage, menuText } from "../src/core/engine.js";
import { isOpen, scheduleText } from "../src/core/hours.js";
import { Store } from "../src/db.js";
import { TenantSchema } from "../src/core/types.js";
import demo from "../src/config/tenants/demo.json" with { type: "json" };

const base = TenantSchema.parse(demo);
const withHours = (hours: NonNullable<typeof base.hours>) => ({ ...base, hours });
const at = (iso: string) => Date.parse(iso);

describe("horarios", () => {
  it("sin horarios siempre está abierto", () => {
    expect(isOpen(base, at("2026-11-21T06:00:00Z"))).toBe(true);
  });

  it("respeta la zona horaria (Buenos Aires = UTC-3)", () => {
    const t = withHours({ fri: [["09:00", "18:00"]] });
    expect(isOpen(t, at("2026-11-20T15:00:00Z"))).toBe(true); // vie 12:00 ART
    expect(isOpen(t, at("2026-11-20T11:59:00Z"))).toBe(false); // vie 08:59 ART
    expect(isOpen(t, at("2026-11-20T21:00:00Z"))).toBe(false); // vie 18:00 ART: ya cerró
    expect(isOpen(t, at("2026-11-21T15:00:00Z"))).toBe(false); // sábado: sin franja
  });

  it("franjas que cruzan la medianoche", () => {
    const t = withHours({ fri: [["20:00", "02:00"]] });
    expect(isOpen(t, at("2026-11-20T22:00:00Z"))).toBe(false); // vie 19:00
    expect(isOpen(t, at("2026-11-21T02:00:00Z"))).toBe(true); // vie 23:00
    expect(isOpen(t, at("2026-11-21T04:00:00Z"))).toBe(true); // sáb 01:00, viene de la franja del viernes
    expect(isOpen(t, at("2026-11-21T06:00:00Z"))).toBe(false); // sáb 03:00
  });

  it("el bot avisa que está cerrado y no toma pedidos", () => {
    const t = withHours({ fri: [["09:00", "18:00"]] });
    const closed = at("2026-11-21T15:00:00Z");
    const r = handleMessage(t, "549", undefined, "hola", closed);
    expect(r.replies[0]).toContain("cerrados");
    expect(r.replies[0]).toContain("Viernes: 09:00 a 18:00");
    expect(scheduleText(t)).toContain("Lunes: cerrado");
    const r2 = handleMessage(t, "549", r.session, "1", closed + 1000);
    expect(r2.replies[0]).toContain("cerrados");
    expect(r2.session.cart).toHaveLength(0);
  });
});

describe("productos agotados", () => {
  const soldOut = {
    ...base,
    products: base.products.map((p) => (p.id === "napo" ? { ...p, available: false } : p)),
  };

  it("no aparecen en la carta y la numeración se corre", () => {
    expect(menuText(soldOut)).not.toContain("Napolitana");
    expect(menuText(soldOut)).toContain("2. Fugazzeta");
    const r = handleMessage(soldOut, "549", undefined, "hola");
    const r2 = handleMessage(soldOut, "549", r.session, "2");
    expect(r2.replies[0]).toContain("Fugazzeta");
  });

  it("si se agota algo ya agregado, se saca al finalizar", () => {
    let r = handleMessage(base, "549", undefined, "hola", 1000);
    r = handleMessage(base, "549", r.session, "2", 1001); // napolitana
    r = handleMessage(base, "549", r.session, "1", 1002);
    r = handleMessage(base, "549", r.session, "4", 1003); // empanada
    r = handleMessage(base, "549", r.session, "3", 1004);
    const fin = handleMessage(soldOut, "549", r.session, "listo", 1005);
    expect(fin.replies[0]).toContain("Se agotó: Pizza Napolitana");
    expect(fin.session.cart.map((i) => i.productId)).toEqual(["emp"]);
  });
});

describe("almacenamiento de comercios", () => {
  it("guarda y recupera un comercio completo", () => {
    const store = new Store(":memory:");
    expect(store.seedTenant(base)).toBe(true);
    expect(store.getTenant("demo")).toEqual(base);
    expect(store.getTenantByPhoneId(base.phoneNumberId)?.id).toBe("demo");
    expect(store.getTenant("nope")).toBeUndefined();
  });

  it("el seed no pisa lo editado", () => {
    const store = new Store(":memory:");
    store.seedTenant(base);
    store.setProductAvailable("demo", "muzza", false);
    expect(store.seedTenant(base)).toBe(false);
    expect(store.getTenant("demo")!.products.find((p) => p.id === "muzza")!.available).toBe(false);
  });

  it("alta, edición y baja de productos agrupando por categoría", () => {
    const store = new Store(":memory:");
    store.seedTenant(base);
    store.upsertProduct("demo", { id: "flan", name: "Flan", price: 3000, category: "Postres", available: true });
    store.upsertProduct("demo", { id: "coca", name: "Gaseosa 2L", price: 4000, category: "Bebidas", available: true });
    store.upsertProduct("demo", { id: "sprite", name: "Sprite", price: 3000, category: "Bebidas", available: true });
    const t = store.getTenant("demo")!;
    expect(t.products.find((p) => p.id === "coca")!.name).toBe("Gaseosa 2L");
    expect(t.products.map((p) => p.category)).toEqual(["Pizzas", "Pizzas", "Pizzas", "Empanadas", "Empanadas", "Bebidas", "Bebidas", "Postres"]);
    expect(store.deleteProduct("demo", "flan")).toBe(true);
    expect(store.deleteProduct("demo", "flan")).toBe(false);
  });

  it("actualiza ajustes validándolos", () => {
    const store = new Store(":memory:");
    store.seedTenant(base);
    const t = store.updateTenantSettings("demo", { hours: { mon: [["10:00", "22:00"]] }, delivery: { enabled: true, fee: 2000, minOrder: 0 } });
    expect(t.delivery.fee).toBe(2000);
    expect(store.getTenant("demo")!.hours).toEqual({ mon: [["10:00", "22:00"]] });
    expect(() => store.updateTenantSettings("demo", { hours: { mon: [["25:00", "22:00"]] } })).toThrow();
    expect(() => store.updateTenantSettings("nope", {})).toThrow();
    expect(store.getTenant("demo")!.delivery.fee).toBe(2000); // lo inválido no se guardó
  });
});
