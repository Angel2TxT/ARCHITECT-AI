# Aviso de Privacidad, Términos y Condiciones de Uso y Permisos del Software — ARCHITECT

**Última actualización:** 29 de noviembre de 2026  
**Titular / Responsable de la plataforma:** ARCHITECT (`architectempre@gmail.com`)  
**Alcance:** Plataforma web, API Backend (FastAPI), Frontend SPA/PWA y aplicación móvil **ARCHITECT** (Android / iOS).

---

## 1. Aviso de Privacidad y Confidencialidad de la Información

### 1.1. Identidad y contacto del responsable
**ARCHITECT** es responsable del tratamiento, resguardo y confidencialidad de los datos personales, archivos técnicos y registros operativos recabados a través de su sitio web, aplicación móvil y servicios en la nube. Para cualquier consulta, aclaración o ejercicio de derechos sobre sus datos, puede escribir a: **`architectempre@gmail.com`**.

### 1.2. Datos personales y técnicos que se recaban
Dependiendo de los módulos utilizados dentro de la plataforma, **ARCHITECT** puede recabar las siguientes categorías de información:
1. **Datos de identificación y cuenta:** Nombre, correo electrónico, contraseña cifrada (hash), fotografía o avatar de perfil y datos de autenticación federada (cuando el usuario inicia sesión mediante Google OAuth).
2. **Datos de suscripción y facturación:** Plan contratado (Gratis, Starter, Pro o Enterprise), historial de estado de suscripción y referencias de pago procesadas a través de **Stripe** (ARCHITECT no almacena directamente números completos de tarjetas bancarias ni códigos CVV).
3. **Información técnica y de proyectos:** Planos arquitectónicos en formato imagen, PDF o CAD/DWG, fotografías de obra, presupuestos, bitácoras, etapas de **Casa Hogar**, comentarios de colaboradores e historial de consultas normativas.
4. **Datos de dispositivo y mensajería:** Token de dispositivo para notificaciones push (Firebase Cloud Messaging — FCM), plataforma del dispositivo (`android`, `ios` o `web`) y registros técnicos mínimos de acceso y diagnóstico.
5. **Audio y voz (bajo acción explícita del usuario):** Transcripciones generadas mediante reconocimiento de voz en el dispositivo para el dictado en el chat normativo.

### 1.3. Finalidades del tratamiento
Los datos recabados se utilizan exclusivamente para:
* Crear, autenticar y administrar la cuenta del usuario y sus colaboradores.
* Ejecutar análisis automatizados de planos mediante visión computacional (YOLO) y modelos de inteligencia artificial (Gemini / Ollama), así como generar dictámenes, peritajes en PDF y respuestas sobre normativas de construcción.
* Gestionar proyectos colaborativos en **Casa Hogar**, invitar participantes y notificar avances o eventos relevantes mediante notificaciones push o correo electrónico transaccional.
* Procesar suscripciones, validar límites del plan contratado (incluyendo el acceso a la aplicación móvil en planes habilitados) y brindar soporte técnico.
* Mantener la seguridad, integridad y disponibilidad del servicio.

### 1.4. Confidencialidad y resguardo de la información
* **Confidencialidad técnica:** Los planos, documentos de obra, presupuestos y peritajes cargados por el usuario son tratados como información confidencial. Solo son accesibles para el titular de la cuenta y los colaboradores explícitamente invitados al proyecto correspondiente.
* **Almacenamiento seguro:** Las credenciales locales se almacenan cifradas en el backend y, en dispositivos móviles, los tokens de sesión se resguardan mediante almacenamiento seguro del sistema operativo (`flutter_secure_storage`).
* **Transferencias a terceros proveedores:** Para operar el servicio, ciertos datos estrictamente necesarios se procesan mediante proveedores de infraestructura y APIs especializadas (por ejemplo, **Google / Gemini** para inferencia de IA y OAuth, **Firebase Cloud Messaging** para notificaciones push, **Stripe** para pagos y **Brevo / SMTP** para correos de verificación y soporte), bajo sus respectivos estándares de seguridad y confidencialidad. **ARCHITECT no vende, alquila ni comercializa datos personales o planos de sus clientes.**

