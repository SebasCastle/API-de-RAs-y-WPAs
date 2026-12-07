# Arquitectura y funcionamiento completo del módulo WAND

## 1. Acerca del módulo

WAND es el módulo que consulta el sistema web WAND de Avis para recuperar información de un **(RA)**. El módulo:

1. Comprueba si debe rotar la contraseña configurada.
2. Inicia sesión y mantiene una sesión HTTP con cookies.
3. Recupera el contexto del usuario, incluido `agentId`, y selecciona la estación.
4. Consulta el RA remoto mediante una petición HTTP al endpoint de WAND.
5. Convierte la respuesta externa a un modelo de dominio con `RentalMapper`.
6. Guarda una copia local en la tabla `wand_ras` si todavía no existe.
7. Devuelve al consumidor los datos mapeados.


## 2. Diagrama de arquitectura

```text
Cliente / sistema consumidor
          |
          | HTTP: /api/sync/wand/...
          v
+-----------------------------+
| wand.controller.ts          |
| Rutas y parámetros HTTP     |
+--------------+--------------+
               |
               v
+-----------------------------+
| WandRentalService           |
| Orquesta login, rotación,   |
| consulta, mapper y caché    |
+---+---------------------+---+
    |                     |
    |                     +--------------------+
    v                                          v
+----------------------+          +---------------------------+
| PasswordRotation     |          | AuthService               |
| Service              |          | Login / contexto / estación|
+----------+-----------+          +-------------+-------------+
           |                                    |
           v                                    v
+----------------------+          +---------------------------+
| CredentialStore      |          | SessionService            |
| Actualiza .env        |          | HTTP client + cookies     |
+----------------------+          +-------------+-------------+
                                                 |
                                                 | HTTP autenticado
                                                 v
                                      +-------------------------+
                                      | Sistema remoto WAND     |
                                      | Login / DISPLAY-RENTAL  |
                                      +------------+------------+
                                                   |
                                                   | respuesta remota
                                                   v
                                      +-------------------------+
                                      | RentalMapper             |
                                      | Normalización de datos   |
                                      +------------+------------+
                                                   |
                            +----------------------+----------------+
                            |                                       |
                            v                                       v
                 Respuesta al consumidor                 Repositorio TypeORM
                                                                  |
                                                                  v
                                                             tabla wand_ras
```

## 3. Componentes y responsabilidades

| Archivo | Responsabilidad |
|---|---|
| `wand.controller.ts` | Publica las rutas HTTP para login, estado/rotación de contraseña, consulta y eliminación de RA cacheado. |
| `WandRental.service.ts` | Coordina la operación de negocio: rotación, login, consulta del RA, mapeo y caché local. |
| `auth/auth.service.ts` | Ejecuta el flujo de login, procesa redirecciones y carga el contexto del usuario. Evita duplicar logins concurrentes mediante una promesa compartida. |
| `auth/session.service.ts` | Mantiene el cliente HTTP, cookies, estado de login, fecha del login, estación y `agentId`. |
| `auth/wand-password-rotation.service.ts` | Decide cuándo rotar la contraseña y ejecuta el flujo de cambio y verificación. También evita rotaciones simultáneas duplicadas. |
| `auth/wand-credential-store.service.ts` | Lee credenciales de configuración y persiste el nuevo password y metadatos de rotación en el `.env`. |
| `mapper/RentalMapper.ts` | Convierte la respuesta remota a la estructura de dominio que espera la aplicación. |
| `entities/wand.entity.ts` | Define la entidad TypeORM que se persiste en `wand_ras`. |
| `dto/get-raWand.ts` | DTO relacionado con la consulta de RA. |
| `interface/*.ts` | Contratos de tipos para login, usuario, RA y respuesta de renta. |
| `auth/*.spec.ts` | Pruebas unitarias de login, sesión y rotación. |

## 4. Endpoints del módulo

Prefijo global `/api/sync`.

