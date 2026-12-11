import { createHmac, timingSafeEqual } from "node:crypto";

const GRAPH = "https://graph.facebook.com/v21.0";

/** Valida la firma X-Hub-Signature-256 contra el cuerpo crudo de la request. */
export function verifySignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const received = Buffer.from(header.slice("sha256=".length), "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export interface IncomingText {
  messageId: string;
  phoneNumberId: string;
  from: string;
  text: string;
}

/** Extrae los mensajes de texto (y respuestas a botones) del payload de Meta. */
export function parseWebhook(body: unknown): IncomingText[] {
  const out: IncomingText[] = [];
  const entries = (body as { entry?: unknown[] })?.entry;
  if (!Array.isArray(entries)) return out;

  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] })?.changes ?? [];
    for (const change of changes) {
      const value = (change as { value?: Record<string, any> })?.value;
      const phoneNumberId: string | undefined = value?.metadata?.phone_number_id;
      if (!value || !phoneNumberId || !Array.isArray(value.messages)) continue;
      for (const m of value.messages) {
        let text: string | undefined;
        if (m.type === "text") text = m.text?.body;
        else if (m.type === "interactive") text = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title;
        if (typeof m.id === "string" && typeof m.from === "string" && typeof text === "string") {
          out.push({ messageId: m.id, phoneNumberId, from: m.from, text });
        }
      }
    }
  }
  return out;
}

export async function sendText(phoneNumberId: string, token: string, to: string, body: string): Promise<void> {
  const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body } }),
  });
  if (!res.ok) throw new Error(`WhatsApp API ${res.status}: ${await res.text()}`);
}
