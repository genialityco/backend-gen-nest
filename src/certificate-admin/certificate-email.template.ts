// Plantilla editable del correo que avisa a un asistente que su certificado
// está listo. El correo se arma con bloques (estructura) que el admin edita
// desde la interfaz; el HTML final se genera aquí para que la vista previa y el
// envío real sean idénticos.

export type EmailAlign = 'left' | 'center' | 'right';

type CertificateBlock = {
  id: string;
  type: 'certificate';
  label: string;
  title: string;
  greeting: string;
  message: string;
  closing: string;
  signature: string;
  headerColor: string;
  // Imagen opcional que reemplaza la franja de color del encabezado
  headerImage?: string;
};

export type EmailBlock =
  | CertificateBlock
  | {
      id: string;
      type: 'heading';
      text: string;
      align?: EmailAlign;
      color?: string;
      size?: number;
    }
  | {
      id: string;
      type: 'text';
      text: string;
      align?: EmailAlign;
      color?: string;
      size?: number;
    }
  | {
      id: string;
      type: 'image';
      url: string;
      width?: number;
      align?: EmailAlign;
      alt?: string;
    }
  | {
      id: string;
      type: 'button';
      text: string;
      align?: EmailAlign;
      color?: string;
      textColor?: string;
    }
  | { id: string; type: 'divider'; color?: string }
  | { id: string; type: 'spacer'; height?: number }
  | { id: string; type: 'html'; html: string; plainText?: string };

export interface CertificateEmailSettings {
  // Si está apagado no se envía nada (ni automático ni masivo)
  enabled: boolean;
  // Enviar automáticamente al crear el certificado (inscribir al asistente)
  autoSend: boolean;
  // Trato de usted en el saludo y en las variables que arma el backend
  formal: boolean;
  // Adjuntar el PDF cuando la persona tiene un solo certificado; si no, solo
  // va el enlace de descarga
  attachPdf: boolean;
  subject: string;
  preheader: string;
  fromName: string;
  replyTo: string;
  backgroundColor: string;
  contentBackgroundColor: string;
  fontFamily: string;
  blocks: EmailBlock[];
  // Origen de la landing de descarga (ej. https://gen-certificados.netlify.app)
  linkBaseUrl: string;
  // 'html': el correo completo es `html` (con variables) y se ignoran los bloques
  mode: 'blocks' | 'html';
  html: string;
  plainText: string;
}

export const EMAIL_VARIABLES = [
  { key: 'fullName', label: 'Nombre completo' },
  { key: 'firstName', label: 'Primer nombre' },
  { key: 'greeting', label: 'Saludo personalizado' },
  { key: 'eventName', label: 'Nombre del evento' },
  { key: 'email', label: 'Correo' },
  { key: 'link', label: 'Enlace de descarga' },
  { key: 'certificateCount', label: 'Número de certificados' },
  { key: 'certificatesLabel', label: '"tu certificado" o "tus N certificados" (con usted: "su"/"sus")' },
  { key: 'instructions', label: 'Instrucciones de descarga (según la persona)' },
];

const BLOCK_TYPES = [
  'certificate',
  'heading',
  'text',
  'image',
  'button',
  'divider',
  'spacer',
  'html',
];
const ALIGNS: EmailAlign[] = ['left', 'center', 'right'];
const MAX_BLOCKS = 40;
const MAX_HTML = 200000;

export const DEFAULT_LINK_BASE_URL =
  process.env.CERTIFICATES_APP_URL || 'https://gen-certificados.netlify.app';

const defaultCertificateBlock: CertificateBlock = {
  id: 'certificate-pdf',
  type: 'certificate',
  label: 'CERTIFICADO DE ASISTENTE',
  title: '{{eventName}}',
  greeting: '{{greeting}}',
  message: [
    'Gracias por participar en el **{{eventName}}**. Fue un gusto contar con tu asistencia.',
    'Adjunto a este correo encontrarás tu **certificado en PDF**. Te recomendamos descargarlo y guardarlo.',
    'Si tu nombre tiene algún error, comunícate con el equipo organizador del evento.',
  ].join('\n\n'),
  closing: 'Cordialmente,',
  signature: 'Comité Organizador',
  headerColor: '#222f59',
};

export const defaultCertificateEmailBody = (): Pick<
  CertificateEmailSettings,
  'preheader' | 'backgroundColor' | 'contentBackgroundColor' | 'blocks'
> => ({
  preheader: 'Encuentra tu certificado en PDF adjunto a este correo',
  backgroundColor: '#f1f2f6',
  contentBackgroundColor: '#f1f2f6',
  blocks: [{ ...defaultCertificateBlock }],
});

