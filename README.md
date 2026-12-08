# Eventos Ágape

Sistema de gestión de eventos del Ministerio Internacional Ágape: inscripción pública con pase QR, panel de administración, control de acceso por cámara y comprobantes de pago guardados en Google Drive.

Es una página estática (sin servidor propio): HTML + JavaScript alojado en **Cloudflare Workers** (antes GitHub Pages), base de datos en **Supabase** y subida de comprobantes mediante **Google Apps Script**.

---

## Qué hace

- **Panel de administración** (`index.html`): crear y borrar eventos, ver inscritos en tiempo real, cambiar el estado de pago, marcar asistencia, exportar a CSV, generar pases QR. Requiere iniciar sesión.
- **Inscripción pública** (`inscripcion.html?evento=ID`): cada evento tiene su propio enlace. El asistente deja nombre, celular y edad, y recibe un pase con código QR (guardar imagen, WhatsApp, imprimir). Quien inscribe a varias personas desde el mismo dispositivo ve todos sus pases y elige cuál mostrar (se guardan en ese navegador).
- **QR del evento:** el botón *QR del evento* del panel genera un código QR que lleva directo a la inscripción de ese evento. Se descarga como imagen con título (para afiche o redes) o solo el QR (para insertarlo en un diseño).
- **Eventos gratuitos o de pago:** los de pago muestran los canales (BAC, PayPal, POS, efectivo) y piden comprobante cuando corresponde. Las fotos se comprimen en el navegador antes de subirse.
- **Validación en la entrada:** escáner de QR con la cámara o código manual. Avisa si el pase ya ingresó, si es de otro evento, si el pago está pendiente o en revisión, y **niega el acceso si el pago fue rechazado**.
- **Cerrar inscripciones:** cada evento tiene un interruptor manual (abierto/cerrado) y, opcionalmente, una **fecha límite de inscripción** (las inscripciones se cierran al terminar ese día, p. ej. una semana antes) y/o cierre automático al comenzar el evento. Ambas son opcionales. El panel y la página pública muestran cuántos días faltan para el cierre. Se aplica en la base de datos, no solo en pantalla. Quien ya se inscribió sigue viendo su pase.
- **Inscribir y editar desde el panel:** el administrador puede registrar personas en la puerta (aunque el evento esté cerrado o lleno, y sin celular ni edad) y corregir nombre, celular o edad sin borrar y volver a inscribir.
- **Cupos y duplicados:** el cupo máximo y el nombre + celular repetido se controlan en la base de datos.

- **QR dinámicos:** el botón *QR dinámicos* del panel (solo administradores) crea códigos QR **permanentes** cuyo destino se puede cambiar cuando quieras. El QR impreso lleva siempre a `q.html?c=CODIGO`, y esa página decide a dónde ir: al **próximo evento con inscripciones abiertas** (automático, no hay que tocar nada entre eventos), a una **lista de eventos abiertos** para que la persona elija, a **un evento o enlace fijo**, o a un **mensaje de respaldo** si no hay evento abierto o el QR está apagado. Permite **programar cambios** de destino a una fecha y hora, guarda un **historial** de quién cambió qué, cuenta los escaneos y se descarga con título o solo el QR. Ver "QR dinámicos" más abajo.

