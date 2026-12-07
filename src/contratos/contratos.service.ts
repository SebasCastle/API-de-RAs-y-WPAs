import { Injectable, Logger } from "@nestjs/common";
import { SyncRaDto } from "./dto/get-contrato.dto";

@Injectable()
export class ContratosService {
  private readonly logger = new Logger(ContratosService.name);

  // Base de datos temporal en memoria para mapear JobId -> WebhookUrl
  private jobsDatabase = new Map<string, string>();

  // Crea el trabajo y guarda a dónde enviar la respuesta final
  createJob(webhookUrl: string) {
    const newJobId = "JOB-" + Math.floor(Math.random() * 10000);

    if (webhookUrl) {
      this.jobsDatabase.set(newJobId, webhookUrl);
      this.logger.log(
        `Job ${newJobId} creado. Webhook guardado: ${webhookUrl}`,
      );
    }

    return {
      message: "Trabajo encolado correctamente",
      jobId: newJobId,
      status: "PENDING",
    };
  }

  // Recibe de BlueZone y dispara el Webhook
  async processSyncAndSendWebhook(jobId: string, payload: SyncRaDto) {
    this.logger.log(`BlueZone terminó el Job ID: ${jobId}`);

    const webhookUrl = this.jobsDatabase.get(jobId);

    if (webhookUrl) {
      this.logger.log(`Enviando resultados al webhook: ${webhookUrl}`);

      try {
        // Hacemos la petición POST al Webhook (ej. webhook.site o tu cliente real)
        await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jobId: jobId,
            finalStatus: payload.status,
            summary: payload.stats,
            data: payload.results,
          }),
        });
        this.logger.log("Webhook enviado con éxito.");

        // Limpiamos la memoria
        this.jobsDatabase.delete(jobId);
      } catch (error: any) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        this.logger.error(`Falló el envío al webhook: ${error.message}`);
      }
    } else {
      this.logger.warn(
        `No se encontró un Webhook para el Job ${jobId}. Solo guardando en BD.`,
      );
    }

    // Le respondemos a BlueZone para que cierre su proceso tranquilo
    return { success: true, message: "Datos recibidos por NestJS" };
  }
}
