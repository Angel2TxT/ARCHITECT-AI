# Plan de Remediación Priorizado — ARCHITECT-AI

Plan de acción ordenado por prioridad de riesgo e impacto para llevar la aplicación a un estado apto para producción y publicación en Google Play.

---

## Fase 0 — Bloqueadores Críticos (Inmediato / Antes de cualquier despliegue o release)

1. **`AUTH-001` (CRITICAL) — Exigir contraseña obligatoria en `update-unverified-email`:**
   - Cambiar `password: str` (no opcional) en `UpdateUnverifiedEmailRequest` (`backend/api/schemas.py:167`).
   - En `backend/services/email_verification_service.py:210`, rechazar siempre si `not user.password_hash or not verify_password(password, user.password_hash)` (sin condicionar a `if password is not None`).
   - Solicitar la contraseña en el diálogo de corrección de correo en `mobile/lib/views/register/verify_email_view.dart` y enviarla desde `mobile/lib/services/auth_service.dart`.

2. **`API-002` (CRITICAL) — Validar permisos antes de borrar archivos físicos en `delete_stage_document`:**
   - En `backend/services/home_project_service.py:2535-2554`, consultar `section` y ejecutar `_require_unassigned_section_owner(section, actor_role)` **antes** de `db.delete(doc)` y `path.unlink()`. Ejecutar `path.unlink()` únicamente después de confirmar la autorización (idealmente tras `db.commit()`).

3. **`API-001` (CRITICAL) — Corregir llamada a `_require_project_access` en módulo de presupuesto:**
   - En `backend/services/home_project_service.py:2799-2800` y `2850-2851`, obtener `project = get_home_project(db, user.id, project_id)` y llamar `my_role = _require_project_access(db, project, user.id, min_role="viewer"|"editor")`.

4. **`CFG-001` (CRITICAL/HIGH) — Eliminar fallback hardcodeado de `JWT_SECRET_KEY`:**
   - En `backend/services/auth_service.py:11`, eliminar el valor por defecto `"cambia-esto-en-produccion-plano-ia-2024"` y lanzar `RuntimeError` al arrancar si `JWT_SECRET_KEY` falta o tiene menos de 32 bytes.

---

## Fase 1 — Prioridad Alta (Bloqueadores de Google Play y controles de abuso)

5. **`CFG-002` (HIGH) — Deshabilitar `usesCleartextTraffic` y configurar firma `release` + R8:**
   - En `mobile/android/app/src/main/AndroidManifest.xml:11`, cambiar a `android:usesCleartextTraffic="false"` y añadir `android:allowBackup="false"`. Usar `network_security_config.xml` solo en `src/debug/`.
   - En `mobile/android/app/build.gradle.kts:25, 38`, definir un `applicationId` propio, configurar `signingConfig` de release fuera de Git (`key.properties` / env) y habilitar `isMinifyEnabled = true` y `isShrinkResources = true`.

6. **`AUTH-005` (HIGH) — Eliminar credenciales admin prellenadas en `LoginController` y fallback débil en `seed.py`:**
   - Vaciar `emailController` y `passwordController` en `mobile/lib/controllers/login_controller.dart:13-18`.
   - Exigir `ADMIN_PASSWORD` explícito en `backend/db/seed.py` y eliminar el `print` de contraseña en `backend/scripts/init_db.py`.

7. **`CFG-003` (HIGH) — Evitar fuga de JWT al probar o cambiar servidor en `SettingsView`:**
   - Usar una instancia `Dio` sin interceptor de autenticación para `health()` / `testConnection` (`settings_controller.dart:116`).
   - Ejecutar `logout()` / limpiar token y caché antes de cambiar `baseUrl`.
   - Ocultar o restringir el cambio libre de URL en builds `release` (`kReleaseMode`), exigiendo `https://`.

8. **`FILE-007` (HIGH) — Limpiar `ChatAttachmentCache` al cerrar sesión o expirar token:**
   - Implementar `ChatAttachmentCache.instance.clear()` (limpiando mapas en RAM, `_lastUserUpload` y directorios en disco) e invocarlo en `AuthService.logout()` y `handleUnauthorized()`.

9. **`API-004` (HIGH) — Asegurar `complete_demo_checkout`:**
   - Validar `billing_mode() == "demo"` en `complete_demo_checkout` (`backend/services/billing_checkout_service.py`) y registrar `jti` consumido para impedir reutilización.