- **Inscripción en grupo (opcional por evento):** al crear o editar un evento, la casilla *Permitir inscribir a varias personas en un mismo formulario* activa el botón de agregar acompañantes (hasta 10). Viene apagada. En eventos de pago, **cada persona elige su forma de pago y sube su propio comprobante**.
- **Anti-bots:** campo trampa invisible, tiempo mínimo para enviar y límite en la base de datos (60 inscripciones por conexión cada 10 minutos; el administrador no tiene límite).
- **Eventos de varios días:** en el formulario del evento, *Último día*. El pase sirve todos los días y la asistencia se marca **por día**; el escáner muestra "Día 2 de 3". Los QR dinámicos mantienen el evento vigente hasta su último día.
- **Escáner sin internet:** el panel se instala como app (PWA) y las llegadas escaneadas sin conexión se guardan en el dispositivo y se envían solas al volver el internet. Hay que abrir el panel con internet **una vez** (con sesión iniciada) en ese dispositivo.
- **Duplicar evento, gafetes imprimibles, visitas nuevas (seguimiento por WhatsApp), comparativo entre eventos** y **escaneos por día** de cada QR dinámico (botones del panel; solo administradores).

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `index.html` | Panel de administración |
| `inscripcion.html` + `inscripcion.js` | Página pública de inscripción |
| `q.html` + `q.js` | Redirección de los QR dinámicos (lo que abre quien escanea) |
| `panel-extras.js` | Funciones extra del panel: sin internet, varios días, duplicar, gafetes, visitas, comparativo |
| `sw.js`, `manifest.webmanifest`, `icono-192.png`, `icono-512.png` | Hacen que el panel se pueda instalar y abrir sin internet |
| `migracion_mejoras_v3.sql` | Ejecutar DESPUÉS de la de QR dinámicos: varios días, anti-bots, seguimiento de visitas y estadísticas de QR (repetible) |
| `exportar_esquema.sql` | Saca de Supabase el esquema real (tablas, funciones, políticas) para guardarlo en el repositorio |
| `migracion_qr_dinamicos.sql` | Agrega (o actualiza) las tablas y funciones de los QR dinámicos: destinos, mensaje de respaldo, cambios programados e historial (se puede repetir sin problema) |
| `config.js` | URLs y claves públicas (Supabase y Apps Script) y `QR_BASE_URL` (dominio para los QR) |
| `estilos.css` | Tailwind ya compilado (ver nota abajo) |
| `tailwind.config.js`, `entrada.css` | Archivos para volver a generar `estilos.css` |
| `supabase_schema.sql` | Esquema completo de la base de datos y sus políticas de seguridad |
| `migracion_cierre_inscripciones.sql` | Para una base ya existente: agrega el cierre de inscripciones y las altas manuales (se puede repetir sin problema) |
| `google_apps_script.js` | Código del webhook que guarda comprobantes en Drive |
| `.github/workflows/mantener-supabase-activo.yml` | Consulta Supabase lunes y jueves para que el plan gratuito no se pause |
| `Logo.png` | Logo |

## Puesta en marcha

