import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { handleMessage, normalize, SESSION_TTL_MS } from "../src/core/engine.js";
import { processIncoming } from "../src/bot.js";
import { Store } from "../src/db.js";
import { parseWebhook, verifySignature } from "../src/channels/whatsapp.js";
import { TenantSchema, type Session } from "../src/core/types.js";
import demo from "../src/config/tenants/demo.json" with { type: "json" };

const tenant = TenantSchema.parse(demo);
const PHONE = "5491122223333";

/** Helper: manda varios mensajes seguidos y devuelve el último resultado. */
function chat(messages: string[], start?: Session, t0 = 1_000) {
  let session = start;
  let last = handleMessage(tenant, PHONE, session, messages[0]!, t0);
  session = last.session;
  for (const [i, m] of messages.slice(1).entries()) {
    last = handleMessage(tenant, PHONE, session, m, t0 + i + 1);
    session = last.session;
  }
  return last;
}

describe("normalize", () => {
  it("quita tildes, mayúsculas y espacios", () => {
    expect(normalize("  SÍ  ")).toBe("si");
    expect(normalize("Envío   a domicilio")).toBe("envio a domicilio");
  });
});

describe("flujo de pedido", () => {
  it("con el pedido vacío, un mensaje que no entiende vuelve a mostrar el saludo y la carta", () => {
    const r = chat(["hola", "buenas, quiero pedir"]);
    expect(r.replies[0]).toContain("Pizzería Don Leo");
    expect(r.replies.join("\n")).toContain("1. Pizza Muzzarella");
  });

  it("si escribió con el local cerrado, al volver a escribir abierto lo saluda con la carta", () => {
    // Abierto solo los lunes de 20:00 a 23:00 (hora de Buenos Aires).
    const t = TenantSchema.parse({ ...demo, hours: { mon: [["20:00", "23:00"]] } });
    const closed = Date.UTC(2026, 10, 23, 21, 0); // lunes 18:00 en Argentina
    const open = Date.UTC(2026, 10, 23, 23, 30); // lunes 20:30
    const first = handleMessage(t, PHONE, undefined, "hola", closed);
    expect(first.replies[0]).toContain("cerrados");
    const second = handleMessage(t, PHONE, first.session, "hola", open);
    expect(second.replies.join("\n")).toContain("1. Pizza Muzzarella");
  });

  it("con pedido cargado, un mensaje que no entiende muestra la ayuda", () => {
    const r = chat(["hola", "1", "1", "qué?"]);
    expect(r.replies[0]).toContain("No te entendí");
  });

  it("al confirmar con retiro, avisa que le escribimos cuando esté listo para retirar", () => {
    const r = chat(["hola", "1", "1", "listo", "2", "Leo", "1", "si"]);
    expect(r.order?.deliveryType).toBe("pickup");
    expect(r.replies[0]).toContain("listo para retirar");
  });

  it("el primer mensaje saluda y muestra la carta", () => {
    const r = chat(["hola"]);
    expect(r.replies[0]).toContain("Pizzería Don Leo");
    expect(r.replies.join("\n")).toContain("1. Pizza Muzzarella");
  });

  it("pedido completo con envío termina en una orden con el total correcto", () => {
    const r = chat([
      "hola",
      "1", // muzzarella
      "2",
      "4", // empanada de carne
      "3",
      "listo",
      "1", // envío
      "Av. Siempre Viva 742, Springfield",
      "Leo",
      "2", // transferencia
      "si",
    ]);
    expect(r.order).toBeDefined();
    expect(r.order!.subtotal).toBe(2 * 9000 + 3 * 1800);
    expect(r.order!.fee).toBe(1500);
    expect(r.order!.total).toBe(2 * 9000 + 3 * 1800 + 1500);
    expect(r.order!.payment).toBe("Transferencia");
    expect(r.order!.address).toContain("Siempre Viva");
    expect(r.session.cart).toHaveLength(0); // la sesión se reinicia
  });

  it("retiro en el local no cobra envío ni pide dirección", () => {
    const r = chat(["hola", "1", "1", "listo", "2", "Ana", "1", "si"]);
    expect(r.order!.deliveryType).toBe("pickup");
    expect(r.order!.fee).toBe(0);
    expect(r.order!.address).toBeUndefined();
  });

  it("sumar el mismo producto dos veces acumula la cantidad", () => {
    const r = chat(["hola", "1", "1", "1", "2"]);
    expect(r.session.cart).toHaveLength(1);
    expect(r.session.cart[0]!.qty).toBe(3);
  });

  it("rechaza cantidades inválidas y productos inexistentes", () => {
    expect(chat(["hola", "1", "0"]).replies[0]).toContain("cantidad");
    expect(chat(["hola", "1", "abc"]).replies[0]).toContain("cantidad");
    expect(chat(["hola", "1", "999"]).replies[0]).toContain("cantidad");
    expect(chat(["hola", "99"]).replies[0]).toContain("No tengo el número 99");
  });

  it("no deja finalizar con el pedido vacío", () => {
    expect(chat(["hola", "listo"]).replies[0]).toContain("Todavía no agregaste");
  });

  it("envío por debajo del mínimo se rechaza", () => {
    const r = chat(["hola", "4", "1", "listo", "1"]); // 1 empanada = 1800 < 5000
    expect(r.replies[0]).toContain("pedido mínimo");
    expect(r.session.state).toBe("delivery");
  });

  it("quitar ítems y cancelar", () => {
    const r = chat(["hola", "1", "1", "4", "1", "quitar 1"]);
    expect(r.session.cart.map((i) => i.productId)).toEqual(["emp"]);
    const c = chat(["hola", "1", "1", "cancelar"]);
    expect(c.session.cart).toHaveLength(0);
  });

  it("responder 'no' en la confirmación cancela sin crear orden", () => {
    const r = chat(["hola", "1", "1", "listo", "2", "Ana", "1", "no"]);
    expect(r.order).toBeUndefined();
    expect(r.session.cart).toHaveLength(0);
  });

  it("una sesión vencida arranca de nuevo", () => {
    const first = chat(["hola", "1", "1"]);
    const later = handleMessage(tenant, PHONE, first.session, "2", first.session.updatedAt + SESSION_TTL_MS + 1);
    expect(later.session.cart).toHaveLength(0);
    expect(later.replies[0]).toContain("Bienvenido");
  });

  it("no muta la sesión anterior (función pura)", () => {
    const a = chat(["hola", "1", "1"]);
    const snapshot = JSON.stringify(a.session);
    handleMessage(tenant, PHONE, a.session, "4", 5_000);
    expect(JSON.stringify(a.session)).toBe(snapshot);
  });
});

