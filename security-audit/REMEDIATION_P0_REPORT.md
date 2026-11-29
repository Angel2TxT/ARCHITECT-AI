# Reporte de Remediación Fase P0 — ARCHITECT-AI

**Rama:** `security/hardening` (creada desde `main`, commit base `9019833`)  
**Fecha:** 2026-11-28  
**Metodología:** Skill `security-audit`, verificación independiente y pruebas de regresión en backend y Flutter.

---

## 1. Resumen Ejecutivo

Se completaron y verificaron las **correcciones críticas y bloqueantes de P0** en la rama `security/hardening`, conservando el diseño visual, las funcionalidades existentes y la compatibilidad entre `movil_architect` y el backend FastAPI:

1. **`AUTH-001` (CRITICAL):** Contraseña obligatoria en `POST /api/auth/update-unverified-email`.
2. **`API-002` (CRITICAL):** Validación de permisos antes de borrar registros/archivos en `delete_stage_document` + registro de advertencia si falla `path.unlink()` post-commit.
3. **`API-001` (CRITICAL):** Corrección de firma de `_require_project_access` en `get_project_budget` y `update_project_budget`.
4. **`CFG-001` (CRITICAL):** Eliminación del fallback hardcodeado de `JWT_SECRET_KEY` (fallo cerrado con `RuntimeError`).
5. **`AUTH-005` (HIGH/P0):** Eliminación de credenciales administrativas prellenadas en `LoginController` y auditoría de referencias en el repositorio.
6. **`CFG-003` (HIGH/P0):** Eliminación de fuga de JWT Bearer y cookies al probar o cambiar la URL del servidor en `SettingsView` / `SettingsController` / `ApiClient`.

---

## 2. Detalle de Correcciones Implementadas

### 2.1 `AUTH-001` — Contraseña obligatoria en `update-unverified-email` y compatibilidad OAuth
- **Archivos modificados:**
  - `backend/api/schemas.py:164-167`: `password: str = Field(..., min_length=1)` obligatorio en `UpdateUnverifiedEmailRequest`.
  - `backend/services/email_verification_service.py:194-216`: verifica `user.is_active`, `user.password_hash` y `verify_password(password, user.password_hash)` de forma incondicional.
  - `mobile/lib/services/auth_service.dart:127-148`: envía `password` en `updateUnverifiedEmail(...)`.
  - `mobile/lib/views/register/verify_email_view.dart:141-273`: solicita la contraseña (`obscureText: true`), protege `setDialogState` con `dialogContext.mounted` y libera `passwordController.dispose()`.
- **Validación con usuarios legítimos y Google OAuth:**
  - Usuarios locales no verificados pueden corregir su correo ingresando su contraseña y reciben un nuevo código HMAC-SHA256 válido.
  - Cuentas Google OAuth nacen con `email_verified=True` (`user_oauth_service.py`), por lo que `update_unverified_email` las rechaza con `400 "La cuenta ya está verificada"` (verificado en `test_email_verification.py`).

### 2.2 `API-002` — Consistencia archivo-BD y orden de permisos en `delete_stage_document`
- **Archivo modificado:** `backend/services/home_project_service.py:5, 2520-2585`.
- **Comportamiento:** Valida `_require_unassigned_section_owner(section, actor_role)` **antes** de `db.delete(doc)` y `db.commit()`. Ejecuta `path.unlink()` únicamente tras confirmar `db.commit()`. Si `path.unlink()` falla por `OSError` después del commit, registra `logging.warning(...)` con la ruta y el `document_id` para trazabilidad operativa sin corromper la respuesta ni el estado de la BD.

### 2.3 `API-001` — Control de acceso en Presupuestos
- **Archivos modificados:** `backend/services/home_project_service.py:2801-2855`, `backend/tests/test_home_project_budget.py:27-55`.
- **Comportamiento:** Obtiene `project = get_home_project(db, user.id, project_id)` y valida `_require_project_access(db, project, user.id, min_role="viewer"|"editor")`.

