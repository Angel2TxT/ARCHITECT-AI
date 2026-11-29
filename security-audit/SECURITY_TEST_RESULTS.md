# Resultados de Pruebas de Seguridad — ARCHITECT-AI

**Commit auditado:** `9019833`  
**Entorno de ejecución:** Sandbox local Windows (sin acceso a red externa, sin servidores de producción).

---

## 1. Herramientas Disponibles y Limitaciones del Entorno

| Herramienta | Estado | Observaciones |
| :--- | :--- | :--- |
| `flutter` / `dart` | Instalado (`C:\flutter\bin\`) | Se suspendió la ejecución en sandbox porque el wrapper/analyzer quedó bloqueado sin salida en el entorno aislado (`task-50`, `task-51`, `task-76`). |
| `.venv\Scripts\python.exe` | Instalado | Ejecutó pruebas `unittest` del backend con `FastAPI TestClient` y SQLite/mocking local. |
| `pytest` | No instalado en `.venv` | Impidió ejecutar `tests/test_home_project_budget.py`. |
| `adb` | Instalado | Bloqueado en sandbox por permisos al crear `C:\Users\rolda\.android`; no hay emulador ni dispositivo conectado verificado. |
| `semgrep` | Instalado | Disponible localmente (sin descarga de reglas remotas por aislamiento de red). |
| `gitleaks`, `osv-scanner`, `jadx`, `apktool` | No instalados | No se ejecutó escaneo binario de APK compilado ni escaneo OSV automatizado. |

---

## 2. Pruebas Dinámicas y Estáticas Ejecutadas

### 2.1 Suite de Pruebas Backend (`unittest` + `FastAPI TestClient`)
Comando ejecutado:
```powershell
cd backend; ..\.venv\Scripts\python.exe -m unittest tests/test_auth_validation.py tests/test_email_verification.py tests/test_home_project_budget.py tests/test_home_project_rename.py tests/test_home_project_rules.py tests/test_mobile_api.py tests/test_billing_checkout.py
```
**Resultado:** `Ran 42 tests in 7.477s` — **41 OK, 1 Error de importación** (`test_home_project_budget.py` requiere `pytest`, no instalado en `.venv`).
- `test_auth_validation.py` + `test_mobile_api.py`: **4/4 OK** (5.822s).
- `test_email_verification.py`, `test_home_project_rename.py`, `test_home_project_rules.py`, `test_billing_checkout.py`: **37/37 OK**.
- **Nota observada en logs:** Las pruebas de registro intentaron conectar al host SMTP real y fallaron de forma segura por falta de red en el sandbox (`socket.gaierror`), demostrando aislamiento de red.

### 2.2 Verificación Estática Directa de Código Fuente (Manual + Subagentes)
Se inspeccionaron directamente las rutas críticas en `mobile/lib/`, `mobile/android/`, `backend/api/`, `backend/services/`, `backend/core/`, `backend/db/`, `docker-compose.yml`, `.env.example` y `.gitignore`.
- **Validación directa de causa raíz en fuente:**
  - `backend/api/schemas.py:164-168` y `backend/services/email_verification_service.py:194-229` -> Confirmado que `password` es opcional y se omite `verify_password` cuando `password is None`.
  - `backend/services/home_project_service.py:2536-2554` -> Confirmado que `path.unlink()` se ejecuta antes de `_require_unassigned_section_owner`.
  - `backend/services/home_project_service.py:2799-2800, 2850-2851` -> Confirmada firma incompatible al llamar a `_require_project_access`.
  - `mobile/lib/controllers/login_controller.dart:13-18` -> Confirmadas credenciales admin prellenadas.
  - `mobile/android/app/src/main/AndroidManifest.xml:11` y `mobile/android/app/build.gradle.kts:25, 38` -> Confirmados `usesCleartextTraffic="true"`, ausencia de `allowBackup="false"`, `applicationId` de ejemplo y firma `debug` en `release`.
  - `mobile/lib/core/network/api_client.dart:26-34, 89-97` y `mobile/lib/views/settings/settings_view.dart:374-400` -> Confirmado envío automático de JWT Bearer al probar/cambiar URL arbitraria de servidor.
  - `mobile/lib/services/mobile_api_service.dart:211, 224` -> Confirmado bug de ruta `/api/analyses//dossier.pdf` y `/api/analyses//export.dxf` sin `$analysisId`.

---

## 3. Pruebas No Ejecutadas (Alcance Pendiente)
1. **Pruebas dinámicas en emulador/dispositivo Android con `adb` / Burp Suite / OWASP ZAP:** Bloqueadas por ausencia de emulador activo y restricciones de `adb` en sandbox.
2. **Ingeniería inversa de APK compilado (`jadx`, `apktool`):** Herramientas no instaladas en el entorno.
3. **`flutter analyze` y `flutter test`:** Suspendidos en sandbox por bloqueo sin salida.
4. **Escaneo de CVEs en dependencias (`osv-scanner`) e historial Git (`gitleaks`):** Herramientas no instaladas.
5. **Pruebas de carga / concurrencia reales contra MySQL:** Las pruebas de backend corrieron en entorno local unitario sin instancia MySQL dedicada.
