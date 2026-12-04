import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

export type AssemblyAiStatus = 'queued' | 'processing' | 'completed' | 'error';

export interface AssemblyAiTranscriptResult {
  id: string;
  status: AssemblyAiStatus;
  text?: string;
  error?: string;
}

export interface AssemblyAiSentence {
  text: string;
  start: number; // ms
  end: number; // ms
}

const ASSEMBLYAI_BASE_URL = 'https://api.assemblyai.com/v2';
const REQUEST_TIMEOUT_MS = 30000;

// Copiado de geniality-renewed-backend (src/activities/assemblyai.service.ts),
// usando axios directo en lugar de @nestjs/axios (no es dependencia aqui).
@Injectable()
export class AssemblyAiService {
  private readonly logger = new Logger(AssemblyAiService.name);

  private get authHeader() {
    const apiKey = process.env.ASSEMBLYAI_API_KEY;
    if (!apiKey) {
      throw new BadRequestException(
        'ASSEMBLYAI_API_KEY no está configurada en el entorno',
      );
    }
    return { authorization: apiKey };
  }

  /**
   * Envía un audio/video público a AssemblyAI para transcripción.
   * Retorna el id del transcript, usado luego para hacer polling.
   */
  async submitTranscription(audioUrl: string): Promise<string> {
    try {
      const { data } = await axios.post(
        `${ASSEMBLYAI_BASE_URL}/transcript`,
        {
          audio_url: audioUrl,
          speech_models: ['universal-3-5-pro'],
          language_code: 'es',
        },
        { headers: this.authHeader, timeout: REQUEST_TIMEOUT_MS },
      );

      if (!data?.id) {
        throw new Error(
          `AssemblyAI no devolvió un id de transcript. Respuesta: ${JSON.stringify(data)}`,
        );
      }

      this.logger.log(`✅ Transcript enviado a AssemblyAI: ${data.id}`);
      return data.id;
    } catch (error: any) {
      if (error instanceof BadRequestException) throw error;
      const detail = error.response?.data?.error || error.message;
      this.logger.error(`Error al enviar transcript a AssemblyAI: ${detail}`);
      throw new BadRequestException(
        `No se pudo enviar el video a AssemblyAI: ${detail || 'error desconocido'}`,
      );
    }
  }

  /** Consulta el estado/resultado de un transcript. */
  async getTranscriptionResult(
    transcriptId: string,
  ): Promise<AssemblyAiTranscriptResult> {
    const { data } = await axios.get(
      `${ASSEMBLYAI_BASE_URL}/transcript/${transcriptId}`,
      { headers: this.authHeader, timeout: REQUEST_TIMEOUT_MS },
    );
    return data;
  }

  /**
   * Transcript segmentado por oración (con timestamps en ms). Solo válido
   * una vez que el transcript está "completed".
   */
  async getSentences(transcriptId: string): Promise<AssemblyAiSentence[]> {
    const { data } = await axios.get(
      `${ASSEMBLYAI_BASE_URL}/transcript/${transcriptId}/sentences`,
      { headers: this.authHeader, timeout: REQUEST_TIMEOUT_MS },
    );
    return data?.sentences || [];
  }
}
