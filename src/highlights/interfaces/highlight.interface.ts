import { Document, Types } from 'mongoose';

export interface ProviderUrl {
  readonly provider: string;
  readonly url: string;
  readonly meta?: Record<string, any>;
}

export type TranscriptionStatus = 'queued' | 'processing' | 'completed' | 'error';

export interface Highlight extends Document {
  readonly name: string;
  readonly organizationId: Types.ObjectId;
  readonly eventId: Types.ObjectId;
  readonly description: string;
  readonly imageUrl: string;
  readonly vimeoUrl: string;
  readonly transcription: string;
  readonly providerUrls?: ProviderUrl[];
  // Transcripción automática (AssemblyAI)
  readonly transcriptionJobId?: string | null;
  readonly transcriptionStatus?: TranscriptionStatus | null;
  readonly transcriptionError?: string | null;
  readonly transcriptionRequestedAt?: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  // Resueltos en tiempo de lectura (findOne): no se persisten en la coleccion.
  videoUrl?: string | null;
  videoProvider?: string | null;
}
