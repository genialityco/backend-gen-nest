import { IsArray, IsString } from 'class-validator';
import { Schema } from 'mongoose';

export const HighlightSchema = new Schema(
  {
    name: { type: String, required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    description: { type: String, required: true },
    imageUrl: { type: String, required: true },
    vimeoUrl: { type: String, required: true },
    // Opcional: al crear una memoria con transcripción automática queda
    // vacía hasta que AssemblyAI termina (ver HighlightTranscriptionService).
    transcription: { type: String, required: false, default: '' },
    transcriptionJobId: { type: String, required: false, default: null },
    transcriptionStatus: {
      type: String,
      enum: ['queued', 'processing', 'completed', 'error', null],
      required: false,
      default: null,
    },
    transcriptionError: { type: String, required: false, default: null },
    transcriptionRequestedAt: { type: Date, required: false, default: null },
    providerUrls: {
      type: [
        {
          provider: { type: String, required: true },
          url: { type: String, required: true },
          meta: { type: Schema.Types.Mixed, required: false },
          _id: false,
        },
      ],
      required: false,
      default: undefined,
    },
  },
  { timestamps: true },
);
export class EventExistsDto {
  @IsArray()
  @IsString({ each: true })
  eventId: string[];
}
