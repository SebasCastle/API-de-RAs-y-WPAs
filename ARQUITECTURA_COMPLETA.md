# Arquitectura completa del proyecto Sync WAND + WPAS

## 1. Visión

El proyecto agrupa dos automatizaciones de negocio que comparten el backend NestJS y la persistencia, pero resuelven problemas diferentes:

- **WAND / RA:** consulta el sistema web WAND para recuperar información de un RA, transforma la respuesta y mantiene una copia local en `wand_ras`.
- **WPAS / WPA:** administra trabajos asíncronos para obtener WPA por reservación mediante una terminal 3270 (**Bluezone/wozzard**) automatizada. NestJS coordina la cola y el worker Windows ejecuta la extracción.

La relación principal es que ambos módulos están expuestos por la API del proyecto y pueden formar parte de procesos operativos de Avis. Sin embargo, **en el código recibido no se observa una sincronización directa automática entre los datos de WAND y los resultados WPAS**. Son flujos separados, con entradas, salidas y mecanismos de ejecución diferentes.

## 2. Mapa de arquitectura

```text
                         Consumidores / sistemas internos
                                      |
                                      | HTTP
                                      v
                   +---------------------------------------+
                   | Backend NestJS (prefijo documentado   |
                   | /api/sync; bootstrap no recibido)     |
                   +-------------------+-------------------+
                                       |
                    +------------------+------------------+
                    |                                     |
                    v                                     v
        +-------------------------+          +--------------------------+
        | Módulo WAND             |          | Módulo WPAS              |
        | wand.controller.ts      |          | wpas.controller.ts       |
        | WandRentalService       |          | WpasService              |
        +------------+------------+          +-----------+--------------+
                     |                                   |
             +-------+--------+                +---------+---------+
             |                |                |                   |
             v                v                v                   v
     Auth/session       Password rotation    Cola de jobs      Worker activation
             |                |                |                   |
             v                v                v                   +------+
       Sistema web WAND    CredentialStore  Base de datos             |
             |                               |                         v
             v                               |                  AWS EC2 / Windows
        RentalMapper                         |                         |
             |                               |                         v
             v                               |                 BAT launcher
         tabla wand_ras                      |                         |
                                             |                         v
                                             |                  BlueZone + JScript
                                             |                         |
                                             +<---- HTTP callbacks ----+
                                                    resultados WPA

   API heredada separada: wpas/Api/ (PHP + JS + archivo de reservaciones)
```

## 3. Componentes transversales

### 3.1 Backend NestJS

NestJS actúa como capa HTTP y coordinador. Los controladores traducen las peticiones a llamadas de servicio; los servicios ejecutan reglas de negocio y acceso a persistencia.

Los módulos identificados son:

- `wand/`: autenticación contra WAND, consulta de RA, mapeo y caché.
- `wpas/`: jobs, worker, WPA, logs, activación y operaciones AWS.

El prefijo global documentado en los README es `/api/sync`, pero debe comprobarse en el `main.ts` de la aplicación completa.

### 3.2 Base de datos

Las entidades usan TypeORM. Los archivos muestran tipos/estructuras compatibles con una base relacional que almacena JSON y fechas;

Tablas:

| Tabla | Módulo | Propósito |
|---|---|---|
| `wand_ras` | WAND | Copia local de datos de RAs. |
| `wpa_jobs` | WPAS | Solicitudes de procesamiento, estado, reservaciones y payload final. |
| `wpas` | WPAS | Resultado WPA por reservación. |
| `wpa_workers` | WPAS | Identidad, estado y heartbeat de los workers. |
| `wpa_worker_logs` | WPAS | Eventos y diagnósticos emitidos por BAT/JS. |

## 4. Módulo WAND: responsabilidad y flujo

### Entrada

El consumidor llama las rutas de WAND, por ejemplo `GET /api/sync/wand/:ra`.

### Procesamiento

1. `wand.controller.ts` recibe la solicitud.
2. `WandRentalService` coordina la operación.
3. `WandPasswordRotationService` comprueba si toca cambiar la contraseña.
4. `AuthService` inicia sesión y carga el contexto del usuario.
5. `SessionService` mantiene cookies, `agentId`, estación y estado del login.
6. Se consulta el RA en el sistema web WAND, en el flujo `DISPLAY-RENTAL`.
7. `RentalMapper` transforma la respuesta externa a la estructura interna.
8. El servicio inserta en `wand_ras` si el RA no existe y devuelve el objeto.

