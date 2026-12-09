# Guía Completa: Bot de WhatsApp e Instagram con n8n + Supabase (NOVA RefriMotors)

Guía práctica lista para copiar a **Notion** sobre cómo montar tu propio servidor **n8n**, conectarlo de forma segura a tu base de datos **Supabase** (`productos`, `configuracion`, `clientes`) y automatizar respuestas en **WhatsApp** e **Instagram**.

---

## 1. Arquitectura General (Cómo funciona todo junto)

1. **Cliente escribe** por WhatsApp o Instagram DM.
2. **Meta Cloud API** envía el mensaje al **Webhook HTTPS** de tu servidor n8n.
3. **n8n** consulta en tiempo real tu proyecto de **Supabase** (usando la *Secret Key* guardada de forma privada en el servidor, nunca expuesta en el navegador):
   - Lee `productos` (`activo = true`, `stock`, `costo_compra`, `specs`).
   - Lee `configuracion` (`tasa_bcv`, `tasa_interna`, `porcentaje_utilidad`, `porcentaje_iva`).
4. **Lógica / Agente IA en n8n** calcula disponibilidad y precio exacto (USD / Bs) y responde al cliente por WhatsApp o Instagram.
5. Opcionalmente, guarda nuevos prospectos en `clientes` o notifica a un asesor humano si el cliente pide atención personalizada.

---

## 2. Características Necesarias del Servidor (VPS)

Para correr n8n 24/7 en producción con Docker + PostgreSQL + SSL:

| Nivel de Uso | CPU | RAM | Disco SSD | Sistema Operativo |
| :--- | :--- | :--- | :--- | :--- |
| **Pruebas / Tráfico bajo** | 2 vCPU | 2 GB | 20–30 GB | Ubuntu 22.04 / 24.04 LTS |
| **Producción recomendada (NOVA)** | **2 a 4 vCPU** | **4 GB** | **50 GB+** | **Ubuntu 24.04 LTS / Debian 12** |
| **Agentes IA pesados / Alto volumen** | 4+ vCPU | 8 GB+ | 80 GB+ | Ubuntu 24.04 LTS |

### Requisitos indispensables adicionales
- **Dominio o subdominio propio:** Ejemplo `bot.novarefrimotors.com` apuntando a la IP pública del VPS (Meta rechaza webhooks sin dominio HTTPS válido).
- **Reverse Proxy con SSL (HTTPS):** **Caddy** o **Nginx Proxy Manager** con certificado automático Let's Encrypt.
- **Base de datos propia de n8n:** **PostgreSQL 16/17** (para el historial interno de ejecuciones de n8n; evita usar SQLite en producción). *MySQL/MariaDB no están soportados por n8n.*

*(Proveedores típicos económicos que cumplen esto: Hetzner, DigitalOcean, Vultr, Contabo o AWS Lightsail).*

---

## 3. Cómo Instalar n8n en el Servidor (Paso a Paso con Docker Compose)

### Paso 1: Preparar el servidor e instalar Docker
Conéctate por SSH a tu VPS Ubuntu y ejecuta:

```bash
sudo apt update && sudo apt upgrade -y
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
```
*(Cierra sesión SSH y vuelve a entrar para aplicar el grupo `docker`, luego verifica con `docker --version` y `docker compose version`).*

### Paso 2: Crear carpeta y archivo `docker-compose.yml`
```bash
mkdir -p ~/n8n-nova && cd ~/n8n-nova
```

Crea `docker-compose.yml` (fija una versión concreta de `n8nio/n8n` en producción para evitar cambios inesperados al reiniciar):

```yaml
services:
  postgres:
    image: postgres:17-alpine
    restart: always
    environment:
      - POSTGRES_USER=n8n
      - POSTGRES_PASSWORD=CAMBIA_ESTA_CLAVE_SEGURA
      - POSTGRES_DB=n8n
    volumes:
      - db_storage:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U n8n -d n8n"]
      interval: 5s
      timeout: 5s
      retries: 5

  n8n:
    image: n8nio/n8n:latest # En producción fija una versión exacta (ej. 1.x.x)
    restart: always
    ports:
      - "127.0.0.1:5678:5678"
    environment:
      - N8N_HOST=bot.tudominio.com
      - N8N_PORT=5678
      - N8N_PROTOCOL=https
      - WEBHOOK_URL=https://bot.tudominio.com/
      - GENERIC_TIMEZONE=America/Caracas
      - DB_TYPE=postgresdb
      - DB_POSTGRESDB_HOST=postgres
      - DB_POSTGRESDB_PORT=5432
      - DB_POSTGRESDB_DATABASE=n8n
      - DB_POSTGRESDB_USER=n8n
      - DB_POSTGRESDB_PASSWORD=CAMBIA_ESTA_CLAVE_SEGURA
    volumes:
      - n8n_storage:/home/node/.n8n
    depends_on:
      postgres:
        condition: service_healthy

volumes:
  n8n_storage:
  db_storage:
```

