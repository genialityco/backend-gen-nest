import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model } from 'mongoose';
import {
  Highlight,
  TranscriptionStatus,
} from '../interfaces/highlight.interface';
import { AssemblyAiService } from './assemblyai.service';
import { VideoSourceResolverService } from './video-source-resolver.service';
import { sentencesToVtt } from './vtt.util';

const PENDING_STATUSES: TranscriptionStatus[] = ['queued', 'processing'];
// Un job que sigue pendiente tras este tiempo se marca como error para que
// el cron deje de consultarlo y el CMS permita reintentar.
const JOB_TIMEOUT_MS = 6 * 60 * 60 * 1000;

export interface HighlightTranscriptionState {
  status: TranscriptionStatus | null;
  jobId: string | null;
  error: string | null;
  requestedAt: Date | null;
  transcription?: string;
}

/**
 * Transcripción automática de memorias (highlights) con AssemblyAI, mismo
 * flujo que generate-transcript de geniality-renewed-backend. En lugar de un
 * setInterval en memoria por job, el estado vive en el documento
 * (transcriptionStatus/transcriptionJobId) y un cron finaliza los pendientes,
 * así un reinicio/deploy del servidor no deja jobs huérfanos.
 */
@Injectable()
export class HighlightTranscriptionService {
  private readonly logger = new Logger(HighlightTranscriptionService.name);
  private polling = false;

  constructor(
    @InjectModel('Highlight') private highlightModel: Model<Highlight>,
    private readonly assemblyAiService: AssemblyAiService,
    private readonly videoSourceResolver: VideoSourceResolverService,
  ) {}

  /** Resuelve el video, lo envía a AssemblyAI y deja el job pendiente. */
  async start(highlightId: string): Promise<HighlightTranscriptionState> {
    const highlight = await this.findHighlight(highlightId);

    if (
      highlight.transcriptionJobId &&
      PENDING_STATUSES.includes(highlight.transcriptionStatus)
    ) {
      // Ya hay un job en curso: no se paga otro.
      return this.toState(highlight);
    }

    const audioUrl = await this.videoSourceResolver.resolveAudioUrl(highlight);
    const jobId = await this.assemblyAiService.submitTranscription(audioUrl);

    const updated = await this.highlightModel.findByIdAndUpdate(
      highlightId,
      {
        transcriptionJobId: jobId,
        transcriptionStatus: 'queued',
        transcriptionError: null,
        transcriptionRequestedAt: new Date(),
      },
      { new: true },
    );
    this.logger.log(`📝 Highlight ${highlightId}: transcript ${jobId} en cola`);
    return this.toState(updated);
  }

  /** Estado actual; si está pendiente, consulta AssemblyAI en el momento. */
  async getStatus(highlightId: string): Promise<HighlightTranscriptionState> {
    let highlight = await this.findHighlight(highlightId);
    if (
      highlight.transcriptionJobId &&
      PENDING_STATUSES.includes(highlight.transcriptionStatus)
    ) {
      highlight = (await this.checkJob(highlight)) || highlight;
    }
    return this.toState(highlight);
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async pollPendingTranscriptions(): Promise<void> {
    if (this.polling || !process.env.ASSEMBLYAI_API_KEY) return;
    this.polling = true;
    try {
      const pending = await this.highlightModel
        .find({
          transcriptionStatus: { $in: PENDING_STATUSES },
          transcriptionJobId: { $ne: null },
        })
        .exec();
      for (const highlight of pending) {
        await this.checkJob(highlight);
      }
    } catch (error: any) {
      this.logger.error(`Error en el polling de transcripciones: ${error.message}`);
    } finally {
      this.polling = false;
    }
  }

  /**
   * Consulta el job en AssemblyAI y actualiza el highlight. Los updates se
   * condicionan al jobId para no pisar un job más nuevo si se regeneró.
   */
  private async checkJob(highlight: Highlight): Promise<Highlight | null> {
    const jobId = highlight.transcriptionJobId;
    const filter = { _id: highlight._id, transcriptionJobId: jobId };

    try {
      const result = await this.assemblyAiService.getTranscriptionResult(jobId);

      if (result.status === 'completed') {
        const sentences = await this.assemblyAiService.getSentences(jobId);
        const transcription = sentences.length
          ? sentencesToVtt(sentences)
          : result.text || '';
        this.logger.log(
          `✅ Highlight ${highlight._id}: transcript ${jobId} completo (${sentences.length} oraciones)`,
        );
        return this.highlightModel.findOneAndUpdate(
          filter,
          {
            transcription,
            transcriptionStatus: 'completed',
            transcriptionError: null,
          },
          { new: true },
        );
      }

      if (result.status === 'error') {
        this.logger.error(
          `❌ Highlight ${highlight._id}: transcript ${jobId} falló: ${result.error}`,
        );
        return this.highlightModel.findOneAndUpdate(
          filter,
          {
            transcriptionStatus: 'error',
            transcriptionError: result.error || 'Error de AssemblyAI',
          },
          { new: true },
        );
      }

      const requestedAt = highlight.transcriptionRequestedAt?.getTime() ?? 0;
      if (requestedAt && Date.now() - requestedAt > JOB_TIMEOUT_MS) {
        return this.highlightModel.findOneAndUpdate(
          filter,
          {
            transcriptionStatus: 'error',
            transcriptionError: 'La transcripción tardó demasiado; vuelve a intentarlo',
          },
          { new: true },
        );
      }

      if (result.status !== highlight.transcriptionStatus) {
        return this.highlightModel.findOneAndUpdate(
          filter,
          { transcriptionStatus: result.status },
          { new: true },
        );
      }
      return highlight;
    } catch (error: any) {
      // Error de red/HTTP consultando AssemblyAI: se reintenta en el próximo ciclo.
      this.logger.error(
        `Error consultando transcript ${jobId}: [${error.response?.status}] ${error.response?.data?.error || error.message}`,
      );
      return null;
    }
  }

  private async findHighlight(id: string): Promise<Highlight> {
    let highlight: Highlight | null;
    try {
      highlight = await this.highlightModel.findById(id).exec();
    } catch {
      throw new BadRequestException(`Id de highlight inválido: ${id}`);
    }
    if (!highlight) throw new NotFoundException('Highlight no encontrado');
    return highlight;
  }

  private toState(highlight: Highlight | null): HighlightTranscriptionState {
    const state: HighlightTranscriptionState = {
      status: highlight?.transcriptionStatus ?? null,
      jobId: highlight?.transcriptionJobId ?? null,
      error: highlight?.transcriptionError ?? null,
      requestedAt: highlight?.transcriptionRequestedAt ?? null,
    };
    if (highlight?.transcriptionStatus === 'completed') {
      state.transcription = highlight.transcription;
    }
    return state;
  }
}
