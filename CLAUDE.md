# bot-pedidos

Bot de pedidos por WhatsApp (Meta Cloud API), **un solo código configurable por comercio**. Lo vende una sola persona (Leonardo, Argentina) a comercios chicos: pizzerías, rotiserías, locales de comida. No es un SaaS con constructor de bots ni código a medida por cliente.

## Stack
- Node 22, TypeScript estricto (ESM, `NodeNext`), Express 5, SQLite con `better-sqlite3`, `zod` para validar, `vitest` para tests, `tsx` para correr sin compilar.
- Idioma del producto y de los mensajes al cliente: español rioplatense (voseo). Comentarios del código en español.

## Comandos
- `npm run simulate [comercio]`: chatear con el bot desde la terminal, sin Meta (usa base en memoria).
- `npm test`: 26 tests. Deben pasar siempre antes de dar algo por terminado.
- `npm run typecheck`: `tsc --noEmit`.
- `npm start` / `npm run dev`: servidor. Requiere `VERIFY_TOKEN` y `APP_SECRET` (ver `.env.example`).

## Arquitectura
```
src/core/types.ts     Esquemas zod (Tenant, horarios, productos) y tipos (Session, Order)
src/core/engine.ts    Cerebro: handleMessage(tenant, phone, session, texto, now) -> { session, replies, order? }
src/core/hours.ts     isOpen / scheduleText (zona horaria del comercio, franjas que cruzan medianoche)
src/bot.ts            Une motor + base + envío; avisa al dueño del pedido
src/db.ts             Store SQLite: tenants, products, sessions, orders, processed_messages
src/channels/whatsapp.ts  Firma X-Hub-Signature-256, parseo del webhook, envío por Graph API
src/channels/console.ts   Simulador por terminal
src/config/tenants/*.json Datos iniciales de cada comercio (seed)
src/server.ts         Express: GET/POST /webhook, GET /health
test/                 engine.test.ts, hours-store.test.ts
```

## Decisiones que no hay que revertir
- **El motor es una función pura.** No toca red, base ni reloj (recibe `now`). Toda lógica de conversación va en `engine.ts` y se prueba sin WhatsApp.
- **Multi-comercio por `phoneNumberId`.** Cada comercio tiene su número; el webhook lo identifica con `metadata.phone_number_id`.
- **Los comercios viven en SQLite.** Los JSON de `src/config/tenants/` solo cargan un comercio nuevo la primera vez (`seedTenant`) y nunca pisan lo editado luego desde el panel.
- **Carta numerada.** El cliente elige por número; la numeración se calcula sobre los productos *disponibles* (`listed()`), agrupados por categoría. Los agotados no se muestran y se sacan del pedido al finalizar.
- **Dinero en pesos enteros** (`number` entero), nunca decimales.
- **Seguridad del webhook:** se responde 200 enseguida, se valida la firma con el cuerpo crudo (`express.raw`) y se descartan mensajes repetidos con `markProcessed` (Meta reintenta).
- **El aviso al dueño no debe romper la confirmación al cliente** (try/catch en `bot.ts`).
- Tokens de Meta por comercio en variables de entorno (`tokenEnv` en el JSON). Nunca en el repo.

## Estado
Hecho: flujo completo de pedido (carta, cantidades, envío/retiro, dirección, nombre, pago, confirmación), horarios y mensaje de cerrado, productos agotados, persistencia en SQLite, webhook validado, simulador, 26 tests.

## Próximos pasos (en orden)
1. **Panel web para el comercio** (celular primero): login con contraseña cifrada (scrypt), lista de pedidos en vivo, editor de carta (alta/edición/baja y agotado con un toque), ajustes (horarios, envío, pagos, bienvenida). HTML del lado del servidor, sin frameworks pesados. Las funciones de `Store` ya existen: `upsertProduct`, `setProductAvailable`, `deleteProduct`, `updateTenantSettings`.
2. **Estados del pedido** (nuevo, en preparación, listo, entregado) con aviso automático al cliente por WhatsApp.
3. **Administración propia:** comando para crear un comercio con su usuario, backup diario de la base, `/health`.
4. **Despliegue** agnóstico (Dockerfile + variables de entorno; aún sin definir dónde se hostea), conexión real a Meta y piloto con un comercio.

## Riesgos conocidos
- **Ventana de 24 h de WhatsApp:** solo se puede escribir libremente dentro de las 24 h del último mensaje del usuario. Avisar al dueño de un pedido nuevo requiere una *plantilla aprobada*; por eso el panel tendrá aviso sonoro y no depende solo de WhatsApp. Confirmar costos de plantillas en la documentación de Meta antes de fijar precios.
- Las sesiones expiran a las 2 h de inactividad (`SESSION_TTL_MS`).
- Aún no probado contra la API real de Meta.

## Convenciones
- Cambios chicos y probados: agregar o ajustar tests con cada cambio de comportamiento.
- No agregar dependencias sin necesidad real; preferir lo que ya hay.
- No commitear `.env` ni `data/*.db`.
- Los textos que ve el cliente final: cortos, claros, con voseo y pocos emojis.

## Agentes y flujo de cambios
Hay 4 subagentes en `.claude/agents/` (copia en `agentes/`): `codigo`, `diseno`, `marketing` y `revisor`. Los respaldos van en `respaldo/` (no se versiona).
1. **codigo** (o **diseno**, si toca el panel) respalda cada archivo en `respaldo/<fecha>/`, hace el cambio, corre typecheck y tests.
2. **revisor** (solo lectura) compara contra el respaldo, corre `npm run typecheck` y `npm test`, y da **APROBADO** o **RECHAZADO** con motivos.
3. Solo con APROBADO el cambio se da por bueno. Con RECHAZADO, se corrige y se vuelve a revisar, o se restauran los archivos desde el respaldo.
`marketing` escribe en `marketing/` y no toca `bot-pedidos/`. La landing estática no necesita revisor salvo que se pida.
