# Arquitectura y funcionamiento completo del módulo WPAS

WPAS es un sistema de **procesamiento asíncrono de trabajos**. El cliente envía una o varias reservaciones; NestJS valida los datos y crea un job. Un worker Windows utiliza BlueZone para navegar por una terminal 3270 (**Bluezone Wizzard**) hasta la pantalla 502, extraer el WPA de cada reservación y devolver los resultados a NestJS.

Las responsabilidades están separadas:

- **NestJS:** API, validación, cola de jobs, asignación a workers, estados, resultados, logs y persistencia.
- **Worker BAT:** prepara recursos, consulta si hay trabajo, reporta heartbeat/logs, lanza/cierra BlueZone y maneja inactividad. (podemos apagar el equipo windows desde el bat si se desea)
- **JScript de BlueZone:** reclama el job, interactúa con la terminal y extrae los valores WPA.
- **AWS EC2:** puede alojar el worker Windows y BlueZone. El backend solicita iniciar o detener la instancia si está configurado para ello.
- **Base de datos:** registra jobs, resultados por reservación, workers y logs.

## 2. Diagrama de arquitectura

```text
Cliente / sistema consumidor
          |
          | POST /api/sync/wpa/jobs
          v
+------------------------------------+
| wpas.controller.ts                 |
| API de cliente y endpoints worker  |
+------------------+-----------------+
                   |
                   v
+------------------------------------+
| WpasService                        |
| valida, crea/reclama jobs, guarda  |
| resultados, heartbeat y logs       |
+----------+-------------------------+
           |                         |
           v                         v
+----------------------+   +-----------------------------+
| TypeORM / BD         |   | WorkerActivationService     |
| wpa_jobs             |   | decide LOCAL o AWS          |
| wpas                 |   +--------------+--------------+
| wpa_workers          |                  |
| wpa_worker_logs      |                  v
+----------------------+      +---------------------------+
                              | AwsService / AWS EC2      |
                              | Start / Stop / Describe   |
                              +-------------+-------------+
                                            |
                                            v
                              +---------------------------+
                              | Windows worker            |
                              | Lanzador_...bat           |
                              +-------------+-------------+
                                            |
                                            v
                              +---------------------------+
                              | BlueZone + JScript        |
                              | terminal 3270 / pantalla 502|
                              +-------------+-------------+
                                            |
                                            | HTTP polling/callbacks
                                            v
                                    NestJS /wpa/worker...
                                    y /wpa/jobs/:id/sync
```

## 3. Ciclo de vida de un job

### 3.1 Crear el trabajo

El cliente utiliza `POST /api/sync/wpa/jobs`. Puede enviar uno de dos formatos:

- **HTTP/JSON:** un arreglo de reservaciones.
- **FILE:** un archivo `.txt` multipart con una reservación por línea.

Un job utiliza un solo modo; no se deben combinar JSON y archivo en una misma petición. `reservation-format.ts` normaliza los valores (incluidas mayúsculas) y valida el patrón documentado: ocho dígitos, dos letras y un dígito final, por ejemplo `24388509MX5`.

Si los datos son válidos, `WpasService` crea una fila en `wpa_jobs` con `source`, lista de reservaciones, estado `PENDING` y metadatos de creación.

### 3.2 Activar o localizar un worker

Después de crear el job, el servicio revisa si existe un worker con heartbeat reciente. El README documenta una ventana de aproximadamente 90 segundos.

- Si el modo es `LOCAL`, `WorkerActivationService` intenta iniciar el BAT configurado mediante `BLUEZONE_BAT_PATH`.
- Si el modo es `AWS`, intenta solicitar el inicio de EC2 a través de `AwsService`.

**Importante:** el modo AWS del código recibido solicita `StartInstances`; no debe interpretarse como prueba de que Windows, BlueZone y el worker ya están listos. Es necesario que el arranque de Windows tenga configurado el mecanismo correspondiente (por ejemplo, tarea programada/arranque automático) y que el worker reporte heartbeat.

### 3.3 Reclamar un job

El JS pide el siguiente trabajo a `GET /wpa/worker/jobs/next?workerId=...`. `WpasService` selecciona el siguiente job `PENDING` y usa una transacción para reclamarlo y cambiarlo a `RUNNING`, asignándole el worker y la fecha de inicio.

La transacción es importante para reducir el riesgo de que dos workers reclamen el mismo job al mismo tiempo.

### 3.4 Procesar reservaciones en BlueZone

El script automatiza la terminal. En términos funcionales:

1. Abre o utiliza la sesión de BlueZone configurada.
2. Navega al flujo de terminal requerido.
3. Accede a la pantalla 502.
4. Solicita/obtiene las reservaciones asignadas al job desde NestJS.
5. Procesa las reservaciones y lee el campo WPA.
6. Prepara una respuesta por reservación, incluyendo estado y mensaje cuando aplique.
7. Envía el resultado del job a NestJS mediante `POST /wpa/jobs/:jobId/sync`.

El archivo `.bzlp` `bzw2h.bzlp` es un perfil local de Web-to-Host. El README y las decisiones técnicas documentadas indican que **no debe descargarse automáticamente desde NestJS**: debe existir en la máquina worker, junto al BAT o en la ubicación local configurada.

