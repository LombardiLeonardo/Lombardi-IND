import express from "express";
import type { Store } from "./db.js";
import { processIncoming, type Sender } from "./bot.js";
import type { Tenant } from "./core/types.js";
import { parseWebhook, sendText, verifySignature } from "./channels/whatsapp.js";
import { panelRouter, type PanelOptions } from "./panel/routes.js";

export interface AppOptions {
  verifyToken: string;
  appSecret: string;
  panel?: PanelOptions;
}

/** Envío real por Meta con el token del comercio (variable de entorno tokenEnv). */
function envSender(tenant: Tenant): Sender {
  return async (to, text) => {
    const token = process.env[tenant.tokenEnv];
    if (!token) throw new Error(`falta la variable ${tenant.tokenEnv}`);
    await sendText(tenant.phoneNumberId, token, to, text);
  };
}

/** Arma la app Express sin escuchar en ningún puerto (así se puede probar). */
export function createApp(store: Store, opts: AppOptions): express.Express {
  const { verifyToken, appSecret } = opts;
  const app = express();
  app.disable("x-powered-by");

  // Verificación inicial del webhook (Meta hace un GET con un desafío).
  app.get("/webhook", (req, res) => {
    if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === verifyToken) {
      res.status(200).send(String(req.query["hub.challenge"]));
    } else {
      res.sendStatus(403);
    }
  });

  // Necesitamos el cuerpo crudo para validar la firma, por eso express.raw y no express.json.
  app.post("/webhook", express.raw({ type: "application/json", limit: "1mb" }), (req, res) => {
    const raw = req.body as Buffer;
    if (!Buffer.isBuffer(raw) || !verifySignature(raw, req.header("x-hub-signature-256"), appSecret)) {
      res.sendStatus(401);
      return;
    }
    // Respondemos 200 enseguida; Meta reintenta si tardamos.
    res.sendStatus(200);

    let body: unknown;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }

    for (const msg of parseWebhook(body)) {
      const tenant = store.getTenantByPhoneId(msg.phoneNumberId);
      if (!tenant) {
        console.warn(`Mensaje para phone_number_id desconocido: ${msg.phoneNumberId}`);
        continue;
      }
      if (!store.markProcessed(msg.messageId)) continue; // reintento de Meta, ya lo procesamos

      const token = process.env[tenant.tokenEnv];
      if (!token) {
        console.error(`[${tenant.id}] falta la variable ${tenant.tokenEnv}`);
        continue;
      }
      const send = (to: string, text: string) => sendText(tenant.phoneNumberId, token, to, text);
      processIncoming(store, send, tenant, msg.from, msg.text).catch((err) =>
        console.error(`[${tenant.id}] error procesando mensaje ${msg.messageId}:`, err),
      );
    }
  });

  app.use("/panel", panelRouter(store, { senderFor: envSender, ...opts.panel }));

  app.get("/health", (_req, res) => res.json({ ok: true, tenants: store.listTenants().map((t) => t.id) }));

  return app;
}
