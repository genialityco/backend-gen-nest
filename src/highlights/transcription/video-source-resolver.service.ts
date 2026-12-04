import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { ProviderUrl } from '../interfaces/highlight.interface';

const REQUEST_TIMEOUT_MS = 15000;
// La resolución más baja basta para el audio y es la más liviana de descargar.
const BUNNY_RESOLUTION_PREFERENCE = ['240p', '360p', '480p', '720p', '1080p'];
// HLS (.m3u8) no se incluye: AssemblyAI necesita un archivo, no un stream.
const DIRECT_MEDIA_REGEX = /\.(mp4|m4a|mp3|wav|webm|mov)(\?|#|$)/i;
const BUNNY_EMBED_REGEX =
  /mediadelivery\.net\/(?:embed|play)\/(\d+)\/([0-9a-f]{8}-[0-9a-f-]{27})/i;
const BUNNY_CDN_REGEX =
  /^https?:\/\/([a-z0-9-]+\.b-cdn\.net)\/([0-9a-f]{8}-[0-9a-f-]{27})(?:\/|$)/i;

type VideoSource =
  | { type: 'vimeo'; videoId: string }
  | { type: 'bunny'; videoId: string; libraryId?: string; hostname?: string }
  | { type: 'direct'; url: string };

interface HighlightVideoSource {
  vimeoUrl?: string;
  providerUrls?: ProviderUrl[];
  organizationId?: any;
}

/**
 * Resuelve el video de un highlight a una URL pública y descargable para
 * pasarla como audio_url a AssemblyAI. Basado en VimeoResolverService y
 * BunnyResolverService de geniality-renewed-backend.
 *
 * Se prueba primero el video del campo "Video URL" (vimeoUrl, que puede ser
 * Vimeo o Bunny) y luego las entradas de providerUrls; si una falla se pasa
 * a la siguiente.
 */
@Injectable()
export class VideoSourceResolverService {
  private readonly logger = new Logger(VideoSourceResolverService.name);

  async resolveAudioUrl(highlight: HighlightVideoSource): Promise<string> {
    const organizationId = highlight.organizationId?.toString();
    const sources = this.collectSources(highlight);
    if (!sources.length) {
      throw new BadRequestException(
        'La memoria no tiene un video de Vimeo, Bunny o un archivo de media directo',
      );
    }

    const errors: string[] = [];
    for (const source of sources) {
      try {
        if (source.type === 'vimeo') {
          return await this.resolveVimeo(source.videoId, organizationId);
        }
        if (source.type === 'bunny') {
          return await this.resolveBunny(source);
        }
        return source.url;
      } catch (e: any) {
        errors.push(e.message);
      }
    }

    throw new BadRequestException(
      `No se pudo obtener una URL descargable del video: ${errors.join(' | ')}`,
    );
  }

  private collectSources(highlight: HighlightVideoSource): VideoSource[] {
    const sources: VideoSource[] = [];
    const seen = new Set<string>();
    const add = (source: VideoSource | null) => {
      if (!source) return;
      const key =
        source.type === 'direct' ? source.url : `${source.type}:${source.videoId}`;
      if (seen.has(key)) return;
      seen.add(key);
      sources.push(source);
    };

    add(this.classify(highlight.vimeoUrl));
    for (const entry of highlight.providerUrls || []) {
      add(this.classify(entry.url, entry));
    }
    return sources;
  }

  private classify(url: string | undefined, entry?: ProviderUrl): VideoSource | null {
    const meta = entry?.meta || {};

    if (entry?.provider === 'bunny' && meta.video_id) {
      return {
        type: 'bunny',
        videoId: String(meta.video_id),
        libraryId: meta.library_id ? String(meta.library_id) : undefined,
      };
    }
    if (!url) return null;

    const embed = url.match(BUNNY_EMBED_REGEX);
    if (embed) return { type: 'bunny', libraryId: embed[1], videoId: embed[2] };

    const cdn = url.match(BUNNY_CDN_REGEX);
    if (cdn) return { type: 'bunny', hostname: cdn[1], videoId: cdn[2] };

    if (/vimeo\.com/i.test(url)) {
      const videoId = meta.video_id ? String(meta.video_id) : this.extractVimeoId(url);
      return videoId ? { type: 'vimeo', videoId } : null;
    }

    if (DIRECT_MEDIA_REGEX.test(url)) return { type: 'direct', url };
    return null;
  }

  // ---------- Vimeo ----------

  /**
   * Soporta:
   * - https://vimeo.com/123456789
   * - https://vimeo.com/123456789/abcdef (unlisted)
   * - https://player.vimeo.com/video/123456789?h=abcdef
   */
  private extractVimeoId(url: string): string | null {
    const clean = url.split('?')[0];
    const match =
      clean.match(/player\.vimeo\.com\/video\/(\d+)/) ||
      clean.match(/vimeo\.com\/(?:video\/)?(\d+)/);
    return match ? match[1] : null;
  }

  /**
   * Token de Vimeo con scope "Video Files" de la cuenta dueña del video.
   * VIMEO_ACCESS_TOKENS: JSON { "<organizationId>": "<token>" } (igual que en
   * geniality-renewed-backend). VIMEO_ACCESS_TOKEN: token único por defecto.
   */
  private getVimeoToken(organizationId: string | undefined): string {
    const raw = process.env.VIMEO_ACCESS_TOKENS;
    if (raw) {
      let map: Record<string, string>;
      try {
        map = JSON.parse(raw);
      } catch {
        throw new BadRequestException('VIMEO_ACCESS_TOKENS no es un JSON válido');
      }
      if (organizationId && map[organizationId]) return map[organizationId];
    }
    if (process.env.VIMEO_ACCESS_TOKEN) return process.env.VIMEO_ACCESS_TOKEN;
    throw new BadRequestException(
      `Vimeo: no hay token para la organización "${organizationId}". Configura VIMEO_ACCESS_TOKEN o VIMEO_ACCESS_TOKENS.`,
    );
  }

  /**
   * Los links que devuelve Vimeo son temporales (expiran en unas horas): se
   * usan enseguida para enviarlos a AssemblyAI, no se guardan.
   */
  private async resolveVimeo(
    videoId: string,
    organizationId: string | undefined,
  ): Promise<string> {
    const token = this.getVimeoToken(organizationId);

    let data: any;
    try {
      const response = await axios.get(`https://api.vimeo.com/videos/${videoId}`, {
        params: { fields: 'play,files,user.name' },
        headers: { Authorization: `Bearer ${token}` },
        timeout: REQUEST_TIMEOUT_MS,
      });
      data = response.data;
    } catch (error: any) {
      this.logger.error(
        `Error consultando video de Vimeo ${videoId}: [${error.response?.status}] ${JSON.stringify(error.response?.data) || error.message}`,
      );
      throw new BadRequestException(
        `Vimeo ${videoId}: ${error.response?.data?.error || error.message}`,
      );
    }

    const progressive =
      data?.play?.progressive ||
      data?.files?.filter((f: any) => f.type === 'video/mp4') ||
      [];
    if (Array.isArray(progressive) && progressive.length > 0) {
      const lowest = progressive.reduce((prev: any, cur: any) =>
        (cur.height ?? Infinity) < (prev.height ?? Infinity) ? cur : prev,
      );
      if (lowest?.link) {
        this.logger.log(`✅ Vimeo ${videoId} resuelto (${lowest.height}p)`);
        return lowest.link;
      }
    }

    if (data?.play?.hls?.link) {
      this.logger.log(`✅ Vimeo ${videoId} resuelto (HLS)`);
      return data.play.hls.link;
    }

    throw new BadRequestException(
      `Vimeo ${videoId} no tiene archivos disponibles. Vimeo solo los entrega al dueño del video (cuenta "${data?.user?.name ?? 'desconocida'}"): verifica que el token sea de esa cuenta y tenga el scope "Video Files".`,
    );
  }

  // ---------- Bunny ----------

  /**
   * Bunny Stream sirve los MP4 de cada video en
   * https://<pull zone>.b-cdn.net/<videoId>/play_<res>.mp4 cuando la librería
   * tiene "MP4 fallback" activo. No requiere API key: el hostname del pull
   * zone se toma de BUNNY_PULL_ZONE_HOSTNAMES ({"<libraryId>": "<hostname>"})
   * o se descubre desde la página pública del embed, y se prueba cada
   * resolución hasta encontrar una que responda.
   */
  private async resolveBunny(source: {
    videoId: string;
    libraryId?: string;
    hostname?: string;
  }): Promise<string> {
    const { videoId, libraryId } = source;
    const hostname =
      source.hostname ||
      (libraryId && this.getConfiguredBunnyHostname(libraryId)) ||
      (libraryId && (await this.discoverBunnyHostname(libraryId, videoId)));

    if (!hostname) {
      throw new BadRequestException(
        `Bunny ${videoId}: el reproductor público de Bunny no carga este video${libraryId ? ` (librería ${libraryId})` : ''}; puede que haya sido eliminado o no sea público. Si existe, agrega el hostname del CDN de la librería a BUNNY_PULL_ZONE_HOSTNAMES.`,
      );
    }

    for (const resolution of BUNNY_RESOLUTION_PREFERENCE) {
      const url = `https://${hostname}/${videoId}/play_${resolution}.mp4`;
      if (await this.isDownloadable(url)) {
        this.logger.log(`✅ Bunny ${videoId} resuelto (${resolution}): ${url}`);
        return url;
      }
    }

    throw new BadRequestException(
      `Bunny ${videoId}: no hay MP4 descargable en ${hostname}. Verifica que la librería tenga "MP4 fallback" activo, que el video haya terminado de procesarse y que el pull zone no exija token.`,
    );
  }

  private getConfiguredBunnyHostname(libraryId: string): string | undefined {
    const raw = process.env.BUNNY_PULL_ZONE_HOSTNAMES;
    if (!raw) return undefined;
    try {
      return JSON.parse(raw)[libraryId];
    } catch {
      this.logger.warn('BUNNY_PULL_ZONE_HOSTNAMES no es un JSON válido; se ignora');
      return undefined;
    }
  }

  /** Lee el hostname *.b-cdn.net desde la página pública del reproductor. */
  private async discoverBunnyHostname(
    libraryId: string,
    videoId: string,
  ): Promise<string | undefined> {
    try {
      const { data } = await axios.get<string>(
        `https://iframe.mediadelivery.net/embed/${libraryId}/${videoId}`,
        {
          timeout: REQUEST_TIMEOUT_MS,
          responseType: 'text',
          headers: { 'User-Agent': 'Mozilla/5.0' },
        },
      );
      const escapedId = videoId.replace(/[-]/g, '\\-');
      const match = String(data).match(
        new RegExp(`https?:\\/\\/([a-z0-9-]+\\.b-cdn\\.net)\\/${escapedId}\\/`, 'i'),
      );
      return match?.[1];
    } catch (error: any) {
      this.logger.warn(
        `No se pudo leer el embed de Bunny ${libraryId}/${videoId}: [${error.response?.status}] ${error.message}`,
      );
      return undefined;
    }
  }

  /** GET acotado (primer KB) para confirmar que el archivo existe y es público. */
  private async isDownloadable(url: string): Promise<boolean> {
    try {
      const response = await axios.get(url, {
        timeout: REQUEST_TIMEOUT_MS,
        responseType: 'stream',
        headers: { Range: 'bytes=0-1023' },
        validateStatus: () => true,
      });
      (response.data as any)?.destroy?.();
      const contentType = String(response.headers['content-type'] || '');
      return response.status < 400 && !contentType.includes('text/html');
    } catch {
      return false;
    }
  }
}
