import {
  applyDecorators,
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
  SetMetadata,
  UseInterceptors,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Observable, tap } from "rxjs";
import { AppLogger } from "./app-logger.service";
import { AuditModule } from "./audit-log.entity";

const AUDIT_MODULE_KEY = "audit:module";
const SENSITIVE = /pass|secret|token|authorization|cookie|key|credential/i;
const MAX_FIELD = 2000;

/** Marca un controller para auditar cada request en .log y BD. */
export const Audited = (module: AuditModule) =>
  applyDecorators(
    SetMetadata(AUDIT_MODULE_KEY, module),
    UseInterceptors(AuditInterceptor),
  );

function sanitize(value: unknown, depth = 0): unknown {
  if (value == null || depth > 4) return value;
  if (typeof value === "string")
    return value.length > MAX_FIELD ? value.slice(0, MAX_FIELD) + "…[truncado]" : value;
  if (Array.isArray(value))
    return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = SENSITIVE.test(k) ? "***" : sanitize(v, depth + 1);
    return out;
  }
  return value;
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly logger: AppLogger,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== "http") return next.handle();
    const module = this.reflector.get<AuditModule>(AUDIT_MODULE_KEY, ctx.getClass());
    const req = ctx.switchToHttp().getRequest();
    const res = ctx.switchToHttp().getResponse();
    const started = Date.now();
    const path: string = req.originalUrl || req.url;

    const emit = (status: number, error?: unknown) => {
      const durationMs = Date.now() - started;
      const level = status >= 500 ? "error" : status >= 400 ? "warn" : "log";
      const line = `${req.method} ${path} -> ${status} (${durationMs}ms)${
        error ? ` ${(error as Error).message}` : ""
      }`;
      this.logger.http(level, line, {
        module,
        context: ctx.getClass().name,
        method: req.method,
        path: path.slice(0, 512),
        statusCode: status,
        durationMs,
        ip: req.ip,
        metadata: {
          handler: ctx.getHandler().name,
          params: sanitize(req.params),
          query: sanitize(req.query),
          body: sanitize(req.body),
          file: req.file ? { name: req.file.originalname, size: req.file.size } : undefined,
          error: error ? (error as Error).message : undefined,
        },
      });
    };

    return next.handle().pipe(
      tap({
        next: () => emit(res.statusCode),
        error: (err) =>
          emit(err instanceof HttpException ? err.getStatus() : 500, err),
      }),
    );
  }
}
