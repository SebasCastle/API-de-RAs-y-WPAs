-- Tabla de auditoria (DB_SYNCHRONIZE=false => crear manualmente).
CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  module      VARCHAR(32)  NOT NULL,
  kind        VARCHAR(8)   NOT NULL DEFAULT 'APP',
  level       VARCHAR(8)   NOT NULL DEFAULT 'log',
  context     VARCHAR(128) NULL,
  message     TEXT         NOT NULL,
  method      VARCHAR(8)   NULL,
  path        VARCHAR(512) NULL,
  status_code SMALLINT     NULL,
  duration_ms INT          NULL,
  ip          VARCHAR(64)  NULL,
  metadata    JSON         NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX IDX_audit_module (module),
  INDEX IDX_audit_level (level),
  INDEX IDX_audit_created (created_at),
  INDEX idx_audit_module_created (module, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
