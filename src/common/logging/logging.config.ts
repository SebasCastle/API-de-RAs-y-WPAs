import { join } from "path";

const DEFAULT_NOISY_PATHS =
  "worker/heartbeat,worker/jobs/pending,worker/jobs/next,worker/status";

export const loggingConfig = {
  dir: () => process.env.LOG_DIR || join(process.cwd(), "logs"),
  retentionDays: () => {
    const n = Number(process.env.LOG_RETENTION_DAYS);
    return Number.isFinite(n) && n > 0 ? n : 60;
  },
  /**
   * Rutas "ruidosas" (polling del worker). Siempre van al .log, pero en BD solo
   * se guardan si fallan (status >= 400). Configurable con AUDIT_NOISY_PATHS
   * (lista separada por comas, coincidencia por substring). Poner "none" para
   * guardar todo en BD.
   */
  noisyPaths: () => {
    const raw = process.env.AUDIT_NOISY_PATHS;
    if (raw?.trim().toLowerCase() === "none") return [];
    const list = (raw?.trim() ? raw : DEFAULT_NOISY_PATHS)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return list;
  },
};

const MODULE_PATTERNS: Array<[RegExp, "wand" | "wpas" | "contratos"]> = [
  [/contrato/i, "contratos"],
  [/wpa|worker|aws|reservation/i, "wpas"],
  [/wand|auth|session|rental|password|credential/i, "wand"],
];

/** Deduce el modulo de negocio a partir del contexto del logger. */
export function moduleFromContext(
  context?: string,
): "wand" | "wpas" | "contratos" | undefined {
  if (!context) return undefined;
  for (const [re, mod] of MODULE_PATTERNS) if (re.test(context)) return mod;
  return undefined;
}
