# Informe Integral de Auditoría de Seguridad — ARCHITECT-AI

**Fecha:** 2026-11-28  
**Commit revisado:** `9019833`  
**Alcance:** Aplicación móvil Flutter (`mobile/`, paquete `movil_architect`) y Backend FastAPI (`backend/`).  
**Metodología:** Skill `security-audit`, OWASP Mobile Top 10, OWASP MASVS/MASTG, OWASP API Security Top 10 y OWASP Top 10 for LLM Applications.

---

## 1. Resumen Ejecutivo

Se ejecutó una auditoría de seguridad profunda sobre el código fuente del cliente móvil Android/Flutter y el backend REST de **ARCHITECT-AI**, complementada con pruebas unitarias locales del backend (`unittest` + `FastAPI TestClient`). No se modificó el código fuente ni se realizaron pruebas contra entornos de producción.

| Severidad | Confirmados | Potenciales |
| :--- | :---: | :---: |
| **CRITICAL** | 4 | 0 |
| **HIGH** | 10 | 0 |
| **MEDIUM** | 11 | 1 |
| **LOW** | 7 | 3 |
| **INFORMATIONAL** | 0 | 0 |

### Bloqueadores principales identificados
1. **Account Takeover sin autenticación (`AUTH-001`, CRITICAL):** `POST /api/auth/update-unverified-email` permite cambiar el correo de cualquier cuenta no verificada sin exigir contraseña, redirigiendo el código de verificación al atacante.
2. **Destrucción física de archivos antes de validar permisos (`API-002`, CRITICAL):** `delete_stage_document` ejecuta `path.unlink()` antes de verificar `_require_unassigned_section_owner`, permitiendo a un `editor` borrar archivos en disco aunque la API responda `403`.
3. **Fallo de autorización en Presupuestos (`API-001`, CRITICAL):** `get_project_budget` y `update_project_budget` invocan `_require_project_access` con firma incorrecta, provocando HTTP 500.
4. **Fallback hardcodeado de `JWT_SECRET_KEY` (`CFG-001`, CRITICAL):** Si falta `JWT_SECRET_KEY` en entorno, se usa un secreto público del repositorio, permitiendo forjar JWTs de cualquier usuario/admin.
5. **Configuración Android insegura para Google Play (`CFG-002`, HIGH):** `usesCleartextTraffic="true"`, firma `release` con clave `debug`, sin ofuscación R8 y credenciales admin prellenadas en `LoginController` (`AUTH-005`, HIGH).

---

## 2. Cobertura Real, Controles Verificados y Limitaciones

- **Controles verificados en backend:** Hashing `bcrypt` (`auth_service.py`), firma HMAC-SHA256 de códigos de verificación con TTL de 5 min y máx. 5 intentos (`email_verification_service.py`), validación de firma de webhooks Stripe (`billing_checkout_service.py`), aislamiento de chats/proyectos ajenos (`404`), bloqueo de usuarios inactivos/no verificados en `get_current_user`, protección contra borrado del último admin (`account_service.py`).
- **Controles verificados en móvil:** Almacenamiento de JWT y token FCM en `EncryptedSharedPreferences` (`SecureStorageService`), `LogInterceptor` solo en `kDebugMode` sin headers/body (`ApiClient`), renderizado seguro sin HTML/links en `MarkdownText`.
- **Pruebas no ejecutadas y limitaciones:** Ver [SECURITY_TEST_RESULTS.md](SECURITY_TEST_RESULTS.md). No se ejecutaron pruebas dinámicas en emulador/APK (`adb`, `jadx`, `apktool`, `osv-scanner`, `gitleaks` no disponibles o bloqueados en sandbox; `flutter analyze`/`test` suspendidos por bloqueo en sandbox; `test_home_project_budget.py` omitido por falta de `pytest`).

---

## 3. Hallazgos Confirmados