10. **`FILE-001` & `FILE-002` (HIGH) — Límites de tamaño por streaming y validación por magic bytes:**
    - Leer `UploadFile` por chunks con corte en HTTP 413 antes de cargar en RAM (`analyze.py`, `home_projects.py`, `plano_preview`, `guest/preview`).
    - Validar magic bytes reales (`%PDF-`, PNG, JPEG, WEBP, `PK\x03\x04`) y forzar `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` al servir documentos.

11. **`AUTH-003` & `AUTH-004` (HIGH) — Rate limiting y control de cuotas de invitado:**
    - Incorporar rate limiting por IP/usuario (ej. `slowapi`) en `/api/auth/*`, `/api/mobile/login`, `/api/mobile/register` y `/api/guest/*` (incluyendo `/api/guest/preview`).

12. **`AI-001` (HIGH) — Mitigación de Prompt Injection en IA:**
    - Encapsular datos no confiables (`question`, `original_filename`, `web_sources`, texto OCR/Visión) en delimitadores XML explícitos dentro del prompt y reforzar instrucciones de sistema para ignorar directivas embebidas en datos.

13. **`API-006` (HIGH) — Corregir BFLA de `viewer` en renombrado de proyectos:**
    - Exigir `min_role="editor"` (o `"owner"`) en `update_home_project` para renombrar (`home_project_service.py:663-675`).

---

## Fase 2 — Prioridad Media (Endurecimiento, concurrencia y privacidad)

14. **`API-005` & `AUTH-008` (MEDIUM) — Corregir condiciones de carrera TOCTOU:** Usar `SELECT ... FOR UPDATE` o `UPDATE` atómico condicional en `subscription_service.py`, `guest_trial_service.py`, `refund_service.py`, `billing_receipt_service.py` y `billing_checkout_service.py`.
15. **`FILE-003` & `FILE-004` (MEDIUM) — Allowlist de `weights` y cierre de IDOR en `dossier.pdf`/`export.dxf`:** Reemplazar ruta libre `weights` por enum; denegar `analysis.user_id is None` salvo `admin`; quitar `?token=` de URL; corregir `$analysisId` en `mobile_api_service.dart:211, 224`.
16. **`AUTH-006` & `AUTH-007` (MEDIUM) — Revocación de sesiones y tokens de un solo uso:** Almacenar `jti` usado en `password_reset`, agregar `token_version` en `User` y crear endpoint `POST /api/auth/logout`.
17. **`AUTH-009` & `AUTH-010` (MEDIUM) — Reducir enumeración de cuentas y fuga de JWT en OAuth redirect:** Unificar respuestas en auth/verificación y usar código efímero `POST` en OAuth callback en lugar de `?access_token=`.
18. **`CFG-004` & `CFG-005` (MEDIUM) — Headers de seguridad, CORS y limpieza FCM en `401`:** Restringir `allow_origins` en `server.py`, añadir `X-Content-Type-Options`, `X-Frame-Options`, `HSTS`, y limpiar token FCM en `handleUnauthorized()`.
19. **`AI-002` & `AI-003` (MEDIUM) — Seguridad de llamadas LLM:** Pasar `GEMINI_API_KEY` en header `x-goog-api-key`, acotar `max_length` en `message` y `maxOutputTokens`, y usar `asyncio.to_thread` para llamadas síncronas.
20. **`API-008` & `API-009` (MEDIUM) — Gobernanza en Soporte/Admin:** Restringir `GET /api/admin/users` a `require_admin` y auditar eventos de impersonación.
21. **`CFG-006` (MEDIUM) — Asegurar `docker-compose.yml`:** Vincular MySQL a `127.0.0.1:3307:3306` y eliminar contraseñas débiles por defecto.

---

## Fase 3 — Prioridad Baja (Higiene y defensa en profundidad)
- Validar esquema `http`/`https` en `openExternalUrl` (`mobile/lib/core/utils/external_url.dart`).
- Validar formato de `projectId` desde payload FCM (`push_notification_service.dart`).
- Limpiar exposición de `db_err` y rutas internas en `/api/health` y `/api/config`.
- Validar `is_active` y `email_verified` en `get_optional_user` (`backend/api/deps.py`).
- Validar `email_verified is not True` y claims `aud`/`iss` en `google_oauth_service.py`.
- Verificar propiedad de `related_chat_id` / `related_analysis_id` en `support_service.py`.
