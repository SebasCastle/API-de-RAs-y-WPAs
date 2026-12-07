import { Global, Module, OnModuleInit } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AppLogger } from "./app-logger.service";
import { AuditInterceptor } from "./audit.interceptor";
import { AuditLog } from "./audit-log.entity";
import { AuditLogService } from "./audit-log.service";

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog])],
  providers: [AppLogger, AuditLogService, AuditInterceptor],
  exports: [AppLogger, AuditLogService],
})
export class LoggingModule implements OnModuleInit {
  constructor(
    private readonly logger: AppLogger,
    private readonly audit: AuditLogService,
  ) {}
  onModuleInit() {
    this.logger.attachAudit(this.audit);
  }
}
