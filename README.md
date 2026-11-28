# Bot de stickers para WhatsApp

Bot para grupos de WhatsApp que convierte fotos y videos en stickers, incluidos **stickers con sonido**.
También baja tramos de YouTube y TikTok, escribe texto sobre el sticker, quita el fondo de las fotos y
recorta en cuadrado centrado en las caras. Corre en tu propio servidor con Docker: no necesita dominio,
ni abrir puertos, ni servicios de pago. Toda la inteligencia artificial corre en la CPU del servidor.

> ⚠️ Usa [Baileys](https://github.com/WhiskeySockets/Baileys), una biblioteca **no oficial** de WhatsApp.
> WhatsApp puede cambiar algo y cortarla, y existe riesgo de que bloqueen el número.
> **Usa un número dedicado al bot**, nunca el tuyo personal.

## Qué hace

| Función | Ejemplo |
|---|---|
| Sticker con sonido | video + `/sv` |
| Sticker normal (foto) o animado sin sonido (video) | foto o video + `/s` |
| Sticker animado sin sonido | video + `/animado` |
| Nota de voz con el audio del video | video + `/audio` |
| Sticker de solo texto | `/texto cuando llega el lunes 😭` |
| Usar solo un tramo del video | `/sv 0:05-0:12` |
| Cuadrado centrado en las caras o en lo importante | `/sv 1:1` |
| Quitar el fondo (solo fotos) | foto + `/s sinfondo` |
| Texto sobre el sticker | `/sv texto: YO EN CLASE \| YO EN EL RECREO` |
| Desde YouTube o TikTok, sin subir el video | `/sv https://youtu.be/dQw4w9WgXcQ 0:43-0:50` |

Además, sin que nadie lo pida: quita las franjas negras de los videos, borra enlaces, saluda a los
nuevos miembros sin llenar el grupo de mensajes y mantiene fijada una guía de uso.

---

## Tutorial de instalación

### 1. Lo que necesitas

- **Un servidor Linux encendido todo el día** (Ubuntu recomendado) con Docker y el complemento Docker Compose.
  Mínimo **2 núcleos, 2 GB de RAM libres y 4 GB de disco**: la imagen pesa unos 2 GB por los modelos de IA.
  Sirve un VPS o una PC vieja en tu casa; tu propia PC puede estar apagada.
- **Un número de WhatsApp solo para el bot** (un chip aparte o WhatsApp Business en otro teléfono).
- **Un grupo** donde el bot pueda ser administrador.

Comprueba que Docker está instalado:

```bash
docker --version
docker compose version
```

Si no lo está, sigue la guía oficial: https://docs.docker.com/engine/install/ubuntu/

### 2. Descargar el proyecto y crear la configuración

```bash
git clone https://github.com/teeboners/bot-stickers-whatsapp.git
cd bot-stickers-whatsapp
cp .env.example .env
chmod 600 .env
```

### 3. Construir y arrancar

```bash
docker compose up -d --build
docker compose logs -f --tail=80 bot
```

La primera vez tarda varios minutos: descarga FFmpeg, yt-dlp y los modelos de IA, y comprueba que cada
modelo es el original verificando su huella SHA-256.

### 4. Vincular el número del bot

En los registros aparece un **código QR**. En el teléfono del bot abre WhatsApp →
**Dispositivos vinculados** → **Vincular un dispositivo** y escanéalo.
Cuando aparezca `Bot conectado`, pulsa `Ctrl+C` para salir de los registros (el bot sigue funcionando).

¿El QR se ve mal en tu terminal? Pon el número del bot en `.env` (con código de país, solo dígitos) y
vuelve a arrancar: en lugar del QR aparece un código de 8 letras para escribir en el teléfono.

```dotenv
# Código de país + número, solo dígitos. Este es un número inventado: pon el del bot.
PAIRING_NUMBER=15555550123
```

### 5. Agregar el bot a tu grupo

Agrega el número del bot al grupo y **hazlo administrador**. Lo necesita para borrar enlaces,
fijar la guía y sacar a quien haga llamadas.

### 6. Obtener el ID del grupo

Desde el **teléfono del bot**, escribe `/id` en el grupo. El bot no responde en el chat; el ID aparece en
los registros:

```bash
docker compose logs bot | grep ALLOWED_GROUPS
```

Otra forma, sin escribir nada en el grupo:

```bash
docker compose stop bot
docker compose run --rm -e LIST_GROUPS=1 bot
```

### 7. Activar el bot en ese grupo

Copia el ID en `.env` (varios grupos se separan con comas):

```dotenv
ALLOWED_GROUPS=120363000000000000@g.us
```

Y reinicia:

```bash
docker compose up -d --force-recreate
```

Al conectarse, el bot publica la guía de uso en el grupo y la fija.

### 8. Probar

En el grupo: `/menu`, una foto con `/s` y un video con `/sv`. Espera 10 segundos entre comandos.

---

## Cómo se usa (para los miembros del grupo)

Hay dos formas de usar cualquier comando:

- **Como pie del archivo:** eliges la foto o el video y, antes de enviarlo, escribes el comando.
- **Respondiendo:** mantienes presionado un video o foto que ya está en el grupo, tocas *Responder* y escribes el comando.
  Responde al **video original**, no al sticker: el sticker ya perdió la calidad y el sonido.

### Comandos

```
/sv          video → sticker con sonido (se escucha tocando el ícono de sonido)
/s           foto → sticker; video → sticker animado sin sonido
/animado     video → sticker animado sin sonido
/audio       video → nota de voz
/texto hola  sticker de solo texto (no necesita foto ni video)
/menu        ayuda
/reglas      normas del grupo
```

### Extras (se escriben después del comando, se pueden combinar)

```
/sv 0:05-0:12        solo del segundo 5 al 12
/sv 0:05             10 segundos desde el segundo 5
/sv 1:1              cuadrado, centrado en las caras o en lo importante
/s sinfondo          quita el fondo de una foto
/sv texto: HOLA 😂   escribe abajo del sticker
/sv texto: ARRIBA | ABAJO
                     antes de la barra va arriba y después, abajo
```

Todo lo que va después de `texto:` se escribe tal cual: aunque pongas `3:00` o `1:1`, no se lee como opción.
La barra `|` está en el teclado de símbolos del celular.

### Desde YouTube o TikTok

Se pega el enlace después del comando, en un mensaje normal:

```
/sv https://youtu.be/dQw4w9WgXcQ 0:43-0:50    ese tramo
/sv https://youtu.be/dQw4w9WgXcQ 0:43         10 segundos desde 0:43
/sv https://youtube.com/shorts/XXXXXXXXXXX    un video de 10 s o menos, completo
/sv https://vm.tiktok.com/XXXXXXXX/ 0:02-0:08 lo mismo con TikTok
```

Si el video es largo y no pones tiempo, el bot responde con un ejemplo usando tu propio enlace.

### Todo combinado

```
/sv 0:03-0:10 1:1 texto: JAJAJA 😂
/sv https://youtu.be/dQw4w9WgXcQ 0:43-0:50 1:1 texto: YO | MI JEFE
```

### Límites

- Máximo **10 segundos** por sticker. Es el límite de WhatsApp para stickers animados (y 500 KB):
  si se alarga, el teléfono lo reproduce mal y el sonido se desfasa.
- Videos subidos de hasta **60 segundos** y **20 MB**.
- **10 segundos** de espera entre comandos de la misma persona. Si alguien se apura, el bot le avisa una sola vez.

---

## Lo que el bot hace solo

- **Enlaces:** con `BLOCK_LINKS=1` borra cualquier enlace (también sin `https`, acortadores e invitaciones)
  y avisa a quien lo publicó. La única excepción son los enlaces de YouTube o TikTok junto a un comando.
- **Videos largos:** borra los de más de 60 segundos.
- **Llamadas:** saca del grupo a quien inicie una llamada o videollamada en el grupo. Nunca a un administrador.
- **Bienvenida:** si entra gente de a poco, saluda con un mensaje corto al minuto de entrar (como máximo
  un saludo cada 5 minutos). Si entran muchos seguidos, espera a que se calme y manda un solo saludo que
  los menciona a todos; si la avalancha no para, uno cada 10 minutos.
- **Guía fijada:** publica la guía y la renueva antes de que venza el fijado de 30 días de WhatsApp.
  Si cambias la configuración y la guía cambia, publica la nueva y desfija la anterior.
- **Franjas negras:** las detecta y las quita. No toca videos oscuros ni con viñeta.
- **No responde por privado** ni en grupos que no estén en `ALLOWED_GROUPS`, y no conversa.

## Configuración (`.env`)

| Variable | Por defecto | Qué hace |
|---|---|---|
| `ALLOWED_GROUPS` | vacío | IDs de los grupos donde funciona, separados por comas. Vacío: no hace nada |
| `COMMAND` | `/sv` | Comando del sticker con sonido |
| `MAX_SECONDS` | `10` | Duración máxima del sticker. No conviene pasar de 10 (límite de WhatsApp) |
| `MAX_INPUT_SECONDS` | `60` | Duración máxima de los videos que se suben |
| `MAX_INPUT_MB` | `20` | Peso máximo de los archivos |
| `BLOCK_LINKS` | `1` | `1` borra los enlaces; `0` los deja |
| `COOLDOWN_SECONDS` | `10` | Espera entre comandos de una misma persona |
| `MAX_PARALLEL_JOBS` | `1` | Conversiones al mismo tiempo. Súbelo si tu servidor tiene más núcleos |
| `MAX_PENDING_JOBS` | `10` | Pedidos en fila; si se llena, el bot pide esperar |
| `MAX_FRAMES` | `150` | Cuadros máximos por sticker animado |
| `AUDIO_KBPS` / `AUDIO_LEAD_MS` | `32` / `100` | Calidad y ajuste de sincronía del sonido |
| `PAIRING_NUMBER` | vacío | Vincular con código en lugar de QR |
| `DEBUG`, `VERIFY_UPLOAD`, `SAVE_OUTPUTS` | `0` | Herramientas de diagnóstico; dejarlas en `0` |

Después de cambiar `.env`: `docker compose up -d --force-recreate`.

Los recursos del contenedor están en `compose.yaml`: 2 núcleos y 2 GB de RAM. Si subes
`MAX_PARALLEL_JOBS`, sube también `cpus` (unos 2 o 3 núcleos por conversión simultánea).

## Mantenimiento

```bash
docker compose ps                        # estado
docker compose logs -f --tail=80 bot     # registros en vivo
docker compose restart bot               # reiniciar (conserva la sesión)
docker compose stop bot                  # detener
docker compose up -d                     # volver a iniciar
```

- **Actualizar el código:** `git pull && docker compose up -d --build`
- **Una vez al mes, reconstruir la imagen:** `docker compose build --pull && docker compose up -d`.
  Así se actualizan FFmpeg, Node y el descargador de YouTube/TikTok, que cambian seguido y dejan de
  funcionar si no se actualizan.
- Docker vuelve a iniciar el bot después de un fallo o un reinicio del servidor, salvo que lo hayas detenido a mano.
- Si el teléfono desvincula la sesión, hay que volver a escanear el QR.
- **Nunca** ejecutes dos copias del bot con la misma sesión, ni uses `docker compose down -v` si no quieres
  perderla: ese comando borra el volumen `whatsapp-session`, que es la sesión de WhatsApp.

Herramientas de administración desde la terminal (detén antes el bot):

```bash
docker compose stop bot
docker compose run --rm bot node src/admin.js metadata ID_DEL_GRUPO@g.us   # permisos del bot en el grupo
docker compose run --rm bot node src/admin.js publish ID_DEL_GRUPO@g.us    # publica comandos y reglas
docker compose up -d
```

## Seguridad y privacidad

- El contenedor corre **sin privilegios**: usuario normal, disco de solo lectura, sin permisos especiales
  y con límites de memoria, CPU y procesos. Si alguien manda un archivo malicioso, queda encerrado ahí.
- **No guarda mensajes ni archivos.** Cada foto o video se procesa en una carpeta temporal en la RAM y
  se borra al terminar. Los registros solo anotan eventos, sin textos ni archivos, y tienen un tope de 10 MB.
- Con YouTube y TikTok **nunca usa el enlace tal como lo escribió la persona**: saca el código del video
  y arma un enlace limpio, así no se puede usar para descargar de otros sitios.
- **La sesión de WhatsApp (volumen `whatsapp-session`) equivale a la contraseña del bot.** No la compartas.
  Tampoco publiques tu `.env` ni los registros: tienen el ID de tu grupo y números de miembros.

## Límites conocidos

- Los stickers con sonido necesitan una versión reciente de WhatsApp en el teléfono que los recibe.
- `sinfondo` funciona solo con fotos.
- No lee enlaces escritos dentro de imágenes.
- Descargar videos de YouTube o TikTok puede ir contra sus condiciones de uso. Es tu responsabilidad.

## Desarrollo y pruebas

Las pruebas corren dentro de la imagen, que ya tiene FFmpeg, Python y los modelos:

```bash
docker compose build
docker compose run --rm --no-deps -v "$PWD/test:/app/test:ro" bot node --test "test/**/*.test.js"
```

Son más de 100 pruebas de conversión, comandos, moderación, enlaces y visión. Ninguna necesita una
cuenta de WhatsApp, así que no confirman la entrega real: eso se prueba en el grupo.

## Créditos y licencia

- Basado en [whatsapp-sound-sticker-bot](https://github.com/DavidRamirez206/whatsapp-sound-sticker-bot),
  de Ismael Barrionuevo (MIT). Ver `LICENSE` y `THIRD_PARTY_NOTICES.md`.
- Técnica del sticker con sonido: ver `LICENSE.sound-sticker`.
- Modelos y fuentes que se descargan al construir la imagen, cada uno con su propia licencia:
  quitar fondo y objeto principal ([rembg](https://github.com/danielgatis/rembg): `isnet-general-use`, `u2netp`),
  detección de caras ([OpenCV Zoo YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet)),
  letra [Anton](https://fonts.google.com/specimen/Anton) (OFL) y emojis Noto Color Emoji (OFL).
