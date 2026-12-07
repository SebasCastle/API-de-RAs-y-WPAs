import { Controller, Post, Body, Param } from "@nestjs/common";
import { ContratosService } from "./contratos.service";
import { Audited } from "../common/logging";
import { SyncRaDto } from "./dto/get-contrato.dto";

@Audited("contratos")
@Controller("contratos")
export class ContratosController {
  constructor(private readonly contratosService: ContratosService) {}

  // 1. POSTMAN LLAMA AQUÍ PARA INICIAR EL TRABAJO
  @Post("start")
  startJob(@Body("webhookUrl") webhookUrl: string) {
    return this.contratosService.createJob(webhookUrl);
  }

  // 2. BLUEZONE LLAMA AQUÍ CUANDO TERMINA
  @Post(":jobId/sync")
  syncJobResults(@Param("jobId") jobId: string, @Body() payload: SyncRaDto) {
    return this.contratosService.processSyncAndSendWebhook(jobId, payload);
  }
}
