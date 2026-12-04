import { AssemblyAiSentence } from './assemblyai.service';

function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(millis, 3)}`;
}

/**
 * Convierte las oraciones de AssemblyAI al WEBVTT que guarda
 * `highlight.transcription`. La app (RenderHighlights.tsx / Memorias.tsx)
 * busca el texto línea por línea y toma el timestamp HH:MM:SS.mmm de la
 * línea inmediatamente anterior, así que cada cue debe tener su texto en
 * UNA sola línea (sin saltos de línea internos).
 */
export function sentencesToVtt(sentences: AssemblyAiSentence[]): string {
  const cues = sentences
    .map((s) => ({ ...s, text: (s.text || '').replace(/\s+/g, ' ').trim() }))
    .filter((s) => s.text.length > 0)
    .map(
      (s) =>
        `${formatTimestamp(s.start)} --> ${formatTimestamp(s.end)}\n${s.text}`,
    );

  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}