export const defaultEmailSettings = (): CertificateEmailSettings => ({
  enabled: false,
  autoSend: true,
  formal: false,
  attachPdf: false,
  subject: 'Tu certificado de {{eventName}} está listo',
  fromName: '',
  replyTo: '',
  fontFamily: 'Arial, Helvetica, sans-serif',
  linkBaseUrl: DEFAULT_LINK_BASE_URL,
  mode: 'blocks',
  html: '',
  plainText: '',
  ...defaultCertificateEmailBody(),
});

// ---------------------------------------------------------------------------
// Saneamiento de lo que llega desde la interfaz
// ---------------------------------------------------------------------------

const str = (value: unknown, max = 5000) => String(value ?? '').slice(0, max);
const color = (value: unknown, fallback: string) =>
  /^#[0-9a-fA-F]{3,8}$/.test(String(value ?? '')) ? String(value) : fallback;
const num = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};
const align = (value: unknown): EmailAlign =>
  ALIGNS.includes(value as EmailAlign) ? (value as EmailAlign) : 'center';
const httpUrl = (value: unknown) => {
  const url = str(value, 2000).trim();
  return /^https?:\/\//i.test(url) ? url : '';
};

export function sanitizeEmailSettings(input: any): CertificateEmailSettings {
  const base = defaultEmailSettings();
  const raw = input && typeof input === 'object' ? input : {};

  const blocks: EmailBlock[] = (
    Array.isArray(raw.blocks) ? raw.blocks : base.blocks
  )
    .filter((b: any) => b && BLOCK_TYPES.includes(b.type))
    .slice(0, MAX_BLOCKS)
    .map((b: any, i: number): EmailBlock => {
      const id = str(b.id, 64) || `block-${i}`;
      switch (b.type) {
        case 'certificate':
          return {
            id,
            type: 'certificate',
            label: str(b.label ?? defaultCertificateBlock.label, 120),
            title: str(b.title ?? defaultCertificateBlock.title, 240),
            greeting: str(b.greeting ?? defaultCertificateBlock.greeting, 240),
            message: str(b.message ?? defaultCertificateBlock.message),
            closing: str(b.closing ?? defaultCertificateBlock.closing, 240),
            signature: str(
              b.signature ?? defaultCertificateBlock.signature,
              240,
            ),
            headerColor: color(
              b.headerColor,
              defaultCertificateBlock.headerColor,
            ),
            ...(httpUrl(b.headerImage) && {
              headerImage: httpUrl(b.headerImage),
            }),
          };
        case 'heading':
          return {
            id,
            type: 'heading',
            text: str(b.text, 500),
            align: align(b.align),
            color: color(b.color, '#1f2d3d'),
            size: num(b.size, 14, 48, 26),
          };
        case 'text':
          return {
            id,
            type: 'text',
            text: str(b.text),
            align: align(b.align),
            color: color(b.color, '#3d4b5c'),
            size: num(b.size, 10, 32, 16),
          };
        case 'image':
          return {
            id,
            type: 'image',
            url: httpUrl(b.url),
            width: num(b.width, 20, 600, 200),
            align: align(b.align),
            alt: str(b.alt, 200),
          };
        case 'button':
          return {
            id,
            type: 'button',
            text: str(b.text, 120) || 'Descargar certificado',
            align: align(b.align),
            color: color(b.color, '#4d93d0'),
            textColor: color(b.textColor, '#ffffff'),
          };
        case 'divider':
          return { id, type: 'divider', color: color(b.color, '#e3ecf5') };
        case 'spacer':
          return { id, type: 'spacer', height: num(b.height, 4, 120, 16) };
        default:
          if (
            id === defaultCertificateBlock.id &&
            b.html === legacyCertificateHtml &&
            b.plainText === legacyCertificateText
          ) {
            return { ...defaultCertificateBlock };
          }
          return {
            id,
            type: 'html',
            html: str(b.html, 20000),
            plainText: str(b.plainText),
          };
      }
    });

  return {
    enabled: Boolean(raw.enabled ?? base.enabled),
    autoSend: Boolean(raw.autoSend ?? base.autoSend),
    formal: Boolean(raw.formal ?? base.formal),
    attachPdf: Boolean(raw.attachPdf ?? base.attachPdf),
    subject: str(raw.subject ?? base.subject, 300).trim() || base.subject,
    preheader: str(raw.preheader ?? base.preheader, 300),
    fromName: str(raw.fromName ?? '', 120)
      .replace(/[<>"\r\n]/g, '')
      .trim(),
    replyTo: /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(str(raw.replyTo).trim())
      ? str(raw.replyTo).trim()
      : '',
    backgroundColor: color(raw.backgroundColor, base.backgroundColor),
    contentBackgroundColor: color(
      raw.contentBackgroundColor,
      base.contentBackgroundColor,
    ),
    fontFamily:
      str(raw.fontFamily ?? base.fontFamily, 200).replace(/[<>;{}"]/g, '') ||
      base.fontFamily,
    linkBaseUrl:
      httpUrl(raw.linkBaseUrl).replace(/\/+$/, '') || base.linkBaseUrl,
    blocks,
    mode: raw.mode === 'html' ? 'html' : 'blocks',
    html: str(raw.html, MAX_HTML),
    plainText: str(raw.plainText, 20000),
  };
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// Reemplaza {{variable}}; las desconocidas quedan vacías
const fill = (
  template: string,
  vars: Record<string, string>,
  escape: boolean,
) =>
  template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, key) => {
    const value = String(vars[key] ?? '');
    return escape ? escapeHtml(value) : value;
  });

const emphasis = /\*\*([^*\r\n]+)\*\*/g;

function renderCertificateCard(
  block: CertificateBlock,
  format: (value: string) => string,
): string {
  const label = format(block.label);
  const title = format(block.title);
  const signature = format(block.signature);
  const footer = [
    format(block.closing),
    signature && `<strong>${signature}</strong>`,
  ]
    .filter(Boolean)
    .join('<br>');
  const paragraphs = [
    block.greeting,
    ...block.message.split(/\r?\n[ \t]*\r?\n/),
  ]
    .map(format)
    .filter(Boolean)
    .map((paragraph) => `<p style="margin:0 0 14px;">${paragraph}</p>`);
  if (footer) paragraphs.push(`<p style="margin:22px 0 0;">${footer}</p>`);

  const headerText = `${label ? `<div style="margin-bottom:6px;color:#d9deee;font-size:13px;letter-spacing:.5px;">${label}</div>` : ''}
${title ? `<h1 style="margin:0;font-size:19px;line-height:1.3;font-weight:700;">${title}</h1>` : ''}`;
  // Con imagen: el banner va arriba a todo el ancho y el título (si hay)
  // queda en una franja de color debajo
  const header = block.headerImage
    ? `<tr><td style="padding:0;border-radius:8px 8px 0 0;font-size:0;line-height:0;"><img src="${escapeHtml(block.headerImage)}" alt="${title.replace(/<[^>]*>/g, '')}" width="536" style="display:block;width:100%;max-width:100%;height:auto;border:0;border-radius:8px 8px 0 0;"></td></tr>
${label || title ? `<tr><td bgcolor="${block.headerColor}" style="padding:18px 30px 20px;color:#ffffff;">\n${headerText}\n</td></tr>` : ''}`
    : `<tr><td bgcolor="${block.headerColor}" style="border-radius:8px 8px 0 0;padding:24px 30px 28px;color:#ffffff;">
${headerText}
</td></tr>`;

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;">
${header}
<tr><td bgcolor="#ffffff" style="border-radius:0 0 8px 8px;padding:28px 30px 24px;color:#303643;font-size:14px;line-height:1.6;">
${paragraphs.join('\n')}
</td></tr>
</table>`;
}

function renderCertificateText(
  block: CertificateBlock,
  format: (value: string) => string,
) {
  const header = [block.label, block.title]
    .map(format)
    .filter(Boolean)
    .join('\n');
  const footer = [block.closing, block.signature]
    .map(format)
    .filter(Boolean)
    .join('\n');
  return [header, format(block.greeting), format(block.message), footer]
    .filter(Boolean)
    .join('\n\n');
}

// Convierte solo el cuerpo predeterminado anterior, incluso si el evento cambió su asunto.
const legacyCertificateHtml = renderCertificateCard(
  defaultCertificateBlock,
  (value) => escapeHtml(value).replace(emphasis, '<strong>$1</strong>'),
);
const legacyCertificateText = renderCertificateText(
  defaultCertificateBlock,
  (value) => value.replace(emphasis, '$1'),
);

// Texto plano del admin -> HTML: escapa, reemplaza variables, saltos de línea
// y convierte el enlace de descarga en un <a>
const textToHtml = (
  text: string,
  vars: Record<string, string>,
  linkColor: string,
) => {
  const escaped = escapeHtml(text).replace(
    /\{\{\s*link\s*\}\}/g,
    '\u0000LINK\u0000',
  );
  const withVars = fill(escaped, vars, true).replace(/\n/g, '<br>');
  const link = escapeHtml(vars.link ?? '');
  return withVars.replace(
    /\u0000LINK\u0000/g,
    `<a href="${link}" style="color:${linkColor};word-break:break-all;">${link}</a>`,
  );
};

// Texto plano aproximado a partir del HTML (modo HTML sin versión de texto)
const htmlToText = (html: string) =>
  html
    .replace(/<(style|script|title)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<div[^>]*display:\s*none[^>]*>[\s\S]*?<\/div>/gi, '')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2: $1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|li)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*\n\s*/g, '\n\n')
    .trim();

// HTML de los bloques con las variables sin reemplazar, para pasar al modo HTML
export function renderTemplateSource(settings: CertificateEmailSettings) {
  const placeholders = Object.fromEntries(
    [...EMAIL_VARIABLES.map((v) => v.key), 'greeting'].map((key) => [
      key,
      `{{${key}}}`,
    ]),
  );
  return renderEmail({ ...settings, mode: 'blocks' }, placeholders).html;
}

export function renderEmail(
  settings: CertificateEmailSettings,
  values: Record<string, string>,
): { subject: string; html: string; text: string } {
  const firstName = values.firstName?.trim();
  const vars: Record<string, string> = {
    greeting: settings.formal
      ? firstName
        ? `Estimado(a) ${firstName}:`
        : 'Estimado(a):'
      : firstName
        ? `Hola, ${firstName}:`
        : 'Hola:',
    ...values,
  };
  const subject = fill(settings.subject, vars, false).replace(/[\r\n]+/g, ' ');

  if (settings.mode === 'html') {
    const html = fill(settings.html, vars, true);
    const text = settings.plainText.trim()
      ? fill(settings.plainText, vars, false)
      : htmlToText(html);
    return { subject, html, text };
  }

  const font = settings.fontFamily;
  const accent =
    (
      settings.blocks.find((b) => b.type === 'button') as
        | { color?: string }
        | undefined
    )?.color ?? '#4d93d0';
  const link = escapeHtml(vars.link ?? '');

  const rows = settings.blocks
    .map((block) => {
      switch (block.type) {
        case 'certificate': {
          const card = renderCertificateCard(block, (value) =>
            fill(
              escapeHtml(value.trim()).replace(emphasis, '<strong>$1</strong>'),
              vars,
              true,
            ).replace(/\r?\n/g, '<br>'),
          );
          return `<tr><td style="padding:8px 32px;font-family:${font};">${card}</td></tr>`;
        }
        case 'heading':
          return `<tr><td style="padding:8px 32px;text-align:${block.align};"><h1 style="margin:0;font-family:${font};font-size:${block.size}px;line-height:1.3;color:${block.color};font-weight:700;">${textToHtml(block.text, vars, accent)}</h1></td></tr>`;
        case 'text':
          return `<tr><td style="padding:8px 32px;text-align:${block.align};font-family:${font};font-size:${block.size}px;line-height:1.6;color:${block.color};">${textToHtml(block.text, vars, accent)}</td></tr>`;
        case 'image':
          if (!block.url) return '';
          return `<tr><td style="padding:8px 32px;text-align:${block.align};"><img src="${escapeHtml(block.url)}" alt="${escapeHtml(fill(block.alt ?? '', vars, false))}" width="${block.width}" style="display:inline-block;max-width:100%;width:${block.width}px;height:auto;border:0;"></td></tr>`;
        case 'button':
          return `<tr><td style="padding:16px 32px;text-align:${block.align};"><a href="${link}" target="_blank" style="display:inline-block;padding:14px 28px;border-radius:8px;background:${block.color};color:${block.textColor};font-family:${font};font-size:16px;font-weight:700;text-decoration:none;">${escapeHtml(fill(block.text, vars, false))}</a></td></tr>`;
        case 'divider':
          return `<tr><td style="padding:12px 32px;"><div style="border-top:1px solid ${block.color};font-size:0;line-height:0;">&nbsp;</div></td></tr>`;
        case 'spacer':
          return `<tr><td style="height:${block.height}px;font-size:0;line-height:0;">&nbsp;</td></tr>`;
        case 'html':
          return `<tr><td style="padding:8px 32px;font-family:${font};">${fill(block.html, vars, true)}</td></tr>`;
        default:
          return '';
      }
    })
    .join('\n');

  const preheader = escapeHtml(fill(settings.preheader, vars, false));

  const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${settings.backgroundColor};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${settings.backgroundColor};">
<tr><td align="center" style="padding:32px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${settings.contentBackgroundColor};border-radius:12px;">
<tr><td style="height:24px;font-size:0;line-height:0;">&nbsp;</td></tr>
${rows}
<tr><td style="height:24px;font-size:0;line-height:0;">&nbsp;</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  // Versión de texto plano para clientes sin HTML (y menos spam)
  const text = settings.blocks
    .map((block) => {
      if (block.type === 'certificate')
        return renderCertificateText(block, (value) =>
          fill(value.trim().replace(emphasis, '$1'), vars, false),
        );
      if (block.type === 'heading' || block.type === 'text')
        return fill(block.text, vars, false);
      if (block.type === 'button')
        return `${fill(block.text, vars, false)}: ${vars.link ?? ''}`;
      if (block.type === 'html' && block.plainText)
        return fill(block.plainText, vars, false);
      return '';
    })
    .filter(Boolean)
    .join('\n\n');

  return { subject, html, text };
}
