import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, LessThan, Repository } from "typeorm";
import { AuditLog } from "./audit-log.entity";
import { loggingConfig } from "./logging.config";

const FLUSH_MS = 2000;
const MAX_BUFFER = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Escritura en lotes (no bloquea requests) y purga por retencion. */
@Injectable()
export class AuditLogService implements OnModuleInit, OnModuleDestroy {
  private buffer: Partial<AuditLog>[] = [];
  private flushTimer?: NodeJS.Timeout;
  private purgeTimer?: NodeJS.Timeout;
  private flushing = false;

  constructor(
    @InjectRepository(AuditLog) private readonly repo: Repository<AuditLog>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit() {
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_MS);
    this.flushTimer.unref();
    this.purgeTimer = setInterval(() => void this.purgeExpired(), DAY_MS);
    this.purgeTimer.unref();
    void this.purgeExpired();
  }

  async onModuleDestroy() {
    clearInterval(this.flushTimer);
    clearInterval(this.purgeTimer);
    await this.flush();
  }

  record(entry: Partial<AuditLog>) {
    this.buffer.push(entry);
    if (this.buffer.length >= MAX_BUFFER) void this.flush();
  }

  async flush() {
    if (this.flushing || !this.buffer.length) return;
    this.flushing = true;
    const batch = this.buffer.splice(0, this.buffer.length);
    try {
      await this.repo.insert(batch as any);
    } catch (e) {
      // Nunca usar Logger aqui (evita recursion); la copia ya esta en el .log
      console.error("[AuditLog] no se pudo persistir lote:", (e as Error).message);
    } finally {
      this.flushing = false;
    }
  }

  /** Borra audit_logs y wpa_worker_logs mas viejos que la retencion. */
  async purgeExpired() {
    const cutoff = new Date(Date.now() - loggingConfig.retentionDays() * DAY_MS);
    try {
      const res = await this.repo.delete({ createdAt: LessThan(cutoff) });
      const hasWorkerLogs = this.dataSource.hasMetadata("WpaWorkerLog");
      if (hasWorkerLogs) {
        await this.dataSource
          .createQueryBuilder()
          .delete()
          .from("wpa_worker_logs")
          .where("created_at < :cutoff", { cutoff })
          .execute();
      }
      if (res.affected)
        console.log(`[AuditLog] purgados ${res.affected} registros < ${cutoff.toISOString()}`);
    } catch (e) {
      console.error("[AuditLog] purga fallo:", (e as Error).message);
    }
  }

  find(params: { module?: string; level?: string; limit?: number }) {
    return this.repo.find({
      where: {
        ...(params.module ? { module: params.module as AuditLog["module"] } : {}),
        ...(params.level ? { level: params.level as AuditLog["level"] } : {}),
      },
      order: { createdAt: "DESC" },
      take: Math.min(params.limit ?? 100, 1000),
    });
  }
}
