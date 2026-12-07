import {
  ConsoleLogger,
  Injectable,
  LogLevel,
  OnApplicationShutdown,
} from "@nestjs/common";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  WriteStream,
} from "fs";
import { join } from "path";
import { AuditLogService } from "./audit-log.service";
import { loggingConfig, moduleFromContext } from "./logging.config";
import { AuditLevel } from "./audit-log.entity";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Logger global de Nest: consola + archivos diarios (logs/app-YYYY-MM-DD.log y
 * logs/error-YYYY-MM-DD.log) + BD para los modulos wand/wpas/contratos.
 */
@Injectable()
export class AppLogger extends ConsoleLogger implements OnApplicationShutdown {
  private streams = new Map<string, { day: string; stream: WriteStream }>();
  private audit?: AuditLogService;
  private cleanupTimer?: NodeJS.Timeout;

  constructor() {
    super();
    mkdirSync(loggingConfig.dir(), { recursive: true });
    this.cleanOldFiles();
    this.cleanupTimer = setInterval(() => this.cleanOldFiles(), DAY_MS);
    this.cleanupTimer.unref();
  }

  /** Se conecta cuando LoggingModule ya esta listo (antes solo consola + archivo). */
  attachAudit(audit: AuditLogService) {
    this.audit = audit;
  }

  log(message: any, ...rest: any[]) {
    super.log(message, ...rest);
    this.write("log", message, rest);
  }
  error(message: any, ...rest: any[]) {
    super.error(message, ...rest);
    this.write("error", message, rest);
  }
  warn(message: any, ...rest: any[]) {
    super.warn(message, ...rest);
    this.write("warn", message, rest);
  }
  debug(message: any, ...rest: any[]) {
    super.debug(message, ...rest);
    this.write("debug", message, rest);
  }
  verbose(message: any, ...rest: any[]) {
    super.verbose(message, ...rest);
    this.write("debug", message, rest);
  }
  fatal(message: any, ...rest: any[]) {
    super.fatal(message, ...rest);
    this.write("error", message, rest);
  }
  setLogLevels(levels: LogLevel[]) {
    super.setLogLevels(levels);
  }

  /**
   * Registro directo de un request HTTP (usado por AuditInterceptor).
   * Siempre escribe en el .log; en BD omite polling exitoso (ver AUDIT_NOISY_PATHS).
   */
  http(
    level: AuditLevel,
    line: string,
    entry: Parameters<AuditLogService["record"]>[0] & { path?: string | null },
  ) {
    const fileLine = this.format(level, "HTTP", line);
    this.append("app", fileLine);
    if (level === "error" || level === "warn") this.append("error", fileLine);
    // Polling ruidoso (heartbeat, jobs/pending...): a BD solo si falla.
    const noisy = loggingConfig
      .noisyPaths()
      .some((p) => entry.path?.includes(p));
    const failed = (entry.statusCode ?? 0) >= 400;
    if (this.audit && (!noisy || failed))
      this.audit.record({ ...entry, kind: "HTTP", level, message: line });
  }

  private write(level: AuditLevel, message: any, rest: any[]) {
    // Nest pasa el contexto como ultimo argumento string; errores traen stack antes.
    const context =
      rest.length && typeof rest[rest.length - 1] === "string"
        ? (rest[rest.length - 1] as string)
        : undefined;
    const extras = context ? rest.slice(0, -1) : rest;
    const text =
      this.stringify(message) +
      (extras.length ? " " + extras.map((e) => this.stringify(e)).join(" ") : "");
    const line = this.format(level, context, text);
    this.append("app", line);
    if (level === "error" || level === "warn") this.append("error", line);

    const mod = moduleFromContext(context);
    if (mod && this.audit && context !== "HTTP")
      this.audit.record({ module: mod, kind: "APP", level, context, message: text });
  }

  private format(level: string, context: string | undefined, text: string) {
    return `${new Date().toISOString()} [${level.toUpperCase()}] [${context ?? "App"}] ${text.replace(/\r?\n/g, "\n  ")}\n`;
  }

  private stringify(v: unknown) {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.stack || v.message;
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }

  private append(prefix: "app" | "error", line: string) {
    const day = new Date().toISOString().slice(0, 10);
    let entry = this.streams.get(prefix);
    if (!entry || entry.day !== day) {
      entry?.stream.end();
      entry = {
        day,
        stream: createWriteStream(join(loggingConfig.dir(), `${prefix}-${day}.log`), {
          flags: "a",
        }),
      };
      entry.stream.on("error", (e) => console.error("[AppLogger]", e.message));
      this.streams.set(prefix, entry);
    }
    entry.stream.write(line);
  }

  private cleanOldFiles() {
    const dir = loggingConfig.dir();
    if (!existsSync(dir)) return;
    const cutoff = Date.now() - loggingConfig.retentionDays() * DAY_MS;
    for (const f of readdirSync(dir)) {
      if (!/^(app|error)-\d{4}-\d{2}-\d{2}\.log$/.test(f)) continue;
      const p = join(dir, f);
      try {
        if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
      } catch {
        /* archivo en uso: se reintenta en la siguiente pasada */
      }
    }
  }

  onApplicationShutdown() {
    clearInterval(this.cleanupTimer);
    for (const { stream } of this.streams.values()) stream.end();
  }
}
