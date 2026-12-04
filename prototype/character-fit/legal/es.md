<!-- doc: privacy -->
# Política de privacidad de Posa

Versión: 2026-11-22. Aplica a Posa 2.84 (Android y escritorio). Estado: borrador pendiente de revisión jurídica.

Esta política explica qué recoge Posa, dónde lo guarda, con quién lo comparte, cuánto tiempo lo conserva y cómo lo controlas y borras.
**Posa funciona con «tu propia clave»: la IA la presta el proveedor que tú eliges. Posa nunca recibe tu clave ni guarda tus conversaciones en sus propios servidores.**

## 1. Qué recogemos

| Información | Dónde se guarda | Cuándo |
|---|---|---|
| El texto de tus poses y las respuestas de la IA | **Solo en memoria del dispositivo**; desaparece al cerrar la página | En cada conversación |
| Los últimos turnos de contexto | Memoria del dispositivo (se envían junto a la petición al modelo) | En cada conversación |
| Las poses que guardas (instantánea de esqueleto y miniatura) | localStorage del dispositivo (posa.fit.static-poses.v1, hasta 300) | Al guardar |
| Memoria e identidad de la IA | localStorage del dispositivo (posa.memory.v1 hasta 200, posa.identity.v1) | Cuando la IA recuerda una preferencia |
| Preferencias de interfaz (idioma, nivel de permisos, búsqueda web, modelo, estilo de reposo, personaje) | localStorage del dispositivo | Al cambiar ajustes |
| Zoom de la vista | sessionStorage del dispositivo (posa.zoom.stage-scale) | Al hacer zoom |
| Modelos 3D que importas | IndexedDB del dispositivo (posa.local-characters) | Al importar un GLB |
| Archivos que escribe la propia IA | IndexedDB del dispositivo (posa-agent-fs) | Cuando la IA usa una herramienta de archivos |
| Registros de prueba (**solo si activas «registrar datos de prueba»**) | localStorage del dispositivo (posa.test-records.v1, con límites de tamaño) e IndexedDB (posa-feedback-v3) | Tras activarlo |
| Clave de API | Escritorio: ~/.posa/agent-keys.json (AES-256-GCM; clave maestra protegida con DPAPI de Windows). Android: almacenamiento privado de la app (clave en el Keystore del sistema) | Al guardar la clave |

> **Importante**: la clave de API nunca entra en el navegador, ni en localStorage, ni en la app, ni se distribuye con la app.

## 2. Qué sale del dispositivo y quién lo recibe

Tu navegador **solo habla con el proxy local de 127.0.0.1**; todas las transferencias externas las retransmite ese servicio local. El navegador no se conecta directamente a ningún dominio externo.

| Destinatario | Qué se envía | Para qué | Cuándo |
|---|---|---|---|
| El proveedor de IA que elijas en Ajustes (DeepSeek, OpenAI, Anthropic, Gemini, xAI, Qwen, Kimi, minimax, Zhipu GLM, Mistral, Groq, OpenRouter y otros) | El texto de tus poses, el contexto reciente, los ángulos de las articulaciones actuales, los candidatos de pose, tus poses guardadas y la memoria de la IA | Entender tu intención y proponer un plan ejecutable | Tras tu consentimiento, en cada turno de IA |
| El mismo proveedor (comprobación visual) | **Capturas del personaje** | Que la IA vea antes de juzgar | Si está activo «permitir revisar capturas del personaje» |
| El mismo proveedor (cuando adjuntas una foto) | **La foto que has adjuntado** | Extraer información de pose útil de una foto de referencia | Cuando adjuntas una foto en el chat |
| DeepSeek (búsqueda web y descarga de páginas) | La frase buscada (hasta 128 caracteres) y la URL a descargar | Buscar páginas públicas y leer una página | Con la búsqueda en «automático» o con tu confirmación cada vez |
| Endpoints de catálogo de modelos | Solo la clave de API | Descubrir qué modelos hay disponibles | Al abrir Ajustes o cambiar de proveedor |
| Proveedores (sonda de validez de la clave) | La cadena fija «好» | Comprobar si la clave es válida o está sin saldo | Al guardar la clave o abrir Ajustes |

**Antes del primer envío, Posa te explica por separado el destinatario, el contenido y la finalidad, y te deja aceptar o rechazar. Si rechazas, no se envía ninguna de esas peticiones, y la biblioteca local de poses, tus poses guardadas y la edición de poses siguen funcionando.**
Puedes retirar el consentimiento en Ajustes → Privacidad. Tras retirarlo, no se envía ninguna de esas peticiones.

## 3. Conservación