### 1.5. Derechos ARCO y eliminación de datos
El usuario puede solicitar en cualquier momento el **Acceso, Rectificación, Cancelación u Oposición (ARCO)** respecto a sus datos personales, así como la revocación de su consentimiento o eliminación de su cuenta y proyectos, enviando una solicitud a **`architectempre@gmail.com`**.

---

## 2. Contrato de Términos y Condiciones de Uso del Software

El acceso, registro o uso de la plataforma **ARCHITECT** (web, API y aplicación móvil) implica la aceptación plena y sin reservas de los presentes Términos y Condiciones.

### 2.1. Tipo de Licencia de Uso
**ARCHITECT** se distribuye bajo una **Licencia de Software Propietario (Comercial), No Exclusiva, Intransferible, Revocable y Limitada al Territorio y Vigencia de la Suscripción (modelo SaaS — Software as a Service)**.

Bajo esta licencia:
* **Permitido:** Instalar la aplicación móvil en dispositivos propios y acceder a la plataforma web conforme a las funcionalidades y cuotas del plan contratado (Gratis, Starter, Pro o Enterprise).
* **Prohibido:** Copiar, modificar, descompilar, realizar ingeniería inversa, desensamblar, redistribuir, sublicenciar, revender o explotar comercialmente el código fuente, modelos entrenados, pesos de red neuronal, interfaces o marcas de **ARCHITECT** sin autorización previa y por escrito del titular.

### 2.2. Cuentas, Planes y Acceso Móvil
* El usuario es responsable de mantener la confidencialidad de sus credenciales de acceso y de verificar su correo electrónico para activar la cuenta.
* Algunas funcionalidades —como el acceso a la aplicación móvil nativa y el uso de modelos avanzados— están sujetas al nivel de suscripción vigente (por ejemplo, habilitadas para planes **Pro**, **Enterprise** y administradores autorizados).
* **ARCHITECT** se reserva el derecho de suspender o cancelar cuentas que realicen uso abusivo de la API, intentos de eludir controles de suscripción o carga de contenido ilícito.

### 2.3. Alcance y Limitación de Responsabilidad Técnica
* **Herramienta de apoyo profesional:** Los resultados generados por **ARCHITECT** (detecciones YOLO, análisis con IA, cálculos preliminares, presupuestos estimados, peritajes y referencias a normativas de construcción) tienen carácter **informativo y de asistencia técnica**.
* **No sustituye al Perito o Director Responsable de Obra (DRO):** La validación definitiva, firma de planos, cálculo estructural, cumplimiento legal municipal/estatal y supervisión física de obra corresponden exclusivamente a profesionales habilitados (arquitectos, ingenieros civiles o peritos certificados). **ARCHITECT** no asume responsabilidad por decisiones constructivas, daños materiales o sanciones administrativas derivadas del uso sin validación profesional de sus resultados.

### 2.4. Propiedad Intelectual
* **Del software:** Todo el código fuente, diseño de interfaz, logotipos, base de conocimiento estructurada y flujos de trabajo son propiedad exclusiva de **ARCHITECT**.
* **Del usuario:** El usuario conserva el **100 % de la titularidad y derechos de autor** sobre los planos, fotografías, documentos y datos de obra que cargue en la plataforma.

### 2.5. Modificaciones y Jurisdicción
**ARCHITECT** podrá actualizar estos términos cuando sea necesario por cambios legales, técnicos o comerciales, notificándolo dentro de la plataforma o por correo electrónico. Para cualquier controversia se aplicarán las leyes vigentes aplicables y la jurisdicción competente que corresponda al domicilio del titular.

---

## 3. Lista de Permisos Especiales en Dispositivos de los Clientes

A continuación se detallan los permisos del sistema operativo que **sí utiliza** la aplicación **ARCHITECT** (verificados en `AndroidManifest.xml` e `Info.plist`) y se aclaran explícitamente aquellos permisos sensibles que **no solicita ni utiliza**.