### [AUTH-001] Account Takeover de cuentas no verificadas vía `update-unverified-email`
- **Severidad:** CRITICAL | **CVSS v3.1:** 9.1 (`AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/api/schemas.py:164-168`, `backend/services/email_verification_service.py:194-229`, `backend/api/routes/auth.py:197-213`, `mobile/lib/services/auth_service.dart:127-146`
- **Endpoint afectado:** `POST /api/auth/update-unverified-email`
- **Descripción técnica:** `UpdateUnverifiedEmailRequest` define `password: str | None = None`. En `update_unverified_email()`, la verificación de contraseña está condicionada a `if password is not None:` (línea 210), y el endpoint es público sin autenticación.
- **Evidencia:** `backend/services/email_verification_service.py:210-213`: solo valida `verify_password` cuando `password is not None`.
- **Condiciones de reproducción:** Conocer el correo de una cuenta registrada pendiente de verificación y enviar `POST /api/auth/update-unverified-email` con `current_email` y `new_email` del atacante omitiendo `password`; luego verificar con el código recibido en `new_email`.
- **Impacto:** Toma de control total de cualquier cuenta pendiente de verificación.
- **Referencia:** OWASP API2:2023 (Broken Authentication) / CWE-287.
- **Solución recomendada:** Hacer `password: str` obligatorio en esquema y servicio.
- **Ejemplo de corrección:**
  ```python
  class UpdateUnverifiedEmailRequest(BaseModel):
      current_email: str
      new_email: str
      password: str = Field(..., min_length=1)
  # En update_unverified_email():
  if not user.password_hash or not verify_password(password, user.password_hash):
      raise HTTPException(401, "Contraseña incorrecta")
  ```
- **Prueba de regresión:** `POST /api/auth/update-unverified-email` sin `password` debe responder `422` y con `password` incorrecto debe responder `401`.
- **Prioridad:** P0 (Inmediata).

---

### [API-002] Eliminación física de archivos en disco antes de validar permisos en `delete_stage_document`
- **Severidad:** CRITICAL | **CVSS v3.1:** 8.1 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:H`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/services/home_project_service.py:2536-2554`
- **Endpoint afectado:** `DELETE /api/home-projects/{project_id}/documents/{document_id}`, `DELETE /api/mobile/home-projects/{project_id}/documents/{document_id}`
- **Descripción técnica:** `path.unlink()` (línea 2539) y `db.delete(doc)` (línea 2542) se ejecutan antes de `_require_unassigned_section_owner(section, actor_role)` (línea 2554). El rollback SQL no restaura el archivo borrado en disco.
- **Evidencia:** Lectura directa de `backend/services/home_project_service.py:2536-2554`.
- **Condiciones de reproducción:** Un usuario con rol `editor` solicita eliminar un documento perteneciente a un apartado sin asignar.
- **Impacto:** Destrucción permanente e irreversible de documentos privados del propietario aunque el servidor responda HTTP 403.
- **Referencia:** OWASP API5:2023 / CWE-862.
- **Solución recomendada:** Validar `_require_unassigned_section_owner` antes de `db.delete(doc)` y ejecutar `path.unlink()` únicamente tras `db.commit()`.
- **Ejemplo de corrección:** Mover líneas `2544-2554` antes de `2536-2543`.
- **Prueba de regresión:** Verificar que un `editor` reciba `403` y el archivo físico permanezca intacto en disco.
- **Prioridad:** P0 (Inmediata).

---

### [API-001] Fallo de autorización y HTTP 500 en módulo de presupuesto (`budget`) por firma incorrecta
- **Severidad:** CRITICAL | **CVSS v3.1:** 7.5 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:N/A:H`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/services/home_project_service.py:2799-2800, 2850-2851` vs `192-201`
- **Endpoint afectado:** `GET /api/home-projects/{project_id}/budget`, `PUT /api/home-projects/{project_id}/budget`
- **Descripción técnica:** Se llama `_require_project_access(db, user, project_id)` pasando `(db, User, str)` y desempaquetando tupla, pero la firma real es `_require_project_access(db, project: HomeProject, user_id: int, *, min_role="viewer") -> str`.
- **Evidencia:** `backend/services/home_project_service.py:2799-2800` y `2850-2851`.
- **Condiciones de reproducción:** Cualquier petición a `GET` o `PUT /api/home-projects/{project_id}/budget`.
- **Impacto:** Denegación de servicio total del módulo de presupuestos y ruptura del control de acceso esperado.
- **Referencia:** OWASP API1:2023 / CWE-285.
- **Solución recomendada:** Obtener `project = get_home_project(db, user.id, project_id)` y pasar `(db, project, user.id, min_role=...)`.
- **Ejemplo de corrección:**
  ```python
  project = get_home_project(db, user.id, project_id)
  _require_project_access(db, project, user.id, min_role="viewer")
  ```
- **Prueba de regresión:** Ejecutar `test_home_project_budget.py` validando `200` para miembros autorizados y `403`/`404` para `viewer`/ajenos.
- **Prioridad:** P0 (Inmediata).

---

### [CFG-001] Fallback de `JWT_SECRET_KEY` hardcodeado en código fuente
- **Severidad:** CRITICAL | **CVSS v3.1:** 9.8 (`AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/services/auth_service.py:11`, `docker-compose.yml:20-58`
- **Endpoint afectado:** Todos los endpoints protegidos por JWT (`get_current_user`), `POST /api/billing/checkout/complete`, `POST /api/support/impersonate/{user_id}`
- **Descripción técnica:** `SECRET_KEY = os.getenv("JWT_SECRET_KEY", "cambia-esto-en-produccion-plano-ia-2024")`.
- **Evidencia:** Valor por defecto público en `auth_service.py:11`, reutilizado en `google_oauth_service.py`, `password_reset_service.py`, `email_verification_service.py` y `billing_checkout_service.py`.
- **Condiciones de reproducción:** Desplegar el backend sin definir `JWT_SECRET_KEY` en variables de entorno.
- **Impacto:** Falsificación de tokens JWT para suplantar cualquier cuenta (incluyendo administradores) o activar planes de pago gratuitamente.
- **Referencia:** OWASP A02:2021 / CWE-798.
- **Solución recomendada:** Eliminar el fallback y lanzar `RuntimeError` si `JWT_SECRET_KEY` no está definida o es insegura.
- **Ejemplo de corrección:**
  ```python
  SECRET_KEY = os.getenv("JWT_SECRET_KEY", "").strip()
  if len(SECRET_KEY) < 32:
      raise RuntimeError("JWT_SECRET_KEY debe configurarse con al menos 32 caracteres.")
  ```
- **Prueba de regresión:** Test unitario que verifique fallo al arrancar sin `JWT_SECRET_KEY`.
- **Prioridad:** P0 (Inmediata).

---

### [CFG-002] Tráfico HTTP en texto claro (`usesCleartextTraffic="true"`), firma `debug` en `release` y `allowBackup` habilitado en Android
- **Severidad:** HIGH | **CVSS v3.1:** 7.4 (`AV:A/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `mobile/android/app/src/main/AndroidManifest.xml:11`, `mobile/android/app/build.gradle.kts:25, 38`
- **Endpoint afectado:** Todas las comunicaciones móviles y empaquetado APK.
- **Descripción técnica:** El manifest habilita `android:usesCleartextTraffic="true"` globalmente y omite `android:allowBackup="false"`. `build.gradle.kts` firma `release` con `signingConfigs.getByName("debug")`, usa `com.example.movil_architect` y no habilita `isMinifyEnabled`/`isShrinkResources`.
- **Evidencia:** Lectura directa de `AndroidManifest.xml:6-11` y `build.gradle.kts:25, 34-40`.
- **Condiciones de reproducción:** Compilar APK release o interceptar tráfico en red local cuando la app apunta a `http://`.
- **Impacto:** Ataques MitM sobre credenciales/JWTs, rechazo en Google Play, actualizaciones maliciosas con clave pública `debug` y respaldo de caché local vía ADB.
- **Referencia:** OWASP MASVS-NETWORK-1, MASVS-RESILIENCE / CWE-319, CWE-295.
- **Solución recomendada:** Fijar `usesCleartextTraffic="false"` y `allowBackup="false"`, usar `network_security_config.xml` solo en `src/debug/`, configurar keystore release externo y activar R8.
- **Ejemplo de corrección:** `<application android:usesCleartextTraffic="false" android:allowBackup="false" ...>` y `isMinifyEnabled = true` en `buildTypes.release`.
- **Prueba de regresión:** Verificar en CI que `AndroidManifest` de release no permita cleartext ni backups y que el APK esté firmado con keystore de producción.
- **Prioridad:** P1 (Alta).

---

### [CFG-003] Fuga de JWT Bearer al probar o cambiar URL de servidor en `SettingsView`
- **Severidad:** HIGH | **CVSS v3.1:** 7.5 (`AV:N/AC:L/PR:N/UI:R/S:U/C:H/I:N/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `mobile/lib/views/settings/settings_view.dart:374-400`, `mobile/lib/controllers/settings_controller.dart:60-135`, `mobile/lib/core/config/app_config.dart:61-73`, `mobile/lib/core/network/api_client.dart:26-34, 89-97`
- **Endpoint afectado:** `GET /api/health` (enviado al servidor arbitrario).
- **Descripción técnica:** Al pulsar "Probar conexión" o "Guardar servidor" con una URL arbitraria, `ApiClient` aplica la nueva `baseUrl` y el interceptor `onRequest` adjunta `Authorization: Bearer <token>` si hay sesión activa.
- **Evidencia:** `api_client.dart:27-30` y `settings_controller.dart:116`.
- **Condiciones de reproducción:** Con sesión iniciada en la app, abrir Ajustes, escribir URL de servidor controlado y pulsar "Probar conexión".
- **Impacto:** Exfiltración del JWT activo (válido 168 h) hacia un servidor no confiable.
- **Referencia:** OWASP MASVS-NETWORK / CWE-200.
- **Solución recomendada:** Usar un `Dio` aislado sin interceptor auth para `health()`, cerrar sesión antes de cambiar `baseUrl` y deshabilitar URL libre en `kReleaseMode`.
- **Ejemplo de corrección:** Instanciar `Dio(BaseOptions(baseUrl: testUrl))` en `testConnection`.
- **Prueba de regresión:** Test unitario verificando que `testConnection` no envía cabecera `Authorization`.
- **Prioridad:** P1 (Alta).

---

### [AUTH-005] Credenciales administrativas prellenadas en `LoginController` y fallback débil en `seed.py`
- **Severidad:** HIGH | **CVSS v3.1:** 7.5 (`AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `mobile/lib/controllers/login_controller.dart:13-18`, `backend/db/seed.py:161-162`, `backend/scripts/init_db.py:82-83`
- **Endpoint afectado:** `POST /api/auth/login`, `POST /api/mobile/login`
- **Descripción técnica:** El cliente Flutter inicializa los campos de email y contraseña con credenciales administrativas por defecto (redactadas) presentes en el binario APK.
- **Evidencia:** Lectura directa de `login_controller.dart:13-18`.
- **Condiciones de reproducción:** Descompilar el APK o abrir la pantalla de Login en la app.
- **Impacto:** Exposición de credenciales administrativas en el cliente y compromiso total si el backend usa la contraseña semilla por defecto.
- **Referencia:** OWASP M1:2024 (Improper Credential Usage) / CWE-798.
- **Solución recomendada:** Dejar `emailController` y `passwordController` vacíos y exigir `ADMIN_PASSWORD` fuerte en `seed.py`.
- **Ejemplo de corrección:** `final TextEditingController emailController = TextEditingController();`
- **Prueba de regresión:** Verificar en widget test que `LoginView` inicia con campos vacíos.
- **Prioridad:** P1 (Alta).

---

### [AUTH-003] Ausencia de Rate Limiting en endpoints de autenticación, verificación y recuperación
- **Severidad:** HIGH | **CVSS v3.1:** 7.5 (`AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:L`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/api/routes/auth.py:91-220, 392-425`, `backend/api/routes/mobile.py:61-90`, `backend/api/server.py`
- **Endpoint afectado:** `/api/auth/login`, `/api/mobile/login`, `/api/auth/register`, `/api/auth/verify-email`, `/api/auth/forgot-password`, `/api/auth/reset-password`
- **Descripción técnica:** No existe middleware ni limitador de tasa en backend para frenar intentos repetidos de login, envío de correos o verificación.
- **Evidencia:** Ausencia de librerías o dependencias de rate limiting en `requirements.txt` y rutas en `auth.py`/`mobile.py`.
- **Condiciones de reproducción:** Enviar ráfagas de peticiones `POST /api/auth/login` desde una misma IP.
- **Impacto:** Ataques de fuerza bruta / credential stuffing, abuso de cuota de correo y degradación de CPU por hashing `bcrypt`.
- **Referencia:** OWASP API4:2023 / CWE-307.
- **Solución recomendada:** Integrar `slowapi` (o limitador en Redis/gateway) por IP y cuenta, más bloqueo temporal tras fallos consecutivos.
- **Ejemplo de corrección:** `@limiter.limit("5/minute")` en `/login` y `/forgot-password`.
- **Prueba de regresión:** Test enviando >5 intentos fallidos consecutivos validando respuesta `429 Too Many Requests`.
- **Prioridad:** P1 (Alta).

---

### [AUTH-004] Evasión trivial de cuotas en Modo Invitado y `/api/guest/preview` sin límites
- **Severidad:** HIGH | **CVSS v3.1:** 7.5 (`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/services/guest_trial_service.py:38-50, 81-99`, `backend/api/routes/guest.py:64-205`
- **Endpoint afectado:** `POST /api/guest/analyze`, `POST /api/guest/ask`, `POST /api/guest/preview`
- **Descripción técnica:** Aunque el backend valida las cuotas de `guest_trials` en BD, el identificador `plano_guest_id` se regenera automáticamente si el cliente omite o cambia la cookie. `/api/guest/preview` no tiene cuota ni límite de tamaño.
- **Evidencia:** `guest_trial_service.py:38-50` y `guest.py:157-205`.
- **Condiciones de reproducción:** Realizar peticiones a `/api/guest/analyze` o `/api/guest/ask` descartando la cookie `plano_guest_id` en cada llamada.
- **Impacto:** Consumo ilimitado y gratuito de cómputo (YOLO, OCR, PDF) y tokens de pago de LLM.
- **Referencia:** OWASP API4:2023 / CWE-770.
- **Solución recomendada:** Aplicar rate limiting estricto por IP en `/api/guest/*`, firmar la cookie con HMAC y limitar tamaño en `/api/guest/preview`.
- **Ejemplo de corrección:** Cuota máxima diaria por IP en Redis/BD antes de crear nuevos `guest_trials`.
- **Prueba de regresión:** Verificar que múltiples solicitudes sin cookie desde la misma IP alcancen `429` al superar el límite.
- **Prioridad:** P1 (Alta).

---

### [API-004] `complete_demo_checkout` no valida `billing_mode() == "demo"` ni invalida `jti` (Replay)
- **Severidad:** HIGH | **CVSS v3.1:** 8.1 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/services/billing_checkout_service.py:39, 145-148, 386-418`, `backend/api/routes/billing.py:115-122`
- **Endpoint afectado:** `POST /api/billing/checkout/complete`
- **Descripción técnica:** `complete_demo_checkout` no comprueba si el servidor está en modo `demo` ni registra el `jti` del `session_token` consumido, permitiendo reutilizar el mismo token repetidamente.
- **Evidencia:** `billing_checkout_service.py:386-418`.
- **Condiciones de reproducción:** Reenviar `POST /api/billing/checkout/complete` con el mismo `session_token` múltiples veces.
- **Impacto:** Emisión repetida de comprobantes, extensión indebida de vigencia y activación sin pago si existe un token demo válido.
- **Referencia:** OWASP API5:2023 / CWE-294, CWE-840.
- **Solución recomendada:** Verificar `if billing_mode() != "demo": raise HTTPException(403)` y persistir `jti` consumido.
- **Ejemplo de corrección:** Tabla o columna `consumed_checkout_jtis` verificada atómicamente antes de activar el plan.
- **Prueba de regresión:** Segundo `POST /api/billing/checkout/complete` con el mismo `session_token` debe devolver `409` o `400`.
- **Prioridad:** P1 (Alta).

---

### [API-006] BFLA: Rol `viewer` puede renombrar proyectos
- **Severidad:** HIGH | **CVSS v3.1:** 6.5 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/services/home_project_service.py:663-675, 1228`
- **Endpoint afectado:** `PATCH`/`PUT /api/home-projects/{project_id}/rename`, `/api/mobile/home-projects/{project_id}/rename`
- **Descripción técnica:** `update_home_project` asigna `min_role = "viewer" if is_only_rename else "editor"` y `_permissions_for_role` otorga `"can_rename_project": is_member`.
- **Evidencia:** `home_project_service.py:663-675`.
- **Condiciones de reproducción:** Un usuario invitado como `viewer` envía `PATCH /api/home-projects/{project_id}/rename`.
- **Impacto:** Alteración de metadatos de proyectos por usuarios de solo lectura.
- **Referencia:** OWASP API5:2023 / CWE-285.
- **Solución recomendada:** Exigir `min_role="editor"` (o `"owner"`) para renombrar.
- **Ejemplo de corrección:** `min_role = "editor"` en `update_home_project`.
- **Prueba de regresión:** Test con usuario `viewer` intentando renombrar debe recibir `403`.
- **Prioridad:** P1 (Alta).

---

### [FILE-001] Consumo ilimitado de RAM/CPU (DoS) al leer archivos completos antes de validar tamaño y rasterizar sin límites
- **Severidad:** HIGH | **CVSS v3.1:** 7.5 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:N/A:H`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/api/routes/analyze.py:118, 432`, `backend/api/routes/home_projects.py:605`, `backend/services/cad_service.py:521-523`, `backend/core/pipeline.py:108`
- **Endpoint afectado:** `POST /api/analyze`, `POST /api/mobile/analyze`, `POST /api/plano/preview`, `POST /api/home-projects/{id}/stages/{n}/documents`
- **Descripción técnica:** `await file.read()` carga todo el archivo en RAM antes de validar `plan.max_file_mb` (y `/api/plano/preview` no valida tamaño). Tampoco se limita el conteo de páginas PDF en `_page_ink_score` ni los megapíxeles al decodificar imágenes.
- **Evidencia:** `analyze.py:118, 432` y `home_projects.py:605`.
- **Condiciones de reproducción:** Subir un archivo de gran tamaño o un PDF/imagen de dimensiones extremas a `/api/plano/preview`.
- **Impacto:** Agotamiento de memoria (OOM) y bloqueo de workers del servidor.
- **Referencia:** OWASP API4:2023 / CWE-400, CWE-770.
- **Solución recomendada:** Leer por chunks de 1 MB abortando con HTTP 413 al superar el límite, acotar páginas PDF y validar dimensiones máximas de imagen.
- **Ejemplo de corrección:** Función helper `read_upload_limited(file, max_bytes)` con `HTTPException(413)`.
- **Prueba de regresión:** Subir archivo simulado mayor al límite y confirmar respuesta `413` sin consumo excesivo de memoria.
- **Prioridad:** P1 (Alta).

---

### [FILE-002] Validación de archivos basada únicamente en extensión y MIME declarado por el cliente
- **Severidad:** HIGH | **CVSS v3.1:** 7.1 (`AV:N/AC:L/PR:L/UI:N/S:U/C:L/I:H/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/api/routes/analyze.py:120, 434`, `backend/services/storage_service.py:36-38`, `backend/api/routes/home_projects.py:615, 648`
- **Endpoint afectado:** Subida y descarga de planos y documentos de proyecto.
- **Descripción técnica:** Solo se valida la extensión del archivo y en documentos de proyecto se almacena y sirve `file.content_type` enviado por el cliente en `FileResponse(..., media_type=doc.mime_type)`.
- **Evidencia:** `home_projects.py:615, 648` y `storage_service.py:36-38`.
- **Condiciones de reproducción:** Subir un archivo HTML/SVG renombrado con extensión permitida y `Content-Type: text/html` o `image/svg+xml`.
- **Impacto:** Riesgo de XSS almacenado si se abre en navegador o fallos en parsers nativos con archivos falsificados.
- **Referencia:** OWASP API8:2023 / CWE-434.
- **Solución recomendada:** Validar magic bytes en servidor y derivar `media_type` desde tipo verificado con `Content-Disposition: attachment` y `X-Content-Type-Options: nosniff`.
- **Ejemplo de corrección:** Verificar firma `%PDF-`, PNG, JPEG, `PK\x03\x04` antes de guardar en disco.
- **Prueba de regresión:** Subir archivo con extensión `.pdf` y contenido de texto plano; debe rechazarse con `400`.
- **Prioridad:** P1 (Alta).

---

### [FILE-007] Persistencia local de planos sin cifrar en `ChatAttachmentCache` tras cerrar sesión
- **Severidad:** HIGH | **CVSS v3.1:** 6.2 (`AV:L/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `mobile/lib/core/utils/chat_attachment_cache.dart:14-40, 54-72, 108-119`, `mobile/lib/services/auth_service.dart:153-168`
- **Endpoint afectado:** N/A (Almacenamiento local Flutter).
- **Descripción técnica:** `ChatAttachmentCache` guarda copias Base64 en `ApplicationSupportDirectory` sin cifrar ni particionar por `userId`, y `AuthService.logout()` / `handleUnauthorized()` no limpian la caché en disco ni en RAM (`_lastUserUpload`).
- **Evidencia:** `auth_service.dart:153-168` solo limpia `_secureStorage.clearToken()` y FCM.
- **Condiciones de reproducción:** Analizar un plano, cerrar sesión e iniciar sesión con otra cuenta en el mismo dispositivo.
- **Impacto:** Fuga de planos arquitectónicos confidenciales entre usuarios en dispositivos compartidos o con acceso al sistema de archivos.
- **Referencia:** OWASP M9:2024 / MASVS-STORAGE-2 / CWE-922.
- **Solución recomendada:** Implementar `ChatAttachmentCache.instance.clear()` e invocarlo en `logout()` y `handleUnauthorized()`.
- **Ejemplo de corrección:** Borrar directorios `user_plan_uploads` y `annotated_plans` y limpiar mapas en RAM al cerrar sesión.
- **Prueba de regresión:** Verificar tras `logout()` que `_byFilename`, `_byAnalysisId`, `_lastUserUpload` y archivos en caché queden vacíos.
- **Prioridad:** P1 (Alta).

---

### [AI-001] Prompt Injection directa e indirecta en consultas de IA y análisis de planos
- **Severidad:** HIGH | **CVSS v3.1:** 7.3 (`AV:N/AC:L/PR:L/UI:N/S:U/C:L/I:H/A:N`)
- **Estado:** Confirmado | **Confianza:** Alta
- **Archivo y línea:** `backend/services/plan_conversation_service.py:200-210, 230-252`, `backend/services/architect_ai_service.py:267-308`, `backend/services/gemini_vision_detector.py:35-100`
- **Endpoint afectado:** `POST /api/ask`, `POST /api/analyze`, `POST /api/mobile/analyze`, `POST /api/analyze/followup`
- **Descripción técnica:** Entradas no confiables (mensaje del usuario, `original_filename`, snippets web de DuckDuckGo y texto extraído del plano por Gemini Vision) se interpolan directamente en el prompt del LLM sin delimitadores ni aislamiento de instrucciones.
- **Evidencia:** `plan_conversation_service.py:200-210` y `architect_ai_service.py:267-308`.
- **Condiciones de reproducción:** Enviar instrucciones adversarias en `message`, en el nombre del archivo o embebidas como texto dentro de un plano.
- **Impacto:** Manipulación del veredicto arquitectónico, evasión de reglas normativas o filtración del prompt de sistema.
- **Referencia:** OWASP LLM01:2025 (Prompt Injection) / CWE-77.
- **Solución recomendada:** Encapsular entradas no confiables en etiquetas delimitadoras (p. ej. `<user_input>`, `<web_snippet>`), instruir al sistema para tratarlas estrictamente como datos y validar esquemas de salida.
- **Ejemplo de corrección:** Envolver `q` y `web_sources` en bloques delimitados y truncar/sanitizar `original_filename`.
- **Prueba de regresión:** Test verificando que el formateador de contexto escapa/delimita etiquetas de control.
- **Prioridad:** P1 (Alta).

---

### Hallazgos Confirmados de Severidad MEDIUM (Resumen estructurado)

| ID | Nombre | Archivo y línea | Endpoint / Componente | Causa raíz e Impacto | Remediación y Prioridad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **AUTH-006** | Reutilización de tokens `password_reset` y JWTs activos tras cambio de clave | `password_reset_service.py:31-49, 90-116`, `account_service.py:26-60` | `POST /api/auth/reset-password`, `PATCH /api/auth/me/password` | JWT stateless sin invalidación de `jti` usado ni `token_version` en `User`. Permite reusar enlace de reset en 60 min y mantener sesiones robadas. (OWASP API2, CWE-613). | Persistir `jti` consumido y añadir `token_version` en `User`. (**P2**) |
| **AUTH-007** | Cierre de sesión inefectivo en servidor | `auth_service.py:13`, `deps.py:40-65`, `mobile/.../auth_service.dart:153-161` | Sesión JWT (`168 h`) | Logout solo borra JWT en móvil; no existe revocación en servidor. (CWE-613). | Acortar TTL + refresh tokens o endpoint `/logout` con revocación. (**P2**) |
| **AUTH-008** | Condición de carrera (TOCTOU) en cuotas de Modo Invitado | `guest.py:99-130, 149-151`, `guest_trial_service.py:81-114` | `POST /api/guest/analyze`, `/ask` | Lectura sin bloqueo antes de inferencia y registro posterior permite exceder cuota con concurrencia. (CWE-362). | Incremento atómico condicional en BD antes de ejecutar IA. (**P2**) |
| **AUTH-009** | Enumeración de cuentas en Auth y Verificación | `auth.py:96-102, 153-157, 190-192, 216-220`, `email_verification_service.py:109-121` | `/api/auth/register`, `/login`, `/verification-status`, `/forgot-password` | Mensajes/códigos distintos revelan existencia de correo, uso de Google y estado de verificación. (CWE-204). | Unificar respuestas genéricas. (**P2**) |
| **AUTH-010** | JWT OAuth en query string y cookie guest sin `secure` | `auth.py:271-274`, `google_auth_view.dart:41-46`, `guest_trial_service.py:42-49` | `GET /api/auth/google/callback`, `/api/guest/*` | Redirect `302` expone `?access_token=<jwt>` en logs/historial; cookie `plano_guest_id` sin `secure=True`. (CWE-598, CWE-614). | Intercambiar código efímero vía `POST`; `secure=True` bajo HTTPS. (**P2**) |
| **API-005** | Condiciones de carrera (TOCTOU) en cuotas, proyectos, reembolsos y recibos | `subscription_service.py:116-143, 192-208, 271-294, 437-536`, `refund_service.py:243-298`, `billing_receipt_service.py:66-75` | `/api/analyze`, `/ask`, `/home-projects`, `/refunds` | Check-then-act sin `FOR UPDATE` ni `UPDATE` atómico permite superar límites o duplicar reembolsos. (CWE-362). | Bloqueo `with_for_update()` o `UPDATE` atómico. (**P2**) |
| **API-007** | `editor` puede alterar apartados ajenos, etapas cerradas y hallazgos IA | `home_project_service.py:796-877, 1198-1208`, `home_ai_review_service.py:469-557` | Rutas `stages`, `sections`, `ai-findings` | `_require_unassigned_section_owner` solo bloquea si `assigned_to_user_id is None`; `editor` edita etapas `completed` y aprueba/descarta hallazgos IA. (CWE-285). | Restringir a `assignee` o `owner`/`admin`. (**P2**) |
| **API-008** | Exposición de directorio completo de usuarios a `support` | `backend/api/routes/admin.py:371-394` | `GET /api/admin/users` | Usa `require_support_staff` en lugar de `require_admin`. (OWASP API5, CWE-285). | Cambiar a `Depends(require_admin)`. (**P2**) |
| **API-009** | Impersonación sin registro de auditoría ni notificación | `backend/api/routes/support.py:152-195` | `POST /api/support/impersonate/{user_id}` | `support`/`admin` genera JWT de 4 h sin log persistente en BD ni ticket obligatorio. (CWE-778). | Registrar evento en tabla de auditoría y exigir motivo. (**P2**) |
| **API-010** | Falta de idempotencia concurrente en `complete_stripe_checkout` | `billing_checkout_service.py:508-573, 625-626` | `GET /stripe/complete`, `POST /webhook/stripe` | Concurrencia cliente/webhook puede emitir doble recibo y correo. (CWE-362). | `SELECT ... FOR UPDATE` + `UNIQUE(payment_ref)`. (**P2**) |
| **FILE-003** | Parámetro `weights` sin allowlist (bypass de plan `free` y ruta arbitraria) | `analyze.py:81-95`, `subscription_service.py:477-484`, `pipeline.py:88-96` | `POST /api/analyze`, `/mobile/analyze`, `/followup` | Ruta libre en `weights` + detección por subcadena `"demo_planos"` permite evadir `allow_real_model`. (CWE-22, CWE-285). | Enum cerrado (`"default"`, `"demo"`). (**P2**) |
| **FILE-004** | IDOR en descarga de análisis sin dueño (`user_id is None`) y JWT en `?token=` | `analyze.py:475-491, 512-516, 548-552`, `mobile_api_service.dart:211, 224` | `GET /api/analyses/{id}/dossier.pdf`, `/export.dxf` | Permite acceso anónimo si `analysis.user_id is None` y expone JWT en URL; bug móvil omite `$analysisId`. (OWASP API1, CWE-639, CWE-598). | Exigir `get_current_user`, denegar `user_id is None`, quitar `?token=`. (**P2**) |
| **AI-002** | API key de Gemini en URL y fuga de errores en `/api/ask/status` | `llm_service.py:64-73, 137-140, 251-258`, `ask.py:24-38` | `GET /api/ask/status` | `?key=` en URL de Gemini y exposición pública de `_last_error` con URLs internas. (CWE-200, CWE-598). | Usar header `x-goog-api-key` y ocultar `_last_error`. (**P2**) |
| **AI-003** | Consumo excesivo de tokens y bloqueo de event loop en rutas `async` | `ask.py:42-45`, `analyze.py:107, 295`, `llm_service.py:116-174` | `POST /api/ask`, `/analyze`, `/followup` | Sin `max_length` en `message` ni `maxOutputTokens`; 7 modelos en cascada síncrona `urllib`. (OWASP LLM04/LLM10). | Limitar `message` y `maxOutputTokens`; usar `asyncio.to_thread`. (**P2**) |
| **CFG-004** | CORS `allow_origins=["*"]` y falta de headers de seguridad HTTP | `backend/api/server.py:77-115` | Global (FastAPI) | Sin `X-Content-Type-Options`, `X-Frame-Options`, `HSTS`, `CSP` y CORS abierto. (CWE-942, CWE-693). | Restringir orígenes y añadir middleware de headers. (**P2**) |
| **CFG-005** | Token FCM no desvinculado cuando la sesión expira por `401` | `api_client.dart:35-41`, `auth_service.dart:163-168` | `ApiClient` / FCM | En `401` no se limpia/desvincula el token FCM, pudiendo recibir push de la sesión anterior. (CWE-613). | Limpiar token FCM en `handleUnauthorized()`. (**P2**) |
| **CFG-006** | Credenciales por defecto y MySQL expuesto en `0.0.0.0:3307` | `docker-compose.yml:6-15, 28-30` | Despliegue Docker | Contraseñas débiles por defecto y puerto BD público. (CWE-798). | Enlazar `127.0.0.1:3307:3306` y exigir `.env`. (**P2**) |

---

### Hallazgos Confirmados de Severidad LOW (Resumen)
- **AUTH-011:** `google_oauth_service.py:117` verifica `email_verified is False` en vez de `is not True`, y no valida explícitamente claims `aud`/`iss` del `id_token`. (**P3**)
- **AUTH-012:** `get_optional_user` (`backend/api/deps.py:68-79`) no verifica `is_active` ni `email_verified`. (**P3**)
- **AUTH-013:** `GET /api/auth/reset-password/validate` envía token de reset en query string `?token=`. (**P3**)
- **API-011:** `home_ai_review_service.py:184-193` acepta ruta libre en `weights`. (**P3**)
- **API-012:** Códigos de invitación de proyecto de 6 dígitos (TTL 14 días) sin rate limit (`home_project_service.py:2211, 2230`). (**P3**)
- **API-013:** `support_service.py:85-92` no valida pertenencia de `related_chat_id` / `related_analysis_id`. (**P3**)
- **FILE-005:** Fallback de búsqueda de chat en `analyze.py:338-339` omite `Chat.user_id == user.id`. (**P3**)
- **AI-004:** `openExternalUrl` (`mobile/lib/core/utils/external_url.dart:3-7`) no restringe esquemas a `http`/`https`. (**P3**)
- **CFG-007:** `/api/health` y `/api/config` (`server.py:164-251`) exponen `str(exc)` de BD y rutas internas de pesos. (**P3**)
- **CFG-008:** `push_notification_service.dart:144-196` no valida formato de `projectId` extraído del payload FCM. (**P3**)

---

## 4. Hallazgos Potenciales y Riesgos Residuales

1. **Open Redirect / fuga de JWT en Google OAuth (`auth.py:232-234`):** Depende de si el reverse proxy en producción sanitiza `Host` / `X-Forwarded-Host` (no verificable en código fuente).
2. **Deserialización en carga de pesos YOLO (`core/pipeline.py:88-96`):** Potencial escalación si un atacante lograra referenciar un `.pt` controlado vía `weights`.
3. **Borrado en cascada incompleto en `account_service.py:63-102`:** Algunas relaciones en `User` (`models.py:66-95`) no definen cascada en ORM; si faltan `ON DELETE CASCADE` en MySQL, `delete_own_account` puede fallar.
4. **Rutas móviles sin `assert_can_use_mobile_app`:** `mobile_home_projects.py` no invoca explícitamente esta validación (por confirmar si es intención de negocio).

---

## 5. Decisión de Publicación en Google Play

### **Conclusión: NO APTA**

Existen **vulnerabilidades críticas y altas confirmadas** que bloquean la publicación en Google Play y la puesta en producción:
- **En el cliente Android/Flutter:** `android:usesCleartextTraffic="true"`, firma `release` con clave `debug`, ausencia de ofuscación R8, credenciales administrativas prellenadas en `LoginController`, fuga del JWT activo al probar servidores en `SettingsView` y persistencia de planos en `ChatAttachmentCache` tras cerrar sesión.
- **En el backend:** Account Takeover de cuentas no verificadas (`update-unverified-email` sin contraseña), borrado físico de archivos antes de validar permisos (`delete_stage_document`), fallback hardcodeado de `JWT_SECRET_KEY`, ausencia de rate limiting y evasión en modo invitado/checkout demo.

*Nota: Esta auditoría identifica los hallazgos dentro del alcance efectivamente verificado; la corrección de estos puntos es necesaria pero no sustituye pruebas dinámicas completas sobre un APK firmado y su entorno de despliegue final.*
