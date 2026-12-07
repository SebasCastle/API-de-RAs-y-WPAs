import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

export type AuditModule = "wand" | "wpas" | "contratos";
export type AuditLevel = "debug" | "log" | "warn" | "error";
export type AuditKind = "HTTP" | "APP";

/** Registro persistente de auditoria (retencion configurable, 60 dias por defecto). */
@Entity("audit_logs")
@Index("idx_audit_module_created", ["module", "createdAt"])
export class AuditLog {
  @PrimaryGeneratedColumn({ type: "bigint" })
  id!: string;

  @Index()
  @Column({ type: "varchar", length: 32 })
  module!: AuditModule;

  @Column({ type: "varchar", length: 8, default: "APP" })
  kind!: AuditKind;

  @Index()
  @Column({ type: "varchar", length: 8, default: "log" })
  level!: AuditLevel;

  /** Clase/contexto de Nest que emitio el log (ej. WpasService). */
  @Column({ type: "varchar", length: 128, nullable: true })
  context?: string | null;

  @Column({ type: "text" })
  message!: string;

  @Column({ type: "varchar", length: 8, nullable: true })
  method?: string | null;

  @Column({ type: "varchar", length: 512, nullable: true })
  path?: string | null;

  @Column({ name: "status_code", type: "smallint", nullable: true })
  statusCode?: number | null;

  @Column({ name: "duration_ms", type: "int", nullable: true })
  durationMs?: number | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  ip?: string | null;

  @Column({ type: "json", nullable: true })
  metadata?: Record<string, unknown> | null;

  @Index()
  @CreateDateColumn({ name: "created_at", type: "datetime", precision: 3 })
  createdAt!: Date;
}
