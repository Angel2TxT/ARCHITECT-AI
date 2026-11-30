# Guía Paso a Paso: Despliegue de ARCHITECT en Hostinger VPS (KVM)

Esta guía te explica cómo subir tu proyecto **ARCHITECT AI** a un VPS de Hostinger para que cualquier persona pueda entrar desde un enlace público (`http://IP_DE_TU_VPS` o con tu propio dominio `https://tudominio.com`).

---

## 1. Qué plan elegir en Hostinger

1. Entra a **Hostinger** y ve a la sección de **VPS Hosting** (KVM VPS).
   - *(Asegúrate de no elegir "Web Hosting compartido")*.
2. Elige el plan **KVM 2** (mínimo recomendado):
   - **2 núcleos vCPU**
   - **8 GB de RAM** (o 4 GB según la oferta actual)
   - **Almacenamiento NVMe**
   - **IP pública fija incluida**
3. Al momento de elegir el Sistema Operativo, selecciona:
   - **OS:** `Ubuntu 22.04 64bit` o `Ubuntu 24.04 64bit`.
4. Define una contraseña segura para el usuario `root` (guárdala bien, la usarás para conectarte).

---

## 2. Cómo conectarte a tu VPS desde tu computadora

Una vez creado el VPS en Hostinger, en el panel verás tu **IP pública** (ejemplo: `195.35.40.80`).

Abre la terminal en tu computadora (PowerShell o CMD en Windows):

```powershell
ssh root@IP_DE_TU_VPS
```
*(Reemplaza `IP_DE_TU_VPS` por la dirección IP que te dio Hostinger. Escribe la contraseña de root cuando te la pida).*

---

## 3. Descargar el proyecto y ejecutar el instalador

Una vez dentro de la terminal negra del VPS, ejecuta los siguientes 3 comandos:

```bash
# 1. Clonar el repositorio
git clone https://github.com/Angel2TxT/ARCHITECT-AI.git

# 2. Entrar a la carpeta
cd ARCHITECT-AI

# 3. Ejecutar el instalador automatizado
sudo bash deploy/install.sh
```

El script se encargará automáticamente de:
- Actualizar paquetes del sistema.
- Instalar Docker, Docker Compose y Nginx.
- Configurar el Reverse Proxy para que la web funcione en el puerto 80 estándar.
- Construir y encender los contenedores de MySQL y Backend FastAPI.

Al finalizar, el script te mostrará un mensaje verde con tu link listo:
```
Ya puedes entrar a tu página web desde cualquier navegador en:
http://195.35.40.80
```

---

## 4. Configurar tus llaves y variables (.env)

Para que la IA de Gemini, el envío de correos y la autenticación funcionen:

En la terminal del servidor, edita el archivo `.env`:

```bash
nano .env
```

Modifica o añade tus valores reales:
- `GEMINI_API_KEY=tu_clave_de_gemini_aqui`
- `LLM_API_KEY=tu_clave_de_gemini_aqui`
- `APP_BASE_URL=http://IP_DE_TU_VPS` (o `https://tudominio.com` si ya tienes dominio)
- `BREVO_API_KEY=...` (opcional, para enviar correos de verificación)

Para guardar en `nano`: presiona `Ctrl + O`, luego `Enter`, y sal con `Ctrl + X`.

Luego reinicia los contenedores para aplicar los cambios:
```bash
docker compose restart backend
```

---

## 5. Vincular tu propio Dominio y activar SSL (HTTPS)

Si compraste un dominio (ejemplo: `architect-ai.com` en Hostinger, Namecheap o GoDaddy):

1. **Configura el DNS de tu dominio:**
   - Añade un registro **A** apuntando a la **IP_DE_TU_VPS**:
     - Host: `@` -> Valor: `IP_DE_TU_VPS`
     - Host: `www` -> Valor: `IP_DE_TU_VPS`
2. **Genera tu certificado SSL con candado verde gratis:**
   Ejecuta en la terminal del VPS:
   ```bash
   sudo certbot --nginx -d midominio.com -d www.midominio.com
   ```
   Ingresa tu correo, acepta los términos y Certbot configurará automáticamente el HTTPS renovable.

A partir de ese momento, tu web estará disponible en `https://midominio.com`.

---

## 6. Comandos útiles de mantenimiento

- **Ver estado de los servicios:**
  ```bash
  docker compose ps
  ```
- **Ver logs en tiempo real:**
  ```bash
  docker compose logs -f backend
  ```
- **Actualizar cambios cuando hagas `git push` desde tu computadora:**
  ```bash
  cd ~/ARCHITECT-AI
  git pull origin main
  docker compose up -d --build
  ```
