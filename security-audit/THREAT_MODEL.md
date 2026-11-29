# Modelo de Amenazas — ARCHITECT-AI

**Alcance:** Cliente móvil Flutter (`mobile/`, paquete `movil_architect`) y Backend REST FastAPI (`backend/`).  
**Commit revisado:** `9019833`  
**Metodología:** Skill `security-audit`, OWASP Mobile Top 10, OWASP MASVS/MASTG, OWASP API Security Top 10, OWASP Top 10 for LLM Applications y STRIDE.

---

## 1. Activos Críticos (Protected Resources)
1. **Credenciales y Tokens de Sesión:** Contraseñas (`bcrypt`), JWT Bearer (`HS256`, TTL 168 h), tokens de recuperación de contraseña, códigos HMAC de verificación de correo, cookies `plano_guest_id`, tokens FCM.
2. **Propiedad Intelectual y Documentación Privada:** Planos arquitectónicos originales y anotados (`backend/data/uploads/`, caché local `ChatAttachmentCache`), dictámenes PDF, exportaciones DXF y documentos de proyectos de construcción (`HomeProjectDocument`).
3. **Integridad de Proyectos de Obra (`HomeProject`):** Etapas, apartados, *slots* documentales, presupuestos, hallazgos de IA y membresías/roles de equipo.
4. **Recursos Financieros y Cuotas de IA:** Suscripciones (`free`, planes de pago), comprobantes (`BillingReceipt`), reembolsos, y consumo de APIs de pago/cómputo (Gemini Vision/LLM, YOLO, OCR).
5. **Secretos e Infraestructura:** `JWT_SECRET_KEY`, `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, credenciales de BD MySQL y credenciales de Firebase Admin SDK.

---

## 2. Actores y Niveles de Confianza (Principals)

| Actor | Nivel de confianza | Capacidades esperadas por diseño |
| :--- | :--- | :--- |
| **Usuario no autenticado** | Muy bajo | Consultar `/api/health`, `/api/config`, registrarse, iniciar sesión, solicitar verificación/reset, usar rutas `/api/guest/*`. |
| **Usuario invitado (`guest`)** | Bajo | Subir planos y realizar consultas dentro de cuotas limitadas mediante cookie `plano_guest_id`. |
| **Usuario autenticado (`free`)** | Medio-Bajo | Chats, análisis limitados por plan, proyectos limitados, soporte técnico. |
| **Usuario de pago (`paid`)** | Medio | Análisis con modelo real, exportación PDF/DXF, mayor almacenamiento y límites ampliados. |
| **Miembro `viewer` de proyecto** | Medio (en proyecto) | Lectura de proyecto, etapas, apartados y descarga de documentos del proyecto asignado. |
| **Miembro `editor` de proyecto** | Medio-Alto (en proyecto) | Subir documentos y editar apartados asignados al usuario o flujo permitido. |
| **Propietario (`owner`) de proyecto** | Alto (en proyecto) | Control total del proyecto, equipo, roles, cierre de etapas/apartados y eliminación. |
| **Soporte (`support`) / Admin (`admin`)** | Muy alto | Gestión de tickets, impersonación de usuarios finales, administración global y métricas. |
| **Atacante con APK / MitM** | Hostil | Ingeniería inversa del APK (`movil_architect`), manipulación de peticiones HTTP, intercepción en redes no confiables. |

---

## 3. Superficie de Ataque y Fronteras de Confianza (Trust Boundaries)

```mermaid
flowchart LR
    U["Cliente Móvil Flutter / Atacante HTTP"] -->|"TB1: Red (HTTP/HTTPS, Settings URL)"| API["Backend FastAPI (backend/api/)"]
    U -->|"TB2: Almacenamiento Local / APK"| DEV["Dispositivo Android (SecureStorage, Caché, Manifest)"]
    API -->|"TB3: Auth & AuthZ (JWT, Deps, Roles)"| DB["MySQL / SQLAlchemy"]
    API -->|"TB4: Archivos & Parsers"| FS["Sistema de Archivos (data/uploads/, YOLO, PyMuPDF, ezdxf)"]
    API -->|"TB5: Prompts & Contexto"| LLM["Gemini / Ollama / DuckDuckGo"]
    API -->|"TB6: Pagos & Push"| EXT["Stripe Webhooks / Firebase FCM"]
```

### Fronteras clave
- **TB1 (Red Cliente-Servidor):** Comprometida por `android:usesCleartextTraffic="true"` (`AndroidManifest.xml:11`) y edición libre de URL del servidor con envío automático de JWT en `ApiClient` (`settings_view.dart`, `api_client.dart:26-30`).
- **TB2 (Dispositivo Android y APK):** Comprometida por credenciales admin prellenadas en `LoginController` (`login_controller.dart:13-18`), firma `debug` en `release` (`build.gradle.kts:38`), `allowBackup` habilitado por defecto y planos en claro persistentes tras logout en `ChatAttachmentCache`.
- **TB3 (Autenticación y Autorización Backend):** Comprometida por `update-unverified-email` sin contraseña obligatoria (`email_verification_service.py:210`), fallback de `JWT_SECRET_KEY` (`auth_service.py:11`), ausencia de rate limiting, condiciones de carrera TOCTOU en cuotas/reembolsos, `delete_stage_document` borrando archivo antes de validar permisos (`home_project_service.py:2539-2554`), `viewer` pudiendo renombrar proyectos y `complete_demo_checkout` sin validar modo ni `jti`.
- **TB4 (Archivos y Parsers):** Comprometida por lectura completa en RAM (`await file.read()`) antes de validar tamaño, validación basada solo en extensión/MIME declarado, parámetro `weights` sin allowlist e IDOR en `dossier.pdf`/`export.dxf` cuando `analysis.user_id is None`.
- **TB5 (IA / LLM):** Comprometida por concatenación directa de prompts de usuario, nombres de archivo, resultados de búsqueda web y texto OCR/Visión en los prompts de sistema sin delimitadores ni `maxOutputTokens`.
- **TB6 (Pagos y Push):** Stripe webhooks validan firma correctamente (`billing_checkout_service.py:612-621`), pero falta idempotencia ante concurrencia cliente/webhook y falta desvincular FCM en expiración `401`.

---

## 4. Análisis STRIDE Resumido

| Amenaza | Vector principal confirmado | Impacto |
| :--- | :--- | :--- |
| **Spoofing (Suplantación)** | `update-unverified-email` sin contraseña; fallback de `JWT_SECRET_KEY`; fuga de JWT al probar servidor en `SettingsView`; firma `debug` en APK release. | Account Takeover de cuentas no verificadas o suplantación global si falta `JWT_SECRET_KEY`. |
| **Tampering (Manipulación)** | `viewer` renombrando proyectos; `editor` borrando archivos en disco antes del `403` o editando apartados/etapas cerradas; `complete_demo_checkout` reutilizable (replay). | Pérdida de integridad de documentos, estados de obra y suscripciones. |
| **Repudiation (Repudio)** | Impersonación de usuarios en `POST /api/support/impersonate/{user_id}` sin tabla de auditoría ni notificación. | Imposibilidad de auditar accesos administrativos a datos de clientes. |
| **Information Disclosure (Divulgación)** | Planos en `ChatAttachmentCache` sin limpiar en logout; IDOR en `dossier.pdf`/`export.dxf` (`user_id is None`); errores de BD/rutas en `/api/health`, `/api/config`, `/api/ask/status`; JWT en query string. | Exposición de planos privados, credenciales y detalles internos del servidor. |
| **Denial of Service (DoS)** | `await file.read()` sin límite en `/api/plano/preview` y uploads; PDFs/imágenes sin límite de páginas/píxeles; cascada síncrona de 7 modelos LLM en rutas `async`; falta de rate limiting. | Agotamiento de RAM, bloqueo de workers y consumo abusivo de cuota de IA/correo. |
| **Elevation of Privilege (Escalada)** | Bypass de `allow_real_model` vía parámetro `weights`; fallback `JWT_SECRET_KEY`; ausencia de `assert_can_use_mobile_app` en rutas móviles (por verificar). | Acceso no autorizado a funciones de pago o privilegios administrativos. |