### 2.4 `CFG-001` — Configuración y rotación segura de `JWT_SECRET_KEY`
- **Archivo modificado:** `backend/services/auth_service.py:1-34`.
- **Comportamiento:** `_load_jwt_secret()` exige `JWT_SECRET_KEY` en entorno con `len >= 32` y rechaza los valores de ejemplo conocidos (`cambia-esto-en-produccion-plano-ia-2024`, `genera-un-secreto-largo-y-aleatorio`), lanzando `RuntimeError` si no se cumple.
- **Guía de configuración y rotación segura:**
  1. Generar un secreto criptográfico de 64 caracteres hex (256 bits) o Base64URL:
     ```bash
     python -c "import secrets; print(secrets.token_urlsafe(48))"
     ```
  2. Definir `JWT_SECRET_KEY=<valor_generado>` en `backend/.env` o en el gestor de secretos del entorno (nunca en código fuente ni en `docker-compose.yml` con valores por defecto).
  3. **Rotación:** Reemplazar `JWT_SECRET_KEY` en el entorno y reiniciar los workers del backend. Esto invalida inmediatamente todos los JWT Bearer emitidos previamente (`ACCESS_TOKEN_EXPIRE_HOURS`), obligando a los usuarios a reautenticarse. Para rotación sin caída abrupta en producción, se recomienda en fases posteriores implementar verificación dual (`JWT_SECRET_KEY` actual + `JWT_SECRET_KEY_PREVIOUS` temporal) o `token_version` por usuario.

### 2.5 `AUTH-005` — Eliminación de credenciales administrativas prellenadas y auditoría de secretos
- **Archivo modificado:** `mobile/lib/controllers/login_controller.dart:13-14`.
- **Cambio:** `emailController` y `passwordController` se inicializan vacíos (`TextEditingController()`), eliminando las credenciales administrativas por defecto del código Dart compilado en el APK (`libapp.so`).
- **Otras referencias encontradas en el repositorio (backend/scripts):**
  - `backend/db/seed.py:162`: fallback `"admin123"` si falta `ADMIN_PASSWORD`.
  - `backend/scripts/init_db.py:83`: imprime contraseña admin en consola.
  - `backend/scripts/generate_full_sql_dump.py:166`: inserta usuario admin semilla con hash de `"admin123"`.
  - `backend/scripts/simulate_full_home_project.py:466-467`: argumentos por defecto de simulación local.
  - `backend/.env.example:13-14`: valores de ejemplo.
- **Exposición en APK y rotación:** Cualquier APK compilado antes de este cambio contenía esas cadenas en `libapp.so`. **Requiere rotación:** si algún entorno desplegado o base de datos accesible usó la cuenta semilla por defecto, se debe rotar inmediatamente la contraseña del administrador en BD (solicitar autorización antes de modificar entornos reales).

### 2.6 `CFG-003` — Eliminación de fuga de JWT Bearer y cookies en `SettingsView` / `ApiClient`
- **Archivos modificados:**
  - `mobile/lib/core/network/api_client.dart:1-166`:
    - `followRedirects = false` y `maxRedirects = 0` en `_dio.options` y en `probeDio`.
    - `onRequest` verifica `baseUrl.isNotEmpty && isSameOrigin(baseUrl, targetUrl)` antes de adjuntar `Authorization: Bearer <token>`, eliminando el header si el origen difiere.
    - `probeUnauthenticatedGet(baseUrl, path)` crea un `Dio` aislado **sin** interceptor de `Authorization`, **sin** `CookieManager` y **sin** redirecciones, cerrándolo en `finally`.
    - `setBaseUrl(url)` detecta cambio de origen (`scheme://host:port`) y ejecuta `clearSessionForOriginChange()`, limpiando JWT (`_secureStorage.clearToken()`), token FCM (`_secureStorage.clearFcmToken()`), cookies (`_cookieJar?.deleteAll()`) y disparando `onServerOriginChanged`.
  - `mobile/lib/core/app_services.dart:8, 53, 71-75`: conecta `cookieJar` a `ApiClient` y asigna `onServerOriginChanged` para limpiar sesión en memoria (`authService.handleUnauthorized()`) y `ChatAttachmentCache.instance.clear()`.
  - `mobile/lib/core/utils/chat_attachment_cache.dart:19-36`: implementa `clear()` en RAM y disco.
  - `mobile/lib/services/mobile_api_service.dart:37-56`: expone `probeHealth(baseUrl)` sobre `probeUnauthenticatedGet`.
  - `mobile/lib/controllers/settings_controller.dart:62-164`: `testConnection()` y `save()` validan el esquema (`https` obligatorio en `kReleaseMode`) y llaman a `probeHealth(...)` sin mutar `_apiClient` ni enviar credenciales; `save()` solo actualiza `setBaseUrl` si `probeHealth` responde `ok: true`.

