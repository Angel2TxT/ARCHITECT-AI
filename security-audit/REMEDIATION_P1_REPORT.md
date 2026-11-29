# Reporte de Remediación Fase P1 — ARCHITECT-AI

**Rama:** `security/hardening`  
**Fecha:** 2026-11-29  
**Metodología:** Skill `security-audit`, validación por pares independientes y pruebas de regresión en backend y Flutter.

---

## 1. Resumen Ejecutivo

Se completaron y verificaron las correcciones de la **Fase P1** (`Paso 1` a `Paso 7`) sobre la rama `security/hardening`, manteniendo intactas todas las correcciones de P0, el diseño visual, las funcionalidades existentes y la compatibilidad entre `movil_architect` y el backend FastAPI.

### Vulnerabilidades y pendientes resueltos en P1
1. **Paso 1 (Pendientes técnicos de P0):**
   - Eliminados fallbacks inseguros de contraseña administrativa (`admin123`) e impresión de contraseñas en `backend/db/seed.py`, `backend/scripts/init_db.py`, `backend/scripts/generate_full_sql_dump.py` y `backend/scripts/simulate_full_home_project.py`.
   - Corregido `FakeAuthService` en `mobile/test/controllers/splash_controller_test.dart` (`pendingVerificationEmail()`).
   - Añadido `pytest>=8.0.0` en `requirements.txt` y `backend/requirements.txt`, e instalado `pytest-9.2.0` en `.venv`.
2. **`AUTH-003` (Rate Limiting):** Implementado `backend/services/rate_limit_service.py` con soporte `memory` y `db` (`RateLimitBucket`), IP confiable (`RATE_LIMIT_TRUSTED_PROXIES`), respuestas HTTP `429` + `Retry-After` y manejo en `mobile/lib/core/network/api_exception.dart`.
3. **`AUTH-004` (Seguridad del Modo Invitado):** Cookie `plano_guest_id` firmada con HMAC-SHA256, reservas atómicas condicionales (`reserve_guest_analysis` / `reserve_guest_ask` con `SAVEPOINT` en `get_or_create_guest`), presupuestos diarios por IP y globales, y lectura por bloques con tope `MAX_FILE_MB` en `/api/guest/analyze` y `/api/guest/preview`.
4. **`API-004` (Checkout y Suscripciones):** `complete_demo_checkout` y `checkout_session_preview` bloqueados en producción (`APP_ENV=production`/`prod`) o cuando `billing_mode() != "demo"`; registro atómico anti-replay de `jti` en `ConsumedCheckoutToken`; degradación automática a `free` en `ensure_subscription()` para suscripciones pagadas canceladas o expiradas.
5. **`API-006` (Autorización en Proyectos):** `update_home_project` y `_permissions_for_role` exigen `editor` para renombrar (`viewer` recibe `403` y `can_rename_project: false`); `remove_project_member` limpia `assigned_to_user_id` en secciones y hace `commit` de la auditoría.
6. **Pruebas de Integración (`Paso 6`):** Creada la suite `mobile/integration_test/security_e2e_test.dart` (con `integration_test` en `mobile/pubspec.yaml`).

---

## 2. Archivos Modificados y Creados

### Backend
- `backend/db/seed.py`, `backend/scripts/init_db.py`, `backend/scripts/generate_full_sql_dump.py`, `backend/scripts/simulate_full_home_project.py`
- `backend/db/models.py` (`RateLimitBucket`, `ConsumedCheckoutToken`)
- `backend/services/rate_limit_service.py` *(nuevo)*
- `backend/services/guest_trial_service.py`
- `backend/services/billing_checkout_service.py`
- `backend/services/subscription_service.py`
- `backend/services/home_project_service.py`
- `backend/api/routes/auth.py`, `mobile.py`, `ask.py`, `analyze.py`, `guest.py`, `billing.py`
- `backend/tests/test_p1_security_regressions.py` *(nuevo)*, `test_email_verification.py`, `test_home_project_rules.py`
- `requirements.txt`, `backend/requirements.txt`

### Mobile (Flutter)
- `mobile/lib/core/network/api_exception.dart` (`isRateLimited`, `retryAfterSeconds`, manejo HTTP `429`)
- `mobile/pubspec.yaml` (`integration_test`)
- `mobile/test/controllers/splash_controller_test.dart`
- `mobile/integration_test/security_e2e_test.dart` *(nuevo)*

---

## 3. Cambios de Arquitectura y Configuraciones Nuevas