- **Datos en el dispositivo**: se conservan hasta que los borres. Las poses guardadas se limitan a 300, la memoria de la IA a 200, y los registros de prueba tienen límites de tamaño; **los eventos de prueba en IndexedDB hoy no caducan solos** (por verificar: añadir borrado masivo y un plazo de conservación).
- **Datos enviados a los proveedores**: cuánto se guardan y si se usan para entrenar depende de **la política de cada proveedor**. Posa no compromete nada al respecto ni ha obtenido confirmación por escrito (por verificar: confirmar con cada proveedor y listarlo aquí).
- **Búsqueda web**: la frase y la URL se envían a los servicios de búsqueda y descarga de DeepSeek, con la misma salvedad (por verificar).

## 4. Tus decisiones

| Qué quieres | Dónde |
|---|---|
| No enviar capturas del personaje | Ajustes → Modelos y servicios → desactiva «permitir revisar capturas del personaje» |
| Desactivar por completo la búsqueda web | Ajustes → Modelos y servicios → Búsqueda web → Desactivado |
| Retirar el consentimiento | Ajustes → Privacidad → Retirar consentimiento |
| Borrar la memoria de la IA | Ajustes → Privacidad → Borrar memoria de la IA |
| Borrar todos los datos locales | Ajustes → Privacidad → Borrar todos los datos del dispositivo |
| Borrar una pose guardada | Borra esa pose en el panel de guardadas (se puede deshacer) |
| Borrar la clave de API | Ajustes → Modelos y servicios → Borrar clave |
| Usar la app sin IA | Basta con no aceptar; la fototeca, las poses guardadas, la edición y la exportación PNG funcionan sin conexión |

## 5. Menores

El producto está pensado para personas adultas y no recogemos deliberadamente información personal de menores.
(Por verificar: umbral de edad por región, flujo de consentimiento de la persona tutora y cómo se comprueba la edad.)

## 6. Cambios y contacto

Si esta política cambia, la fecha de vigencia se muestra en la app en Ajustes → Privacidad.
(Por verificar: razón social, correo de contacto, contactos por región y si hay responsable de protección de datos.)

<!-- doc: terms -->
# Términos de uso de Posa

Versión: 2026-11-22. Aplica a Posa 2.84. Estado: borrador pendiente de revisión jurídica.

## 1. Aviso importante

**Las poses generadas son solo referencia fotográfica; ajústalas a tu propio estado físico y al entorno de la toma.**

Posa produce **parámetros de pose corporal y sugerencias**, no orientación médica, de rehabilitación ni de ejercicio.
Juzga y ajusta siempre cada pose según tu salud, tu cansancio, el espacio y la luz; detente de inmediato si sientes molestia, dolor o pierdes el equilibrio, y sigue primero el consejo de un médico, un entrenador o el personal presente.
Asumes las consecuencias de copiar exactamente una pose sugerida.

## 2. El servicio

Posa es una herramienta de posing con IA y un cuerpo digital: describes en lenguaje natural la pose que quieres, la IA produce parámetros de articulaciones ejecutables y la app renderiza la vista previa del personaje en tu dispositivo.
La versión actual incluye una fototeca de poses (500 poses habituales en 10 categorías), guardado y restauración de poses, edición de poses, exportación PNG, y búsqueda web y análisis de fotos de referencia opcionales.

## 3. Tu cuenta y tu dispositivo

Posa usa hoy la IA **con tu propia clave de API**: introduces la clave de un proveedor, el servicio local la cifra y la guarda, y nunca entra en el navegador ni en la app.
Las costes y responsabilidades derivados de usar tu clave se rigen por tu acuerdo con ese proveedor.
(Por verificar: si hace falta un sistema de cuentas, si hay planes de pago y las reglas de cuentas para menores.)

## 4. Tu contenido y licencia

- El texto que escribes, las fotos que adjuntas y las poses que guardas son **tu contenido**.
- Concedes a Posa solo lo **necesario para prestar la función que pides** (por ejemplo, enviar tu texto y tus parámetros al proveedor de modelo que elegiste para que genere una sugerencia).
- Posa no usa tu contenido para publicidad, perfilado ni venta a terceros, y no lo transfiere fuera de los destinos listados en la política de privacidad.
- Puedes borrar poses guardadas, vaciar la memoria y retirar el consentimiento cuando quieras.

## 5. Disponibilidad y cambios

Posa se ofrece «en la medida de lo posible», sin garantizar que el servicio no se interrumpa ni que un resultado encaje en una toma concreta.
Los parámetros de pose generados por IA pueden ser inexactos y requieren tu propia verificación.
Podemos actualizar funciones, compatibilidad con modelos o ajustes por defecto; cuando cambie la forma de tratar datos, se actualiza la política y se muestra la fecha de vigencia en la app.

## 6. Descargo de responsabilidad

En la medida en que lo permita la ley, Posa y sus colaboradores no responden de ninguna pérdida directa o indirecta derivada del uso del servicio.
Nada de esto excluye los derechos que te reconozca la legislation de consumo local.

## 7. Legislación aplicable y contacto

(Por verificar: razón social, domicilio, legislación y jurisdicción aplicables, resolución de controversias, correo de contacto y forma de notificar los cambios de política.)
