import { IsArray, IsMongoId, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { Types } from 'mongoose';
import { ProviderUrl } from '../interfaces/highlight.interface';

export class CreateHighlightDto {
  @IsString()
  @IsNotEmpty()
  readonly name: string;

  @IsMongoId()
  @IsNotEmpty()
  readonly organizationId: Types.ObjectId;

  @IsMongoId()
  @IsNotEmpty()
  readonly eventId: Types.ObjectId;

  @IsString()
  @IsNotEmpty()
  readonly description: string;

  @IsString()
  @IsNotEmpty()
  readonly imageUrl: string;

  @IsString()
  @IsNotEmpty()
  readonly vimeoUrl: string;

  // Opcional: puede generarse automáticamente con
  // POST /highlights/:id/transcription después de crear la memoria.
  @IsOptional()
  @IsString()
  readonly transcription?: string;

  @IsOptional()
  @IsArray()
  readonly providerUrls?: ProviderUrl[];
}