| Método | Ruta relativa al prefijo | Función |
|---|---|---|
| `POST` | `/wand/login` | Fuerza el flujo de login; antes comprueba si corresponde rotar la contraseña. |
| `GET` | `/wand/password/rotation-status` | Devuelve el estado conocido de la rotación y si ya corresponde cambiarla. |
| `POST` | `/wand/password/rotate?force=true` | Fuerza la rotación. Sin `force=true`, solo debe rotar cuando corresponda por política. |
| `GET` | `/wand/:ra` | Consulta un RA remoto, lo mapea y lo cachea si no existe localmente. |
| `DELETE` | `/wand/:ra` | Elimina la copia local del RA; no elimina ni modifica el contrato remoto. |

Ejemplos de rutas completas (si el prefijo de producción es el documentado):

```http
POST /api/sync/wand/login
GET  /api/sync/wand/password/rotation-status
POST /api/sync/wand/password/rotate?force=true
GET  /api/sync/wand/123456789
DELETE /api/sync/wand/123456789
```

`GET /wand/:ra` necesita una sesión que tenga `agentId` activo. Si no hay contexto de usuario válido, la consulta no puede construirse correctamente y el servicio puede responder con un error como `No hay agentId activo para consultar WAND`.

## 5. Flujo detallado: consulta de un RA

1. **Entrada HTTP.** El cliente llama `GET /api/sync/wand/:ra`; el controlador obtiene el número de RA.
2. **Rotación preventiva.** `WandRentalService.findOne()` llama `rotateIfDue()` para ejecutar la rotación cuando corresponde.
3. **Sesión válida.** Llama `AuthService.ensureLogin()` para iniciar o restablecer sesión si no hay una sesión activa.
4. **Contexto de WAND.** El login carga el contexto del usuario, recupera `agentId` y selecciona una estación. La sesión conserva estos valores en memoria.
5. **Solicitud remota.** Se envía una petición HTTP autenticada a WAND, al flujo de consulta de renta (`POST /wand/rental` en el host remoto). El módulo usa el módulo seleccionado `DISPLAY-RENTAL` y parámetros de contexto como RA, agente, marca y estación.
6. **Respuesta externa.** El sistema remoto devuelve datos del contrato, potencialmente en una combinación de campos estructurados y texto (`outString`).
7. **Mapeo.** `RentalMapper` normaliza nombres, importes y valores al modelo interno `RA`.
8. **Persistencia.** El servicio busca `ra_num` en `wand_ras`. Si no existe, guarda la selección de campos definida por la entidad/servicio.
9. **Respuesta.** El cliente recibe el objeto de dominio mapeado.

### Ejemplo conceptual

```text
GET /api/sync/wand/123456789
       |
       v
rotateIfDue() -> ensureLogin() -> consultar WAND
       -> RentalMapper -> buscar wand_ras
       -> insertar solo si no existe -> devolver RA
```

## 6. Login y sesión

### `AuthService`

El flujo incluye una petición inicial al sistema remoto, envío del formulario de login, seguimiento de redirecciones y carga de contexto. El código incluye lógica para reconocer una redirección de WAND/WebSEAL y seguirla sin volver a enviar las credenciales innecesariamente.

También evita que múltiples solicitudes simultáneas provoquen varios logins idénticos: si un login ya está en curso, las llamadas concurrentes comparten el mismo resultado.

### `SessionService`

Mantiene un cliente HTTP y un almacén de cookies en memoria. Cuando las respuestas contienen nuevas cookies, actualiza el conjunto que enviará en las siguientes solicitudes. Conserva indicadores como:

- Si la sesión está autenticada.
- Fecha del último login.
- `agentId` activo.
- Estación seleccionada (el valor inicial observado en el código es `QU4`).

**Implicación operativa:** una sesión mantenida en memoria pertenece al proceso de NestJS que la creó. Un reinicio del proceso puede requerir volver a iniciar sesión.

## 7. Rotación de contraseña

La rotación está separada en dos piezas:

- `WandPasswordRotationService`: decide si corresponde rotar y ejecuta el proceso remoto.
- `WandCredentialStoreService`: guarda de forma persistente el password nuevo y los metadatos asociados en el `.env`.

Flujo de alto nivel:

1. Leer el estado/fecha de la última rotación.
2. Si la rotación no está vencida y no se pidió `force`, no realizar el cambio.
3. Si corresponde, autenticar y navegar al flujo de cambio de contraseña de WAND.
4. Construir/enviar la nueva contraseña conforme a la lógica implementada por el servicio.
5. Validar que WAND acepte el cambio.
6. Verificar que el login con las credenciales nuevas funcione.
7. Solo después de la verificación, persistir el nuevo password y los datos de rotación.

Las pruebas unitarias incluidas verifican, entre otros casos, que no se guarde el nuevo password si falla el login de verificación y que dos llamadas simultáneas no ejecuten dos rotaciones independientes.

### Consideraciones de seguridad

- El servicio escribe el nuevo password en el `.env` del proceso. Confirmar permisos del archivo y del directorio, usuario del servicio y política de secretos de producción.
- Nunca versionar credenciales reales en Git ni incluirlas en documentación, tickets o logs.
- Asegurar que los endpoints de login y rotación no queden expuestos públicamente sin controles adecuados.
- Confirmar con el equipo cuál es la política de vencimiento y quién es dueño operativo de la cuenta de WAND.

## 8. Mapper y datos de RA

`RentalMapper.ts` transforma la respuesta del sistema remoto al objeto que utiliza la aplicación. Los datos que aparecen en la entidad/contratos incluyen, entre otros:

- `raNum` / número de RA.
- `resNum` / reservación asociada.
- Coberturas `LDW`, `PAI`, `PEP` y `ALI`.
- Cargos e importes, incluido `total_charges_rate_amt`.
- `outString`, donde el mapper puede buscar el importe `NET CHARGES`.
- Totales QV y estado del contrato.

Los importes pueden llegar como texto; el mapper normaliza los formatos previstos por la implementación. Para investigar una discrepancia de importe, comparar la respuesta cruda de WAND con el objeto resultante del mapper, sin exponer información sensible del cliente.

## 9. Persistencia y caché local

La entidad `WandRA` se asocia con la tabla `wand_ras`.

### Comportamiento de caché

- Primera consulta de un RA: se consulta WAND y se inserta una copia local si no existe.
- Consulta posterior: el sistema vuelve a consultar WAND según el flujo del servicio, pero el código observado no actualiza automáticamente la fila existente.
- `DELETE /wand/:ra`: borra la copia local. No borra el contrato en WAND.

**Consecuencia:** si un RA cambia en el sistema remoto, los datos locales almacenados pueden quedar desactualizados. Si se necesita refrescar la caché, debe acordarse un mecanismo explícito de actualización o eliminación/reconsulta.

## 10. Manejo de errores y diagnóstico

| Síntoma | Área a revisar | Qué comprobar |
|---|---|---|
| No hay `agentId` | Login/contexto | Que el login terminó bien, se siguieron las redirecciones y se seleccionó estación. |
| Login repetido o sesión caducada | `AuthService` / `SessionService` | Cookies actualizadas, estado de sesión y hora del último login. |
| Fallo al rotar password | `WandPasswordRotationService` | Respuesta de cambio, redirecciones, reglas de contraseña y login de verificación. |
| WAND devuelve datos pero faltan campos internos | `RentalMapper` | Diferencias entre la respuesta remota y los nombres/formatos esperados. |
| RA no se actualiza localmente | Persistencia/cache | El código inserta si no existe; confirmar si se requiere una política de actualización. |
| `DELETE` falla | Controlador/servicio/repositorio | Que el RA exista en `wand_ras` y que el identificador coincida. |
| Funciona en local, no en producción | Configuración/red | Variables de entorno, DNS, conectividad TLS, permisos de escritura del `.env` y configuración del servicio. |

## 11. Pruebas disponibles

Se incluyeron pruebas unitarias para:

- Compartir un login en curso entre llamadas concurrentes.
- Seguir una redirección exitosa de WebSEAL sin volver a enviar las credenciales.
- Actualizar cookies de respuesta antes de la siguiente solicitud.
- Compartir una rotación en curso.
- Guardar el nuevo password únicamente después de que WAND lo acepte y el login real de verificación tenga éxito.
- Conservar las credenciales previas si falla la verificación.

Estas pruebas ayudan a explicar el comportamiento esperado, pero no sustituyen una prueba integrada contra el WAND de producción.