### 3.5 Sincronizar resultados

`WpasService.recibirResultados()` persiste el payload del worker, actualiza los registros de `wpas` y actualiza el estado del job:

- `status: "success"` en el payload de sync lleva el job a `COMPLETED`.
- Cualquier otro valor reportado lleva el job a `ERROR`.

La respuesta puede contener estadísticas como total, correctos, no encontrados y errores, además de un arreglo de resultados individuales.

**Un job `COMPLETED` no garantiza que cada reservación tenga un WPA válido.** Hay que revisar `results[]`, su `status`, el valor de `wpa` y las estadísticas.

### 3.6 Consultar resultado

El cliente puede consultar `GET /api/sync/wpa/jobs/:jobId`. La respuesta incluye el estado, reservaciones, estadísticas y resultados individuales. También existe una ruta de resultados por job documentada en el controlador.

## 4. Estados y persistencia

### `wpa_jobs`

Representa el trabajo solicitado y su ciclo de vida.

| Estado | Significado |
|---|---|
| `PENDING` | Trabajo creado y esperando worker. |
| `RUNNING` | Un worker reclamó el trabajo. |
| `COMPLETED` | El payload de sincronización fue aceptado como exitoso. Revisar resultados individuales. |
| `ERROR` | El payload indicó fallo o se registró un error fatal. |

Campos relevantes documentados: ID, origen `HTTP`/`FILE`, reservaciones en JSON, estado, worker asignado, fechas y `result` (payload de sincronización).

### `wpas`

Guarda resultados por reservación, incluido WPA, estado, mensaje, intentos y fecha de procesamiento. La entidad declara `res_num` como clave/índice único según el esquema incluido; una reservación puede tener un registro reutilizado/actualizado por ejecuciones posteriores. El `job_id` identifica el job que actualizó el resultado.

### `wpa_workers`

Registra la identidad del worker, heartbeat y estado. Estados usados en el módulo incluyen `ONLINE`, `STARTING`, `RUNNING`, `BUSY`, `COMPLETED`, `IDLE`, `OFFLINE` y `ERROR`.

### `wpa_worker_logs`

Guarda eventos emitidos por BAT y JS: nivel, mensaje, worker, job, host y metadatos. También existe un log local del launcher en Windows.

## 5. Endpoints principales

El README documenta el prefijo global `/api/sync`.

### Cliente

| Método | Ruta relativa | Función |
|---|---|---|
| `POST` | `/wpa/jobs` | Crear un job por JSON o archivo `.txt`. |
| `GET` | `/wpa/jobs/:jobId` | Consultar estado, reservaciones, estadísticas y resultados. |
| `GET` | `/wpa/results/:jobId` | Consultar resultados asociados al job. |
| `GET` | `/wpa/workers` | Listar workers y su estado. |
| `GET` | `/wpa/worker/status?workerId=...` | Consultar estado de worker y existencia de pendientes. |
| `GET` | `/wpa/worker/logs` | Consultar logs; admite filtros como `limit` y `level`. |

### Worker / BAT / JS

| Método | Ruta relativa | Función |
|---|---|---|
| `POST` | `/wpa/worker/heartbeat` | Registrar actividad/estado del worker. |
| `GET` | `/wpa/worker/jobs/pending` | Comprobar si hay jobs pendientes. |
| `GET` | `/wpa/worker/jobs/next?workerId=...` | Reclamar el siguiente job. |
| `GET` | `/wpa/jobs/:jobId/reservations` | Obtener la lista de reservaciones de un job. |
| `POST` | `/wpa/jobs/:jobId/sync` | Enviar resultados del job y persistirlos. |
| `POST` | `/wpa/worker/logs` | Enviar logs desde BAT/JS. |
| `POST` | `/wpa/worker/failure` | Informar error fatal del worker. |
| `POST` | `/wpa/worker/shutdown` | Notificar condición de inactividad/apagado. |
| `GET` | `/wpa/worker/resources/:file` | Descargar recursos permitidos del worker. El perfil `.bzlp` no se distribuye por esta vía. |

Los nombres y el prefijo deben contrastarse con `main.ts` y el despliegue real, que no se incluyeron en los archivos disponibles.

## 6. Componentes y archivos

