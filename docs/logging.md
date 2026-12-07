# Logging y auditoria (wand, wpas, contratos)

Codigo: `src/common/logging/` (modulo global `LoggingModule`).

## Que se registra y donde

| Destino | Contenido | Retencion |
|---|---|---|
| `logs/app-YYYY-MM-DD.log` | Todo el `Logger` de Nest + una linea por request HTTP | 60 dias (archivos) |
| `logs/error-YYYY-MM-DD.log` | Solo `warn` / `error` | 60 dias |
| Tabla `audit_logs` | Requests HTTP y logs de aplicacion de wand/wpas/contratos | 60 dias (purga diaria) |
| Tabla `wpa_worker_logs` | Logs enviados por el BAT/JS del worker | 60 dias (misma purga) |

- Cada controller se audita con `@Audited("wand" | "wpas" | "contratos")`.
- Los logs de aplicacion se asignan a un modulo segun el nombre de la clase (`moduleFromContext`).
- Los campos `pass*`, `token`, `secret`, `key`, `cookie`, `authorization`, `credential` se guardan como `***`; textos > 2000 caracteres se truncan.
- La escritura a BD es en lotes (2 s / 50 registros). Si la BD falla, el registro queda igual en el `.log`.

## Variables

| Variable | Default | Descripcion |
|---|---|---|
| `LOG_DIR` | `./logs` | Carpeta de los `.log` |
| `LOG_RETENTION_DAYS` | `60` | Dias de retencion (archivos y BD) |
| `AUDIT_NOISY_PATHS` | `worker/heartbeat,worker/jobs/pending,worker/jobs/next,worker/status` | Rutas de polling. Van siempre al `.log`; a BD solo si fallan (status >= 400). `none` = guardar todo |

## Heartbeat: por que no llena la tabla

El worker hace polling cada pocos segundos. Por eso esas rutas (ver `AUDIT_NOISY_PATHS`) solo se persisten en BD cuando fallan; el estado vivo del worker ya se guarda en **una sola fila** de `wpa_workers` (upsert). El detalle completo sigue en el `.log`.

## Crear la tabla

`DB_SYNCHRONIZE=false`, asi que ejecutar una vez `database/001_audit_logs.sql`.

## Consultas utiles

```sql
-- errores del ultimo dia por modulo
SELECT module, COUNT(*) FROM audit_logs
WHERE level IN ('warn','error') AND created_at > NOW() - INTERVAL 1 DAY GROUP BY module;
```