Levanta el servicio:
```bash
docker compose up -d
```

### Paso 3: Configurar HTTPS con Caddy (Reverse Proxy automático)
Instala Caddy en el VPS y configura `/etc/caddy/Caddyfile`:
```caddy
bot.tudominio.com {
    reverse_proxy 127.0.0.1:5678
}
```
Reinicia Caddy (`sudo systemctl reload caddy`) y ya tendrás certificado SSL gratuito y renovación automática.

---

## 4. Qué Tienes que Hacer en General (Checklist de Integración)

### A. Conectar n8n con Supabase
1. En **Supabase Dashboard → Project Settings → API Keys**, copia:
   - **Project URL** (ej. `https://krsahhdkxfeehyernwmf.supabase.co`, sin `/rest/v1`).
   - **Secret Key / `service_role`** (úsala **únicamente** dentro de n8n en tu servidor; esto permite al bot leer stock, precios y tasas sin abrir tus políticas RLS públicas).
2. En **n8n → Credentials → New → Supabase**, pega el *Host* y la *Secret Key*.
3. Si vas a usar búsqueda semántica o respuestas con IA sobre tu catálogo (RAG), puedes usar el nodo **Supabase Vector Store** junto con tu AI Agent.

### B. Configurar WhatsApp Business Cloud API (Meta)
1. Crea una cuenta y App de tipo **Business** en **Meta for Developers** y agrega el producto **WhatsApp**.
2. Genera un **Token de Acceso Permanente** mediante un **Usuario del Sistema (System User)** en Meta Business Suite (el token temporal de prueba caduca en 24 horas).
3. Obtén tu **Phone Number ID** y **WhatsApp Business Account ID**.
4. En n8n, crea una credencial **WhatsApp OAuth / API** con esos datos.
5. Usa el nodo **WhatsApp Trigger** (para recibir mensajes) y **WhatsApp Business Cloud** (para responder texto, imágenes o usar *"Send and Wait for Response"*).
6. Copia la **Production Webhook URL** de n8n y pégala en Meta → **WhatsApp → Configuration → Webhook** (recuerda activar el workflow en n8n antes de verificar).
7. **Regla importante de Meta:** Solo puedes enviar mensajes libres dentro de las **24 horas** posteriores al último mensaje del cliente; fuera de esa ventana debes usar **Plantillas aprobadas (Templates)**.

### C. Configurar Instagram Messaging API (Meta)
1. Asegúrate de que tu cuenta `@novarefrimotors` sea **Profesional (Empresa)** y esté vinculada a tu Página de Facebook / App de Meta.
2. En Meta for Developers, configura **Instagram / Messenger Webhooks** suscribiéndote a `messages`, `messaging_postbacks` y `comments`.
3. En n8n, usa un nodo **Webhook** (`POST`) apuntando con su **Production URL** al webhook de Instagram en Meta (y responde el reto de verificación `GET` `hub.challenge` si usas webhook genérico).
4. Para contestar un DM automáticamente, usa un nodo **HTTP Request** (`POST` a `https://graph.facebook.com/v19.0/me/messages`) enviando el *Page/Instagram Access Token* y el `PSID` del usuario que escribió.

### D. Lógica Recomendada del Flujo en n8n para NOVA RefriMotors
1. **Trigger:** Recibe mensaje de WhatsApp o Instagram.
2. **Filtro / Anti-bucle:** Ignora estados de lectura/entrega (`statuses`) y mensajes propios del bot.
3. **Consulta a Supabase:**
   - Busca en `productos` filtrando `activo = true` y coincidencia por SKU o nombre/descripción.
   - Lee `configuracion` (`id = 'default'`) para obtener `tasa_bcv` y `tasa_interna` del día.
4. **Cálculo / IA (Opcional OpenAI o Gemini):**
   - Pasa al modelo únicamente los productos encontrados en Supabase con una instrucción estricta: *"Responde solo con los productos, existencias y precios reales entregados por Supabase. Si no hay existencia o no aparece, deriva a un asesor humano."*
5. **Respuesta:** Envía el mensaje por WhatsApp o Instagram indicando precio en USD / Bs y enlaces directos a tu catálogo o tienda (`https://tusitio/bio/`).

---

## 5. Fuentes y Enlaces Oficiales

- **n8n — Guía oficial de Self-Hosting y Docker Compose:**  
  https://docs.n8n.io/hosting/installation/docker/
- **n8n — Configuración con PostgreSQL y variables de entorno:**  
  https://docs.n8n.io/hosting/configuration/supported-databases-settings/
- **n8n — Documentación oficial del nodo Supabase:**  
  https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.supabase/
- **n8n — Documentación oficial de WhatsApp Business Cloud:**  
  https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.whatsapp/
- **n8n — Documentación del nodo Webhook:**  
  https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/
- **Meta for Developers — WhatsApp Cloud API:**  
  https://developers.facebook.com/docs/whatsapp/cloud-api/
- **Meta for Developers — Instagram Messaging API:**  
  https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api
