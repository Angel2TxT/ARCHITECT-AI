# Matriz de Seguridad de APIs — ARCHITECT-AI

Inventario de los endpoints REST consumidos por `movil_architect` y expuestos por `backend/api/routes/`, con su nivel de autenticación, autorización y estado de controles verificados.

---

## 1. Autenticación, Sesión y Perfil

| Endpoint | Método | Auth | Control de Autorización / Validación | Estado / Hallazgos |
| :--- | :--- | :--- | :--- | :--- |
| `/api/auth/register`, `/api/mobile/register` | `POST` | Pública | Validación Pydantic; email único | ⚠️ Sin rate limiting; enumeración de cuentas (`AUTH-003`, `AUTH-009`) |
| `/api/auth/login`, `/api/mobile/login` | `POST` | Pública | `bcrypt` hash; verifica `is_active` y `email_verified` | ⚠️ Sin rate limiting; enumeración de proveedor Google (`AUTH-003`, `AUTH-009`) |
| `/api/auth/verify-email` | `POST` | Pública | Código HMAC-SHA256, TTL 5 min, máx. 5 intentos | ⚠️ Sin rate limiting por IP (`AUTH-003`) |
| `/api/auth/update-unverified-email` | `POST` | Pública | `password` opcional en esquema y servicio | 🔴 **CRITICAL** Account Takeover si se omite `password` (`AUTH-001`) |
| `/api/auth/verification-status` | `GET` | Pública | Consulta por `?email=` | 🟡 Enumeración de cuentas no verificadas (`AUTH-009`) |
| `/api/auth/forgot-password` | `POST` | Pública | Emite JWT reset (60 min) | ⚠️ Sin rate limiting; enumeración vía error 503 (`AUTH-003`, `AUTH-009`) |
| `/api/auth/reset-password` | `POST` | Pública | Valida JWT reset | 🟡 Token reutilizable hasta expirar; no invalida JWTs activos (`AUTH-006`) |
| `/api/auth/reset-password/validate` | `GET` | Pública | Valida token en query string `?token=` | 🔵 Token expuesto en URL/logs (`AUTH-013`) |
| `/api/auth/google`, `/api/auth/google/callback` | `GET` | Pública | OAuth2 Google + `state` HMAC | 🟡 JWT en `?access_token=` en redirect 302; `email_verified is False` (`AUTH-010`, `AUTH-011`) |
| `/api/auth/me`, `/api/mobile/me` | `GET` / `PATCH` | JWT Bearer | `get_current_user` (`is_active`, `email_verified`) | ⚠️ JWT TTL 168 h sin revocación servidor (`AUTH-007`) |
| `/api/auth/me` | `DELETE` | JWT Bearer | Verifica contraseña/email; protege último admin | ⚠️ Posible fallo de cascada/huérfanos en BD (`CFG-008`) |
| `/api/mobile/device-token` | `POST` / `DELETE` | JWT Bearer | Reasigna/elimina token FCM por `user.id` | 🟡 No se invoca al expirar sesión por `401` (`CFG-005`) |

---

## 2. Modo Invitado (`guest`)

| Endpoint | Método | Auth | Control de Autorización / Validación | Estado / Hallazgos |
| :--- | :--- | :--- | :--- | :--- |
| `/api/guest/status` | `GET` | Cookie `plano_guest_id` | Crea UUID si falta cookie | 🟡 Cookie sin `secure=True` (`AUTH-010`) |
| `/api/guest/analyze` | `POST` | Cookie `plano_guest_id` | Cuota `analyses_remaining` en BD | 🔴 **HIGH** Evasión trivial omitiendo/cambiando cookie; TOCTOU (`AUTH-004`, `AUTH-008`) |
| `/api/guest/ask` | `POST` | Cookie `plano_guest_id` | Cuota `asks_remaining` en BD | 🔴 **HIGH** Evasión trivial omitiendo/cambiando cookie; TOCTOU (`AUTH-004`, `AUTH-008`) |
| `/api/guest/preview` | `POST` | Pública | Sin cuota ni límite de tamaño | 🔴 **HIGH** Sin cuota ni límite de tamaño (`AUTH-004`, `FILE-001`) |

---

## 3. Análisis de Planos, Chats e IA