describe("persistencia y canal", () => {
  it("guarda el pedido, avisa al dueño y evita duplicados de Meta", async () => {
    const store = new Store(":memory:");
    const sent: Array<[string, string]> = [];
    const send = async (to: string, text: string) => void sent.push([to, text]);

    for (const m of ["hola", "1", "2", "listo", "2", "Ana", "1", "si"]) {
      await processIncoming(store, send, tenant, PHONE, m);
    }
    expect(sent.some(([to, text]) => to === tenant.ownerPhone && text.includes("Nuevo pedido #1"))).toBe(true);
    expect(sent.at(-1)![1]).toContain("Recibimos tu pedido");

    expect(store.markProcessed("wamid.1")).toBe(true);
    expect(store.markProcessed("wamid.1")).toBe(false);
  });

  it("si falla el aviso al dueño, el cliente igual recibe su confirmación", async () => {
    const store = new Store(":memory:");
    const sent: string[] = [];
    const send = async (to: string, text: string) => {
      if (to === tenant.ownerPhone) throw new Error("boom");
      sent.push(text);
    };
    const quiet = console.error;
    console.error = () => {};
    for (const m of ["hola", "1", "2", "listo", "2", "Ana", "1", "si"]) {
      await processIncoming(store, send, tenant, PHONE, m);
    }
    console.error = quiet;
    expect(sent.at(-1)).toContain("Recibimos tu pedido");
  });

  it("valida la firma de Meta", () => {
    const body = Buffer.from('{"a":1}');
    const good = "sha256=" + createHmac("sha256", "secreto").update(body).digest("hex");
    expect(verifySignature(body, good, "secreto")).toBe(true);
    expect(verifySignature(body, good, "otro")).toBe(false);
    expect(verifySignature(body, undefined, "secreto")).toBe(false);
    expect(verifySignature(body, "sha256=zz", "secreto")).toBe(false);
  });

  it("parsea mensajes de texto del webhook e ignora el resto", () => {
    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "123" },
                messages: [
                  { id: "m1", from: "549", type: "text", text: { body: "hola" } },
                  { id: "m2", from: "549", type: "image" },
                  { id: "m3", from: "549", type: "interactive", interactive: { button_reply: { title: "Sí" } } },
                ],
              },
            },
            { value: { statuses: [{}] } },
          ],
        },
      ],
    };
    expect(parseWebhook(payload).map((m) => [m.messageId, m.text])).toEqual([
      ["m1", "hola"],
      ["m3", "Sí"],
    ]);
    expect(parseWebhook(null)).toEqual([]);
  });
});
