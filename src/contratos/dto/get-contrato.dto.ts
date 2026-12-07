import {
  IsString,
  IsNumber,
  IsArray,
  ValidateNested,
  IsOptional,
} from "class-validator";
import { Type } from "class-transformer";

class StatsDto {
  @IsNumber() total: number;
  @IsNumber() correctos: number;
  @IsNumber() noEncontrados: number;
  @IsNumber() errores: number;
}

class RaDto {
  @IsOptional() @IsString() ra?: string;
  @IsOptional() @IsString() fecha?: string;
  @IsOptional() @IsString() total?: string;
  @IsString() status: string;
  @IsOptional() @IsString() error?: string;
  // Campos legacy por si mantienes lógica anterior
  @IsOptional() @IsString() reservacion?: string;
  @IsOptional() @IsString() wpa?: string;
}

export class SyncRaDto {
  @IsString() status: string;
  @IsNumber() errorCode: number;
  @IsString() message: string;

  @ValidateNested()
  @Type(() => StatsDto)
  stats: StatsDto;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RaDto)
  results: RaDto[];
}