| Endpoint | Método | Auth | Control de Autorización / Validación | Estado / Hallazgos |
| :--- | :--- | :--- | :--- | :--- |
| `/api/analyze`, `/api/mobile/analyze` | `POST` | JWT Bearer | `assert_can_analyze` por plan | 🔴 **HIGH** `file.read()` en RAM antes de validar tamaño; solo extensión; `weights` sin allowlist; TOCTOU (`FILE-001`, `FILE-002`, `FILE-003`, `API-005`) |
| `/api/analyze/followup` | `POST` | JWT Bearer | Filtra `Analysis.user_id == user.id` | 🟡 Prompt injection; `weights` sin allowlist; fallback chat sin `user_id` (`AI-001`, `FILE-003`, `FILE-005`) |
| `/api/plano/preview` | `POST` | JWT Bearer (o público según ruta) | `is_supported_filename` | 🔴 **HIGH** `await file.read()` sin límite de tamaño ni páginas (`FILE-001`) |
| `/api/analyses/{id}/annotated` | `GET` | JWT Bearer | Filtra por `user_id` | 🔵 Lectura `annotated_path` sin `is_relative_to` (`FILE-006`) |
| `/api/analyses/{id}/dossier.pdf`, `/export.dxf` | `GET` | JWT / `?token=` | Si `analysis.user_id is not None` valida dueño | 🟡 **MEDIUM** IDOR si `user_id is None`; JWT en `?token=`; bug móvil `/api/analyses//...` (`FILE-004`) |
| `/api/ask` | `POST` | JWT Bearer | `assert_can_ask` | 🔴 **HIGH** Prompt injection directa/indirecta; sin `max_length` ni `maxOutputTokens`; TOCTOU (`AI-001`, `AI-003`, `API-005`) |
| `/api/ask/status` | `GET` | Pública | Sin auth | 🟡 Expone `_last_error` y estado LLM (`AI-002`) |
| `/api/chats`, `/api/chats/{id}` | `GET`/`POST`/`DELETE` | JWT Bearer | Aislamiento por `Chat.user_id == user.id` | ✅ Aislamiento correcto verificado |

---

## 4. Proyectos de Construcción (`home_projects` y `mobile/home-projects`)

| Endpoint | Método | Auth | Rol mínimo requerido | Estado / Hallazgos |
| :--- | :--- | :--- | :--- | :--- |
| `/api/home-projects`, `/api/mobile/home-projects` | `GET` / `POST` | JWT Bearer | Usuario / Miembro | 🟡 TOCTOU en `assert_can_create_home_project`; falta verificar `assert_can_use_mobile_app` en rutas móviles (`API-005`) |
| `/api/home-projects/{id}/rename` | `PATCH`/`PUT` | JWT Bearer | `viewer` (en código actual) | 🔴 **HIGH** BFLA: `viewer` puede renombrar proyecto (`API-006`) |
| `/api/home-projects/{id}/budget` | `GET` / `PUT` | JWT Bearer | `viewer` / `editor` | 🔴 **CRITICAL** Firma incorrecta de `_require_project_access` causa HTTP 500 (`API-001`) |
| `/api/home-projects/{id}/stages/{n}/documents` | `POST` | JWT Bearer | `editor` | 🔴 **HIGH** `file.read()` sin límite previo; MIME/extensión no verificada (`FILE-001`, `FILE-002`) |
| `/api/home-projects/{id}/documents/{doc_id}` | `DELETE` | JWT Bearer | `editor` (si asignado) / `owner` | 🔴 **CRITICAL** `path.unlink()` se ejecuta antes de `_require_unassigned_section_owner` (`API-002`) |
| `/api/home-projects/{id}/documents/{doc_id}/file` | `GET` | JWT Bearer | `viewer` | 🟡 Sirve `media_type=doc.mime_type` controlado por cliente (`FILE-002`) |
| `/api/home-projects/invites/accept` | `POST` | JWT Bearer | Email coincidente | 🔵 Código de 6 dígitos (14 días) sin rate limit (`API-012`) |
| `/api/home-projects/{id}/stages/{n}/ai-reviews` | `POST` | JWT Bearer | `editor` | 🟡 `weights` sin allowlist (`API-011`) |

---

## 5. Facturación, Soporte, Administración y Sistema

| Endpoint | Método | Auth | Control de Autorización / Validación | Estado / Hallazgos |
| :--- | :--- | :--- | :--- | :--- |
| `/api/billing/plans`, `/config`, `/subscription` | `GET` | Pública / JWT | Solo lectura | ✅ Precios autoritativos en servidor |
| `/api/billing/checkout/complete` | `POST` | JWT Bearer | Token `billing_checkout` | 🔴 **HIGH** No verifica `billing_mode() == "demo"` ni invalida `jti` (replay) (`API-004`) |
| `/api/billing/webhook/stripe` | `POST` | Firma Stripe | `stripe.Webhook.construct_event` | 🟡 Falta idempotencia ante concurrencia con `/stripe/complete` (`API-010`) |
| `/api/support/tickets` | `GET` / `POST` | JWT Bearer | Dueño del ticket | 🔵 `related_chat_id` / `related_analysis_id` sin verificar pertenencia (`API-013`) |
| `/api/support/impersonate/{user_id}` | `POST` | JWT (`support`/`admin`) | Bloquea impersonar `admin`/`support` | 🟡 Sin registro de auditoría ni notificación (`API-009`) |
| `/api/admin/users` | `GET` | JWT (`support`/`admin`) | `require_support_staff` | 🟡 Expone directorio completo de usuarios a `support` (`API-008`) |
| `/api/health`, `/api/config` | `GET` | Pública | Sin auth | 🔵 Expone `str(exc)` de BD y rutas internas de pesos (`CFG-007`) |