| Archivo | Responsabilidad |
|---|---|
| `wpas.controller.ts` | Expone rutas HTTP de cliente y worker. |
| `wpas.service.ts` | Núcleo de negocio: crear/reclamar jobs, validar, persistir resultados, heartbeat, fallos, logs y consulta. |
| `worker-activation.service.ts` | Selecciona activación LOCAL o AWS y decide si el apagado AWS está permitido por configuración. |
| `aws/aws-service.ts` | Encapsula operaciones EC2: iniciar, detener y consultar estado. |
| `reservation-format.ts` | Normaliza y valida el formato de las reservaciones. |
| `dto/*.ts` | Contratos de entrada para crear WPA/job, heartbeat, logs, resultados, fallos y apagado. |
| `entities/wpa-job.entity.ts` | Modelo persistido de los jobs. |
| `entities/wpa.entity.ts` | Modelo persistido de los WPA por reservación. |
| `entities/wpa-worker.entity.ts` | Modelo de estado/heartbeat del worker. |
| `entities/wpa-worker-log.entity.ts` | Modelo de logs del worker. |
| `interfaces/wpa-result.interface.ts` | Contrato de datos de resultados. |
| `worker/Lanzador_bluezone_AWS.bat` | Launcher Windows: prepara recursos, monitorea pendientes, heartbeats, lanza/cierra BlueZone y gestiona inactividad. |
| `worker/Script_Bluezone_a_Web (server)_AWS.js` | Automatiza BlueZone, navega por la terminal, extrae WPA y sincroniza resultados. |
| `worker/config.env` | Configuración local del worker; el archivo recibido contiene una credencial sensible y no debe redistribuirse. |
| `Api/*` | Implementación PHP/JS heredada, separada del flujo actual de jobs de NestJS. |

## 7. BAT, recursos y sesión BlueZone

El BAT prepara el entorno del worker y mantiene el ciclo de procesamiento. Entre las responsabilidades observadas/documentadas están:

- Definir la URL base de la API y la identidad del worker.
- Comprobar recursos y rutas locales.
- Descargar el script JS y `config.env` desde los endpoints de recursos de Nest cuando no están disponibles localmente, según las reglas del launcher.
- Verificar la existencia del perfil `bzw2h.bzlp`; si falta, registrar el error y terminar.
- Consultar si hay trabajos pendientes.
- Lanzar el script/BlueZone y esperar la finalización.
- Reportar heartbeat, logs y errores.
- Cerrar BlueZone al terminar un job y volver al loop o entrar en inactividad.

### Recursos importantes

| Recurso | Regla operativa |
|---|---|
| `Script_Bluezone_a_Web (server)_AWS.js` | Puede distribuirse desde Nest y copiarse al directorio Scripts de BlueZone. Confirmar nombre/ruta que espera el BAT. |
| `config.env` | Configuración del worker; proteger credenciales y evitar URLs divergentes. |
| `Lanzador_Bluezone_AWS.bat` | Launcher de Windows; confirmar nombre exacto publicado por el endpoint de recursos. |
| `bzw2h.bzlp` | **Solo local; no descargar desde la API.** Debe existir junto al BAT o en la ubicación local configurada. |
| `BZMD.PRO` | Archivo asociado a la instalación de BlueZone; el código espera encontrarlo en la ruta de instalación correspondiente. |

En la depuración anterior se identificó que la comprobación de jobs pendientes podía funcionar correctamente y el fallo ocurría al intentar abrir `bzw2h.bzlp`. Por eso, si el worker informa que no puede abrir la sesión, validar primero la existencia y ruta del perfil antes de cambiar la lógica de polling.

## 8. AWS EC2: qué hace y qué no hace

`AwsService` utiliza AWS SDK para operaciones `StartInstances`, `StopInstances` y `DescribeInstances`.

- `WorkerActivationService` elige el modo según `WPAS_ACTIVATION_MODE`.
- Para AWS se necesita el identificador de instancia y región correctos, además de credenciales/rol IAM del proceso NestJS.
- El apagado depende de `WPAS_AWS_AUTO_SHUTDOWN` y del evento de inactividad notificado por el worker.

### Distinción clave

```text
StartInstances aceptado
        != Windows listo
        != worker ONLINE
        != BlueZone abierto
        != job COMPLETED
```

El backend debe recibir heartbeat y resultados para confirmar la disponibilidad y finalización. El código analizado no debe considerarse una garantía de que espere a que Windows termine de arrancar antes de procesar el job.

Para producción, la identidad IAM debe tener privilegios mínimos, limitados a la instancia necesaria, y nunca deben guardarse access keys en el repositorio. La identidad que ejecuta NestJS necesita permisos adecuados para las operaciones EC2 que realmente utiliza.

## 9. Variables de configuración

Las variables documentadas incluyen:

```env
WPAS_ACTIVATION_MODE=LOCAL
BLUEZONE_BAT_PATH=C:\ruta\completa\Lanzador_bluezone_AWS.bat
WPAS_API_BASE=http://localhost:3000/api/sync
WPAS_AWS_AUTO_SHUTDOWN=0
```

El worker también utiliza valores como `USERNAME`, `PASSWORD` y `WORKER_ID` en su configuración local. No incluir valores reales en documentación. Si `WORKER_ID` está vacío, el BAT/JS puede recurrir al nombre del equipo (`COMPUTERNAME`).

- `WPAS_ACTIVATION_MODE=LOCAL`: intenta iniciar el BAT local.
- `WPAS_ACTIVATION_MODE=AWS`: intenta solicitar el inicio de EC2.
- `WPAS_AWS_AUTO_SHUTDOWN=0`: pruebas/no apagado real automático según el flujo configurado.
- `WPAS_AWS_AUTO_SHUTDOWN=1`: permite que el flujo de inactividad solicite `StopInstances`.

Verificar los nombres exactos de variables en los archivos desplegados. en`.env` del backend
