# Bot de pedidos por WhatsApp

Un solo bot, configurable por comercio con un JSON (`src/config/tenants/`).

## Probar sin WhatsApp
    npm install
    npm run simulate        # chateás con el bot en la terminal
    npm test                # 57 tests: flujo, horarios, carta, webhook, panel y estados

## Panel del comercio
El dueño entra desde el celular a `https://tu-dominio/panel`: pedidos en vivo con aviso sonoro, carta (agotado con un toque, alta, edición y baja) y ajustes (horarios, envío, pagos, mensajes).

    npm run crear-usuario demo leo     # crea el usuario y muestra una contraseña al azar
    PANEL_PASSWORD='...' npm run crear-usuario demo leo   # o elegís la contraseña (mínimo 8)

### Estados del pedido
Cada pedido pasa por nuevo → en preparación → listo → entregado. En el panel, un botón por pedido lo avanza un paso y el bot le manda al cliente un WhatsApp corto ("Ya estamos preparando tu pedido", "está listo y sale para tu casa" o "ya podés pasar a buscarlo", "entregado, gracias").

WhatsApp solo deja escribirle libre al cliente dentro de las 24 h desde su último mensaje. Si pasó ese plazo, el estado se guarda igual pero el aviso queda **pendiente** (no se manda), y el panel muestra un botón para avisarle desde el WhatsApp del dueño con el texto ya armado. Lo mismo si Meta falla al enviar (queda como **error**). Cada intento queda registrado en la tabla `order_notices`. Para avisar fuera de las 24 h desde el bot hace falta una plantilla aprobada por Meta (pendiente).

Volver a correrlo con el mismo usuario le cambia la contraseña y lo desloguea. En producción usá `NODE_ENV=production` para que la cookie de sesión solo viaje por HTTPS.

## Poner en marcha con Meta Cloud API
1. Copiá `.env.example` a `.env` y completá VERIFY_TOKEN, APP_SECRET y el token del comercio. El servidor y `crear-usuario` lo leen solos al arrancar.
2. Creá `src/config/tenants/<cliente>.json` (copiá demo.json): nombre, phoneNumberId, productos, pagos, envío.
3. `npm start` y exponé `/webhook` por HTTPS (Railway, Render, VPS, o ngrok para probar).
4. En Meta: webhook = `https://tu-dominio/webhook`, verify token = VERIFY_TOKEN, suscribite a `messages`.

## Estructura
- `core/engine.ts`: cerebro del bot (función pura, sin red ni DB)
- `bot.ts`: une motor + base + envío, avisa al dueño
- `status.ts`: estados del pedido, textos al cliente y control de la ventana de 24 h
- `channels/whatsapp.ts`: firma, parseo y envío por Meta
- `db.ts`: SQLite (comercios, carta, sesiones, pedidos, anti-duplicados, usuarios del panel)
- `app.ts`: rutas Express (webhook, panel, /health); `server.ts` solo la arranca
- `panel/`: login (scrypt), páginas HTML del servidor, CSS y JS chiquitos