### Salida

Un objeto con datos del contrato, reservación, coberturas, importes, totales y estado, según los campos disponibles en la respuesta externa.

### Característica de caché
Inserta el RA si no existe, pero no actualiza automáticamente una fila ya guardada.

## 5. Módulo WPAS: responsabilidad y flujo

### Entrada

El cliente envía `POST /api/sync/wpa/jobs` por JSON o mediante un archivo `.txt`.

### Procesamiento

1. `wpas.controller.ts` recibe la solicitud.
2. `reservation-format.ts` normaliza y valida las reservaciones.
3. `WpasService` crea un job `PENDING` en `wpa_jobs`.
4. El servicio verifica si existe un worker con heartbeat reciente.
5. `WorkerActivationService` intenta activar un worker local o iniciar EC2, según la configuración.
6. El BAT de Windows prepara recursos, consulta pendientes y lanza BlueZone.
7. El JScript reclama el job, obtiene las reservaciones y automatiza la terminal hasta la pantalla 502.
8. El script extrae el WPA por reservación y hace callback a `POST /wpa/jobs/:jobId/sync`.
9. NestJS guarda el payload en `wpa_jobs.result`, actualiza `wpas`, marca el job y actualiza el estado/heartbeat del worker.
10. El consumidor consulta `GET /api/sync/wpa/jobs/:jobId` para revisar el estado y los resultados individuales.

### Estados principales

- `PENDING`: en espera.
- `RUNNING`: reclamado por el worker.
- `COMPLETED`: el payload del job se recibió como exitoso.
- `ERROR`: se reportó un fallo.

El estado `COMPLETED` no garantiza que cada reservación tenga un WPA útil; se debe revisar `results[]` y las estadísticas.

## 6. Relación entre RA y WPA

| Aspecto | WAND / RA | WPAS / WPA |
|---|---|---|
| Objetivo | Consultar datos de un contrato de renta. | Obtener el valor WPA asociado a una reservación. |
| Entrada | Número de RA. | Número(s) de reservación. |
| Sistema externo | Aplicación web WAND. | Terminal 3270 a través de BlueZone. |
| Ejecución | HTTP autenticado desde NestJS. | Trabajo asíncrono procesado por un worker Windows. |
| Resultado | Datos del contrato normalizados. | WPA y estado por reservación. |
| Persistencia | `wand_ras`. | `wpa_jobs`, `wpas`, `wpa_workers`, `wpa_worker_logs`. |
| Dependencia de BlueZone | No observada. | Sí. |
| Activación de EC2 | No observada en el módulo WAND. | Implementada/configurable en WPAS. |

## 7. Worker Windows y BlueZone

El worker no es el backend. Es un proceso de ejecución separado que consulta NestJS mediante HTTP.

- El **BAT** configura rutas, comprueba recursos, consulta pendientes, lanza/cierra BlueZone, envía heartbeat y logs y gestiona el ciclo de inactividad.
- El **JScript** automatiza la sesión de BlueZone, navega a la pantalla 502, lee el WPA y devuelve el payload al backend.
- El perfil `bzw2h.bzlp` debe mantenerse local en la máquina de Windows. No se debe publicar ni descargar desde el endpoint de recursos de NestJS.
- `config.env` configura el worker y puede incluir credenciales; no debe compartirse con secretos reales.

**Importante:** El worker depende de la conectividad hacia la API de NestJS. Si NestJS se ejecuta en un host remoto, `localhost` desde Windows apunta al propio Windows, no al backend remoto. Por eso las URLs deben ser configurables y coincidir entre el BAT y el JS.

## 8. AWS EC2 y activación

`WorkerActivationService` selecciona modo LOCAL o AWS. `AwsService` encapsula las operaciones EC2 para iniciar, detener y describir la instancia.

El flujo esperado en modo AWS es:

```text
Cliente crea job
   -> Nest solicita StartInstances
   -> Windows inicia
   -> mecanismo de inicio automático levanta el worker (task Scheduler) (bat)
   -> worker reporta heartbeat (js -> bluezone)
   -> procesa jobs
   -> envía resultados
   -> notifica inactividad
   -> Nest solicita StopInstances si está permitido
```

La identidad IAM usada por NestJS debe limitarse a las acciones EC2 necesarias y, cuando sea posible, al recurso de instancia específico. No almacenar claves en el repositorio.