### 1. Supabase
1. Crea un proyecto en [supabase.com](https://supabase.com/).
2. **SQL Editor:** pega todo `supabase_schema.sql` y ejecútalo.
3. **Authentication > Users:** crea el usuario administrador (correo y contraseña).
4. **Authentication > Sign In / Providers:** desactiva *Allow new users to sign up*.
5. Autoriza ese correo en el SQL Editor (una sola vez):
   ```sql
   INSERT INTO public.admin_emails (email) VALUES ('correo-del-admin@ejemplo.com');
   ```
6. **Project Settings > API:** copia *Project URL* y *anon public key*.

> La clave `anon` es pública por diseño (viaja en `config.js`). Lo que protege los datos son las políticas de seguridad (RLS) de `supabase_schema.sql`. **Nunca pongas la clave `service_role` en este proyecto.**

### 2. Google Apps Script
1. En [script.google.com](https://script.google.com) crea un proyecto y pega `google_apps_script.js`.
2. **Implementar > Nueva implementación > Aplicación web**: ejecutar como *Yo*, acceso *Cualquier persona*.
3. Copia la URL que termina en `/exec`.
4. Cada vez que cambies el código: **Implementar > Administrar implementaciones > editar > Nueva versión**. Guardar no basta.

### 3. `config.js`
```javascript
window.APP_CONFIG = {
  WEBHOOK_URL: "https://script.google.com/macros/s/.../exec",
  SUPABASE_URL: "https://tu-proyecto.supabase.co",
  SUPABASE_ANON_KEY: "eyJ..."
};
```

### 4. Publicar (Cloudflare Workers)
1. Sube **todos** los archivos de este repositorio (incluidos `inscripcion.js`, `panel-extras.js`, `sw.js`, `manifest.webmanifest`, los iconos, `estilos.css` y `Logo.png`).
2. Cloudflare publica la carpeta completa al desplegar.
3. El panel queda en tu dirección de workers.dev y los enlaces de inscripción salen del botón *Copiar Link Público* de cada evento.

### 5. Mantener Supabase activo (opcional, recomendado)
El workflow necesita dos secretos en **Settings > Secrets and variables > Actions**: `SUPABASE_URL` y `SUPABASE_ANON_KEY`. Si Supabase no responde, GitHub te avisa por correo.

### 6. QR dinámicos (opcional)
1. **Supabase > SQL Editor:** pega y ejecuta `migracion_qr_dinamicos.sql`.
2. En `config.js`, pon tu dominio definitivo en `QR_BASE_URL` (por ejemplo `"https://eventos.tuiglesia.org"`). **Es lo más importante:** el QR impreso lleva ese dominio, así que debe ser uno que controles para siempre.
3. Sube `q.html`, `q.js`, `config.js` e `index.html` al sitio (Cloudflare).
4. En el panel, botón **QR dinámicos** > crea uno (por ejemplo, código `bienvenida`) con *El próximo evento con inscripciones abiertas*, y descarga el QR para imprimirlo.
5. Listo: entre un evento y otro no hay que hacer nada. Si prefieres controlarlo a mano, en **Editar** eliges un evento en particular, la lista de eventos abiertos u otro enlace.

**Qué es un "evento abierto":** acepta inscripciones (interruptor, fecha límite y cierre automático del evento), tiene cupo y no empezó hace más de 12 horas. Si hay varios, el de fecha más próxima va primero; un evento cuya fecha no se pueda leer queda al final.

**Opciones de cada QR**
- **Mensaje de respaldo:** lo que se muestra si no hay evento abierto o si el QR está apagado (y un botón opcional). Si lo dejas vacío, dice "Por ahora no hay inscripciones abiertas" y lleva a agapehn.org.
- **Programar cambio:** "el 20 de diciembre a las 9:00, este QR pasa a llevar a ...". Se aplica solo en cuanto alguien escanee el QR (o abras el panel) después de esa hora. La hora es la de tu dispositivo.
- **Historial:** cada creación, edición, apagado, eliminación y cambio programado queda registrado con el correo de quien lo hizo. El historial de un QR eliminado se conserva.
- **Probar:** abre el QR como lo vería quien lo escanea (cuenta como un escaneo).
- **Apagar** muestra el mensaje de respaldo (sirve para pausarlo). **Eliminar** lo borra y el QR impreso deja de funcionar.

**Notas**
- El código del enlace (`bienvenida`) no se puede cambiar después: va dentro del QR.
- Los escaneos se cuentan cada vez que alguien abre el enlace (algunas vistas previas automáticas de WhatsApp o redes pueden sumar de más).
- Si ya habías corrido una versión anterior de `migracion_qr_dinamicos.sql`, vuelve a ejecutar la nueva: la actualiza sin borrar tus QR.
- Seguridad: solo el administrador puede ver y editar las tablas `qr_links`, `qr_schedules` y `qr_history`; el público solo puede pedirle a `qr_resolve` qué hacer con un código, y los destinos deben empezar con `http://` o `https://`.

### 7. Mejoras v3 (ejecutar en este orden)
1. **Supabase > SQL Editor:** ejecuta `migracion_mejoras_v3.sql` (después de la de QR dinámicos; se puede repetir).
2. Sube todos los archivos nuevos al sitio.
3. Para **instalar el panel**: ábrelo en Chrome (Android) o Safari (iPhone: Compartir > Añadir a pantalla de inicio) y elige *Instalar*.
4. **Documentar la base de datos real:** pega `exportar_esquema.sql` en el SQL Editor, copia la celda de resultado y guárdala en el repositorio como `supabase_schema_real.sql`. Hoy `supabase_schema.sql` no incluye varias piezas que ya existen en Supabase (campos del formulario, montos, `lista_publica`, `buscar_mi_pase`, cupos por opción...).

**Notas**
- Anti-bots: Turnstile/reCAPTCHA no se incluyó porque requiere claves propias y verificación en un servidor; el límite por conexión y el campo trampa funcionan sin nada extra.
- Seguimiento de visitas: una persona es "visita nueva" si llegó a este evento y nunca había llegado a otro (se compara por celular).
- Si Supabase está caído o no hay internet, los cambios de asistencia/pago se guardan en el dispositivo y se envían solos; cerrar sesión borra esa cola y los datos guardados.

## Notas para quien mantenga el código

- **`estilos.css` es Tailwind compilado.** Si agregas clases nuevas en el HTML o en `inscripcion.js`, no tendrán estilo hasta regenerarlo:
  ```bash
  npx tailwindcss@3 -i entrada.css -o estilos.css --minify
  ```
- **Content Security Policy:** `index.html` e `inscripcion.html` limitan de dónde se cargan scripts y a qué servidores se conectan. Si agregas una librería o servicio externo, hay que añadirlo en la etiqueta `<meta http-equiv="Content-Security-Policy">`.
- **No vuelvas a poner un `DROP PUBLICATION supabase_realtime`**: puede romper el tiempo real de otras tablas.
- Las inscripciones antiguas conservan cédula y correo (se muestran si existen). Las nuevas piden solo nombre, celular y edad.
- Los comprobantes quedan en Drive como "cualquiera con el enlace puede ver". Es lo que permite abrirlos desde el panel con cualquier cuenta; si prefieres que sean privados, solo la cuenta dueña del Drive podrá verlos.