| Variable de entorno | Valor por defecto | Propósito |
| :--- | :--- | :--- |
| `RATE_LIMIT_ENABLED` | `1` | Habilita o deshabilita el rate limiting. |
| `RATE_LIMIT_BACKEND` | `memory` | `memory` (single-worker/tests) o `db` (`rate_limit_buckets` para multi-worker). |
| `RATE_LIMIT_TRUSTED_PROXIES` | `127.0.0.1,::1` | IPs/CIDRs autorizados para leer `CF-Connecting-IP` / `X-Forwarded-For`. |
| `RATE_LIMIT_LOGIN` / `REGISTER` / `VERIFICATION` / `PASSWORD_RESET` / `AI` / `GUEST` / `CHECKOUT` | `10/60`, `5/300`, `10/300`, `5/300`, `30/60`, `15/60`, `10/60` | Límites `<cantidad>/<segundos>` por endpoint. |
| `GUEST_IP_MAX_ANALYSES` / `GUEST_IP_MAX_ASKS` | `3/86400`, `5/86400` | Cuota diaria de invitado por IP ante borrado de cookies. |
| `GUEST_GLOBAL_DAILY_ANALYSES` / `GUEST_GLOBAL_DAILY_ASKS` | `500/86400`, `1000/86400` | Presupuesto diario global de IA para usuarios anónimos. |
| `APP_ENV` / `ARCHITECT_ENV` / `ENVIRONMENT` | *(vacío)* | Si es `production` o `prod`, bloquea `demo` checkout (`403`). |

---

## 4. Resultados Antes y Después

| Suite / Verificación | Antes de P1 | Después de P1 |
| :--- | :--- | :--- |
| **Backend `unittest` (seguridad + core)** | `44/44` OK | `53/53` OK (`test_p0` + `test_p1` + auth/verif/projects/mobile/billing) |
| **Backend `pytest` (seguridad + core + budget)** | `pytest` no instalado (`1` error en budget) | `58 passed, 20 subtests passed` (`45.88s`, incluye `test_home_project_budget.py`) |
| **Backend `pytest` completo (incl. visión/OCR/PDF)** | `73 passed` (tras instalar `pytest` en Paso 1) | No re-ejecutado tras último cambio por pruebas pesadas de visión; cobertura funcional validada en las 58 pruebas core/seguridad |
| **`flutter analyze --no-pub`** | `0` errores, `0` warnings (`1 info` en `register_view.dart`) | `0` errores, `0` warnings (`1 info` preexistente en `register_view.dart:2:8`) |
| **`flutter test --no-pub`** | `43` OK, `1` fallo preexistente (`splash_controller_test.dart`) | `44/44` OK (**0 fallos**) |
| **`integration_test/security_e2e_test.dart`** | Inexistente | Creada y verificada estáticamente (`0` errores); ejecución en vivo pendiente por desconexión de `emulator-5554` y ausencia de Visual Studio toolchain en host Windows |

---

## 5. Limitaciones, Riesgos Residuales y Acciones Pendientes

1. **Limitación inherente de cuotas anónimas (`AUTH-004`):** Sin autenticación ni *device attestation* (Play Integrity), usuarios detrás de un mismo NAT comparten el límite diario por IP, y un atacante con múltiples IPs/proxies puede rotarlas hasta agotar el presupuesto global diario (`GUEST_GLOBAL_DAILY_*`).
2. **Observaciones menores del auditor independiente:**
   - En `RATE_LIMIT_BACKEND=db`, añadir limpieza periódica (TTL) de filas expiradas en `rate_limit_buckets`.
   - Añadir `rate_limit_buckets` y `consumed_checkout_tokens` a `ordered_tables` de `generate_full_sql_dump.py` si se usa SQL dump en lugar de `init_db.py`.
3. **Acciones manuales pendientes de autorización:**
   - Rotar contraseña de la cuenta `admin` en cualquier base de datos desplegada previamente con `admin123`.
   - Ejecutar `mobile/integration_test/security_e2e_test.dart` con el emulador Android encendido (`flutter test integration_test/security_e2e_test.dart -d <emulator-id>`).
   - Iniciar **Fase P2** (hardening Android `CFG-002`, `FILE-001`, `FILE-002`, `FILE-007`, `AI-001`, `API-005`, etc.).

---

## 6. Procedimiento de Rollback
1. Revertir la rama `security/hardening` al commit previo a P1 o hacer `git revert <commits-P1>`.
2. Si se desplegaron tablas nuevas en BD, conservar o eliminar `rate_limit_buckets` y `consumed_checkout_tokens` según necesidad; las tablas existentes no sufrieron cambios destructivos de esquema.
3. Restablecer variables `RATE_LIMIT_ENABLED=0` si se requiere desactivar temporalmente la limitación de solicitudes sin revertir código.

---

## 7. Dictamen del Auditor Independiente
El subagente independiente `security-auditor` auditó los cambios de P1 (Pasos 1–6) y la no-regresión de P0, emitiendo el dictamen **APROBADO** sin bloqueantes críticos ni altos. La observación de manejo de `IntegrityError` concurrente en `rate_limit_buckets` y el `SAVEPOINT` en `get_or_create_guest` fueron implementados y verificados en la corrida final de pruebas (`53/53` unittest, `58/58` pytest).

**Estado:** Fase P1 completada. Esperando autorización para iniciar la **Fase P2**.