### 3.1. Permisos que SÍ aplican al funcionamiento de ARCHITECT

| Permiso | Identificador Técnico (Android / iOS) | Estado | Finalidad y Justificación en el Software |
| :--- | :--- | :--- | :--- |
| **Internet / Red** | Android: `INTERNET`<br>iOS: Acceso de red (`NSAppTransportSecurity`) | **Obligatorio** | Comunicación con la API REST de ARCHITECT, autenticación, sincronización de proyectos Casa Hogar, descarga de reportes PDF y consultas al asistente de IA. |
| **Notificaciones Push** | Android: `POST_NOTIFICATIONS`<br>iOS: Registro APNs vía Firebase Messaging | **Opcional** | Envío de alertas en tiempo real sobre avances de análisis de planos, invitaciones a proyectos, comentarios de colaboradores y avisos del sistema mediante FCM (`canal: architect_default`). |
| **Cámara** | Android: `CAMERA`<br>iOS: `NSCameraUsageDescription` | **Opcional (bajo demanda)** | Captura directa de fotografías de planos físicos, croquis o avances de obra para enviarlos al motor de análisis o adjuntarlos en etapas de Casa Hogar. |
| **Micrófono y Reconocimiento de Voz** | Android: `RECORD_AUDIO`<br>iOS: `NSMicrophoneUsageDescription` y `NSSpeechRecognitionUsageDescription` | **Opcional (bajo demanda)** | Dictado por voz y transcripción en el chat del asistente normativo (`speech_to_text`). Solo se activa cuando el usuario presiona el botón de micrófono. |
| **Almacenamiento / Fotos y Archivos** | Android: Selector del sistema (`file_picker` / `image_picker` vía Scoped Storage)<br>iOS: `NSPhotoLibraryUsageDescription` | **Opcional (bajo demanda)** | Selección de planos (imágenes, PDF, DWG/DXF) desde la galería o explorador de archivos para su análisis, y apertura/descarga de reportes PDF generados (`open_filex` / `path_provider`). |

> [!NOTE]
> Los permisos opcionales (Cámara, Micrófono, Galería/Archivos y Notificaciones) se solicitan **en tiempo de ejecución** únicamente cuando el usuario interactúa con la función correspondiente. El rechazo de un permiso opcional solo deshabilita esa función específica sin impedir el resto de la aplicación.

---

### 3.2. Permisos que NO aplican ni son solicitados por ARCHITECT

Con el fin de garantizar la transparencia ante los usuarios y procesos de revisión en tiendas de aplicaciones (Google Play Store / Apple App Store), se hace constar que **ARCHITECT NO solicita, NO accede y NO requiere** los siguientes permisos:

| Permiso | Estado | Declaración |
| :--- | :--- | :--- |
| **GPS / Ubicación** (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `NSLocationWhenInUseUsageDescription`) | **No aplica** | No se rastrea la ubicación GPS en tiempo real del dispositivo. La ubicación de una obra (ej. municipio o estado) se captura únicamente como campo de texto manual dentro del proyecto. |
| **Contactos** (`READ_CONTACTS`, `WRITE_CONTACTS`) | **No aplica** | La app no lee ni exporta la agenda de contactos del usuario; las invitaciones a colaboradores en proyectos se realizan ingresando el correo electrónico manualmente. |
| **SMS / Mensajes** (`READ_SMS`, `RECEIVE_SMS`, `SEND_SMS`) | **No aplica** | No se envían ni leen mensajes SMS. La verificación de cuenta se realiza exclusivamente por correo electrónico. |
| **Llamadas / Estado del Teléfono** (`CALL_PHONE`, `READ_PHONE_STATE`, `READ_CALL_LOG`) | **No aplica** | No se realizan llamadas telefónicas ni se accede al historial de llamadas o identificadores IMEI del dispositivo. |
| **Sensores biométricos, Salud, Bluetooth o NFC** | **No aplica** | No utilizados en la versión actual del software. |