---

## 3. Resultados de Pruebas Ejecutadas

### 3.1 Suite Backend (`unittest`)
```powershell
cd backend; ..\.venv\Scripts\python.exe -m unittest tests/test_p0_security_regressions.py tests/test_auth_validation.py tests/test_email_verification.py tests/test_home_project_rename.py tests/test_home_project_rules.py tests/test_mobile_api.py tests/test_billing_checkout.py
```
- **Resultado:** `Ran 44 tests in 9.910s` — **44/44 OK**.
- **Nota:** `tests/test_home_project_budget.py` requiere `pytest` (no instalado en `.venv`), pero su lógica quedó cubierta en `test_api_001_budget_uses_real_project_access_and_enforces_roles` dentro de `test_p0_security_regressions.py`.

### 3.2 Análisis Estático Flutter (`flutter analyze --no-pub`)
- **Resultado:** **0 errores, 0 advertencias**.
- Únicamente 1 `info` preexistente en archivo no modificado: `lib\views\register\register_view.dart:2:8 - unnecessary_import`.

### 3.3 Suite de Pruebas Flutter (`flutter test --no-pub`)
- **Resultado:** **43 pruebas OK, 1 fallo preexistente** (`43 passed, 1 failed`).
- **Nuevas pruebas de regresión P0 (`mobile/test/core/api_client_security_test.dart`):** **4/4 OK** (`AUTH-005` campos vacíos en `LoginController`, `CFG-003` `probeUnauthenticatedGet` sin `Authorization`/`Cookie`, eliminación de `Authorization` cross-origin, limpieza de JWT/FCM/cookies al cambiar de origen).
- **`mobile/test/controllers/settings_controller_test.dart`:** Todas las pruebas OK.
- **Fallo preexistente (no ocultado):** `mobile/test/controllers/splash_controller_test.dart:164` (`FakeAuthService` no implementa `pendingVerificationEmail()`).

### 3.4 Emulador Android (`adb devices`)
- `emulator-5554` detectado conectado, pero el repositorio **no cuenta con carpeta `mobile/integration_test/`**, por lo que no existen pruebas de integración E2E definidas para ejecutar en emulador.

---

## 4. Auditoría Independiente
Un subagente `security-auditor` independiente revisó las correcciones de `AUTH-001`, `API-002`, `API-001`, `CFG-001`, `AUTH-005` y `CFG-003`:
- Dictaminó **CERRADOS** los hallazgos P0 principales.
- Señaló dos endurecimientos adicionales en `CFG-003` (`onServerOriginChanged` conectado a `ChatAttachmentCache.clear()` + `authService.handleUnauthorized()`, y `baseUrl.isNotEmpty` en `ApiClient.onRequest`), ambos **ya implementados y revalidados** con `flutter analyze` y `flutter test`.

**Estado:** Fase P0 completada. Esperando autorización del usuario para iniciar la **Fase P1**.
