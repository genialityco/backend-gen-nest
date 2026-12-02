import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Attendee } from 'src/attendee/interfaces/attendee.interface';
import { Certificate } from 'src/certificate/interfaces/certificate.interface';
import { Member } from 'src/member/interfaces/member.interface';
import {
  CertificateEmailSettings,
  EMAIL_VARIABLES,
  defaultCertificateEmailBody,
  defaultEmailSettings,
  renderEmail,
  renderTemplateSource,
  sanitizeEmailSettings,
} from './certificate-email.template';
import { EmailService } from '../email/email.service';
import { PLACEHOLDER_ID_NUMBERS, normalizeEmail } from './certificate-admin.utils';

const EMAIL_REGEX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
// SES rechaza direcciones con tildes o ñ ("Local address contains control or whitespace")
const NON_ASCII = /[^\x20-\x7E]/;
const RECIPIENT_PAGE_SIZE = 50;
const SEND_LOCK_MS = 10 * 60 * 1000;
const pendingAttachment = {
  $or: [
    { 'certificateEmail.status': { $ne: 'sent' } },
    { 'certificateEmail.attachmentSentAt': null },
  ],
};

export type SendMode = 'manual' | 'auto' | 'pending' | 'all';

export type SendResult =
  | { status: 'sent'; to: string }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; error: string };

const titleCase = (value: string) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(
      /(^|\s)(\p{L})/gu,
      (_, space, letter) => space + letter.toUpperCase(),
    );

// Textos que cambian según la persona, para que una sola plantilla sirva con
// uno o varios certificados, con o sin PDF adjunto y con registro pendiente
export const certificateTexts = ({
  count,
  pendingRegistration,
  missingIdNumber,
  attached,
  formal = false,
}: {
  count: number;
  pendingRegistration: boolean;
  missingIdNumber: boolean;
  attached: boolean;
  formal?: boolean;
}) => {
  const many = count > 1;
  const them = many ? 'descargarlos' : 'descargarlo';
  const see = many ? 'verlos' : 'verlo';
  let instructions: string;
  if (pendingRegistration) {
    instructions = formal
      ? `Para ${them}, haga clic en el botón y complete sus datos de registro en ACHO; su correo ya quedó registrado. Con su correo y su número de identificación también podrá ${see} en la app de ACHO.`
      : `Para ${them}, haz clic en el botón y completa tus datos de registro en ACHO; tu correo ya quedó registrado. Con tu correo y tu número de identificación también podrás ${see} en la app de ACHO.`;
  } else if (missingIdNumber && !attached) {
    // Con el PDF adjunto no hace falta pedir el documento: va el texto del adjunto
    instructions = formal
      ? `Haga clic en el botón para ${them}. Antes le pediremos su número de identificación.`
      : `Haz clic en el botón para ${them}. Antes te pediremos tu número de identificación.`;
  } else if (many) {
    instructions = `${formal ? 'Haga' : 'Haz'} clic en el botón para ver cada certificado y descargarlos uno por uno o todos en un solo PDF.`;
  } else if (attached) {
    instructions = formal
      ? 'Adjunto a este correo encontrará su certificado en PDF. También puede descargarlo desde el botón.'
      : 'Adjunto a este correo encontrarás tu certificado en PDF. También puedes descargarlo desde el botón.';
  } else {
    instructions = `${formal ? 'Haga' : 'Haz'} clic en el botón para descargarlo.`;
  }
  const your = formal ? (many ? 'sus' : 'su') : many ? 'tus' : 'tu';
  return {
    certificateCount: String(count),
    certificatesLabel: many ? `${your} ${count} certificados` : `${your} certificado`,
    instructions,
  };
};

@Injectable()
export class CertificateEmailService {
  constructor(
    @InjectModel('Member') private memberModel: Model<Member>,
    @InjectModel('Attendee') private attendeeModel: Model<Attendee>,
    @InjectModel('Certificate') private certificateModel: Model<Certificate>,
    @InjectModel('Event') private eventModel: Model<any>,
    private readonly emailService: EmailService,
  ) {}

  // ---------------------------------------------------------------------------
  // Envío (AWS SES, mismo servicio que GenCampus)
  // ---------------------------------------------------------------------------

  isConfigured(): boolean {
    return Boolean(
      process.env.AWS_ACCESS_KEY_ID &&
        process.env.AWS_SECRET_ACCESS_KEY &&
        process.env.AWS_REGION &&
        process.env.AWS_SES_EMAIL_FROM,
    );
  }

  private assertConfigured() {
    if (!this.isConfigured()) {
      throw new BadRequestException(
        'El correo no está configurado (faltan AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION y AWS_SES_EMAIL_FROM)',
      );
    }
  }

  private async deliver(
    to: string,
    settings: CertificateEmailSettings,
    vars: Record<string, string>,
    pdf: Buffer | null,
  ) {
    this.assertConfigured();
    const { subject, html, text } = renderEmail(settings, vars);
    if (!pdf) {
      // Sin adjunto: la persona descarga desde el enlace (varios certificados o
      // registro pendiente)
      await this.emailService.sendUniversalEmail({
        to,
        subject,
        html,
        text,
        fromName: settings.fromName || undefined,
        replyTo: settings.replyTo || undefined,
      });
      return;
    }
    await this.emailService.sendPdfEmail({
      to,
      subject,
      html,
      text,
      pdf,
      // Sin nombre configurado se usa AWS_SES_EMAIL_FROM_NAME
      fromName: settings.fromName || undefined,
      replyTo: settings.replyTo || undefined,
    });
  }

  // ---------------------------------------------------------------------------
  // Configuración
  // ---------------------------------------------------------------------------

  private async findCertificate(eventId: Types.ObjectId) {
    const [certificate] = await this.certificateModel
      .aggregate<{
        _id: Types.ObjectId;
        hasDesign: boolean;
        emailSettings?: unknown;
      }>([
        { $match: { eventId } },
        { $sort: { updatedAt: -1 } },
        { $limit: 1 },
        {
          $project: {
            emailSettings: 1,
            hasDesign: {
              $cond: [
                { $isArray: '$elements' },
                { $gt: [{ $size: '$elements' }, 0] },
                false,
              ],
            },
          },
        },
      ])
      .exec();
    return certificate;
  }

  private settingsOf(certificate: any): CertificateEmailSettings {
    return certificate?.emailSettings
      ? sanitizeEmailSettings(certificate.emailSettings)
      : defaultEmailSettings();
  }

  async getConfig(eventId: string) {
    const evId = this.toObjectId(eventId, 'eventId');
    const event = await this.eventModel
      .findById(evId, { name: 1 })
      .lean<any>()
      .exec();
    if (!event) throw new NotFoundException('No se encontró el evento');
    const certificate = await this.findCertificate(evId);

    return {
      event: { _id: event._id, name: event.name },
      certificateId: certificate?._id ?? null,
      hasDesign: Boolean(certificate?.hasDesign),
      emailConfigured: this.isConfigured(),
      batchDelayMs: Math.max(
        0,
        Number(process.env.EMAIL_BULK_DELAY_MS ?? 300) || 0,
      ),
      saved: Boolean(certificate?.emailSettings),
      settings: this.settingsOf(certificate),
      defaultBody: defaultCertificateEmailBody(),
      variables: EMAIL_VARIABLES,
      stats: await this.getStats(evId),
    };
  }

  async saveSettings(eventId: string, input: any) {
    const evId = this.toObjectId(eventId, 'eventId');
    const certificate = await this.findCertificate(evId);
    if (!certificate) {
      throw new BadRequestException(
        'Primero crea y guarda el diseño del certificado',
      );
    }
    const settings = sanitizeEmailSettings(input);
    if (settings.enabled && !certificate.hasDesign) {
      throw new BadRequestException(
        'No se puede habilitar el envío: el certificado todavía no tiene diseño',
      );
    }
    await this.certificateModel
      .updateOne(
        { _id: certificate._id, eventId: evId },
        { $set: { emailSettings: settings } },
      )
      .exec();
    return this.getConfig(eventId);
  }

  async preview(eventId: string, input: any) {
    const evId = this.toObjectId(eventId, 'eventId');
    const event = await this.eventModel
      .findById(evId, { name: 1 })
      .lean<any>()
      .exec();
    if (!event) throw new NotFoundException('No se encontró el evento');
    const certificate = await this.findCertificate(evId);
    const settings = input
      ? sanitizeEmailSettings(input)
      : this.settingsOf(certificate);
    return {
      ...renderEmail(settings, this.sampleVars(settings, event.name)),
      // Base para pasar al modo HTML
      source: renderTemplateSource(settings),
    };
  }

  private sampleVars(settings: CertificateEmailSettings, eventName: string) {
    return {
      fullName: 'María Fernanda Gómez',
      firstName: 'María',
      eventName: eventName ?? '',
      email: 'maria.gomez@correo.com',
      link: `${settings.linkBaseUrl}/descarga/ejemplo`,
      ...certificateTexts({
        count: 1,
        pendingRegistration: false,
        missingIdNumber: false,
        attached: settings.attachPdf,
        formal: settings.formal,
      }),
    };
  }

  // Cuenta correos (personas), no certificados: los certificados con clave se
  // agrupan por miembro igual que en getEventRecipients
  private async getStats(eventId: Types.ObjectId) {
    const sentFlag = {
      $cond: [
        {
          $and: [
            { $eq: ['$certificateEmail.status', 'sent'] },
            {
              $ne: [{ $ifNull: ['$certificateEmail.attachmentSentAt', null] }, null],
            },
          ],
        },
        1,
        0,
      ],
    };
    const [result] = await this.attendeeModel
      .aggregate([
        { $match: { eventId, attended: true } },
        {
          $group: {
            _id: {
              $cond: [
                { $gt: [{ $ifNull: ['$certificateKey', ''] }, ''] },
                { $ifNull: ['$memberId', '$_id'] },
                '$_id',
              ],
            },
            certificates: { $sum: 1 },
            // La persona cuenta como enviada si todos sus certificados lo están
            sent: { $min: sentFlag },
            failed: {
              $max: {
                $cond: [{ $eq: ['$certificateEmail.status', 'failed'] }, 1, 0],
              },
            },
          },
        },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            certificates: { $sum: '$certificates' },
            sent: { $sum: '$sent' },
            failed: { $sum: { $cond: [{ $eq: ['$sent', 1] }, 0, '$failed'] } },
          },
        },
      ])
      .exec();
    const total = result?.total ?? 0;
    const sent = result?.sent ?? 0;
    return {
      total,
      sent,
      failed: result?.failed ?? 0,
      pending: total - sent,
      certificates: result?.certificates ?? 0,
    };
  }


  // ---------------------------------------------------------------------------
  // Envíos
  // ---------------------------------------------------------------------------

  // Prueba: con attendeeId usa los datos reales de esa persona (nombre,
  // certificados, enlace y adjunto) pero envía solo al correo de prueba y no
  // marca nada como enviado
  async sendTest(
    eventId: string,
    to: string,
    pdf: Buffer | null,
    input?: any,
    attendeeId?: string,
  ) {
    const email = normalizeEmail(to);
    if (NON_ASCII.test(email))
      throw new BadRequestException(
        `El correo de prueba ${email} tiene tildes, ñ u otros caracteres que el servicio de correo no acepta`,
      );
    if (!EMAIL_REGEX.test(email))
      throw new BadRequestException('Correo de prueba inválido');
    const evId = this.toObjectId(eventId, 'eventId');
    const event = await this.eventModel
      .findById(evId, { name: 1 })
      .lean<any>()
      .exec();
    if (!event) throw new NotFoundException('No se encontró el evento');
    const certificate = await this.findCertificate(evId);
    if (!certificate?.hasDesign) {
      throw new BadRequestException('El certificado todavía no tiene diseño');
    }
    const settings = input
      ? sanitizeEmailSettings(input)
      : this.settingsOf(certificate);
    let vars: Record<string, string> = this.sampleVars(settings, event.name);
    let attachment = pdf;
    let recipient: string | undefined;
    if (attendeeId) {
      const attendee = await this.attendeeModel
        .findById(this.toObjectId(attendeeId, 'attendeeId'))
        .lean<any>()
        .exec();
      if (!attendee || String(attendee.eventId) !== String(evId)) {
        throw new NotFoundException('No se encontró el asistente en este evento');
      }
      const message = await this.attendeeMessage(
        attendee,
        settings,
        event.name,
        pdf,
      );
      if ('skip' in message) throw new BadRequestException(message.skip);
      vars = message.vars;
      attachment = message.attachment;
      recipient = message.email;
    } else if (!settings.attachPdf) {
      attachment = null;
    } else if (!pdf) {
      throw new BadRequestException('Falta el PDF de ejemplo');
    }
    try {
      await this.deliver(email, settings, vars, attachment);
    } catch (error: any) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(
        `No se pudo enviar: ${error?.message ?? 'error al enviar'}`,
      );
    }
    return { to: email, recipient, attached: Boolean(attachment) };
  }

  // Datos del correo de una persona: certificados agrupados, adjunto y textos
  private async attendeeMessage(
    attendee: any,
    settings: CertificateEmailSettings,
    eventName: string,
    pdf: Buffer | null,
  ): Promise<
    | { skip: string }
    | {
        email: string;
        vars: Record<string, string>;
        attachment: Buffer | null;
        siblingIds: Types.ObjectId[];
      }
  > {
    const member = attendee.memberId
      ? await this.memberModel
          .findById(attendee.memberId, {
            userId: 1,
            'properties.email': 1,
            'properties.fullName': 1,
            'properties.idNumber': 1,
          })
          .lean<any>()
          .exec()
      : null;
    // Solo se agrupan los certificados con clave (uno por trabajo); los eventos
    // sin clave mantienen un correo por certificado
    const siblingIds = attendee.certificateKey
      ? (
          await this.attendeeModel
            .find(
              {
                eventId: attendee.eventId,
                memberId: attendee.memberId,
                attended: true,
                certificateKey: { $nin: [null, ''] },
                _id: { $ne: attendee._id },
              },
              { _id: 1 },
            )
            .lean()
            .exec()
        ).map(({ _id }) => _id)
      : [];
    // Quien se cargó para registrarse desde el correo (sin cuenta ni documento)
    // no recibe el PDF: lo descarga en la landing después de registrarse
    const idNumber = String(member?.properties?.idNumber ?? '').replace(/[.\s,-]/g, '').toUpperCase();
    const mustCompleteData =
      !member?.userId && (!idNumber || PLACEHOLDER_ID_NUMBERS.includes(idNumber));
    // Sin attachPdf el correo lleva solo el enlace de descarga
    const wantsPdf = settings.attachPdf && !siblingIds.length && !mustCompleteData;
    const attachment = wantsPdf ? pdf : null;
    if (wantsPdf && !attachment) {
      return { skip: 'Falta el PDF del certificado' };
    }
    const email = normalizeEmail(member?.properties?.email);
    if (NON_ASCII.test(email)) {
      return {
        skip: `El correo ${email} tiene tildes o ñ; corrígelo en los datos del miembro`,
      };
    }
    if (!EMAIL_REGEX.test(email)) {
      return { skip: 'El miembro no tiene un correo válido' };
    }

    // Sin "Dr./Dra." al inicio: la plantilla decide el tratamiento (ej. "Dr(a).")
    const fullName = titleCase(member?.properties?.fullName ?? '').replace(
      /^(dra?|doctora?)\.?\s+/i,
      '',
    );
    const vars = {
      fullName,
      firstName: fullName.split(' ')[0] ?? '',
      eventName: eventName ?? '',
      email,
      link: `${settings.linkBaseUrl}/descarga/${attendee._id}`,
      ...certificateTexts({
        count: siblingIds.length + 1,
        pendingRegistration: mustCompleteData,
        missingIdNumber: !idNumber || PLACEHOLDER_ID_NUMBERS.includes(idNumber),
        attached: Boolean(attachment),
        formal: settings.formal,
      }),
    };

    return { email, vars, attachment, siblingIds: siblingIds as Types.ObjectId[] };
  }

  // Un correo por persona: si tiene varios certificados en el evento (uno por
  // trabajo) se envía uno solo, sin adjunto, y todos quedan como enviados.
  async sendToAttendee(
    attendeeId: string,
    pdf: Buffer | null,
    mode: SendMode,
    memberId: string,
  ): Promise<SendResult> {
    const attendee = await this.attendeeModel
      .findById(this.toObjectId(attendeeId, 'attendeeId'))
      .lean<any>()
      .exec();
    if (!attendee) throw new NotFoundException('No se encontró el asistente');
    if (String(attendee.memberId) !== memberId) {
      return {
        status: 'skipped',
        reason:
          'El miembro asociado al certificado cambió. Vuelve a generarlo.',
      };
    }

    const [certificate, event] = await Promise.all([
      this.findCertificate(attendee.eventId),
      this.eventModel
        .findById(attendee.eventId, { name: 1 })
        .lean<any>()
        .exec(),
    ]);
    const settings = this.settingsOf(certificate);

    if (!certificate?.hasDesign) {
      return {
        status: 'skipped',
        reason: 'El certificado todavía no tiene diseño',
      };
    }
    if (
      mode !== 'manual' &&
      (!settings.enabled || (mode === 'auto' && !settings.autoSend))
    ) {
      return {
        status: 'skipped',
        reason: 'El envío de correos está deshabilitado',
      };
    }
    if (!attendee.attended) {
      return {
        status: 'skipped',
        reason: 'El asistente no está habilitado para el certificado',
      };
    }

    const message = await this.attendeeMessage(
      attendee,
      settings,
      event?.name ?? '',
      pdf,
    );
    if ('skip' in message) return { status: 'skipped', reason: message.skip };
    const { email, vars, attachment, siblingIds } = message;

    this.assertConfigured();
    const now = new Date();
    const lockUntil = new Date(now.getTime() + SEND_LOCK_MS);
    const lockField = 'certificateEmail.sendingUntil';
    const claimed = await this.attendeeModel
      .updateOne(
        {
          _id: attendee._id,
          memberId: attendee.memberId,
          attended: true,
          $and: [
            { $or: [{ [lockField]: null }, { [lockField]: { $lte: now } }] },
            ...(mode === 'pending' || mode === 'auto'
              ? [pendingAttachment]
              : []),
          ],
        },
        { $set: { [lockField]: lockUntil } },
      )
      .exec();
    if (claimed.modifiedCount !== 1) {
      return {
        status: 'skipped',
        reason: 'El certificado ya se envió o hay un envío en curso',
      };
    }

    const claim = { _id: attendee._id, [lockField]: lockUntil };
    try {
      await this.deliver(email, settings, vars, attachment);
    } catch (error: any) {
      const message = String(error?.message ?? 'Error al enviar').slice(0, 300);
      await this.attendeeModel
        .updateOne(claim, {
          $set: {
            'certificateEmail.status': 'failed',
            'certificateEmail.error': message,
            'certificateEmail.failedAt': new Date(),
          },
          $unset: { [lockField]: 1 },
        })
        .exec();
      return { status: 'failed', error: message };
    }
    const sentAt = new Date();
    const sent = {
      'certificateEmail.status': 'sent',
      'certificateEmail.sentAt': sentAt,
      // attachmentSentAt marca el envío como procesado aunque no lleve PDF
      'certificateEmail.attachmentSentAt': sentAt,
      'certificateEmail.withAttachment': Boolean(attachment),
      'certificateEmail.to': email,
      'certificateEmail.error': '',
    };
    await this.attendeeModel
      .updateOne(claim, {
        $set: sent,
        $inc: { 'certificateEmail.count': 1 },
        $unset: { [lockField]: 1 },
      })
      .exec();
    if (siblingIds.length) {
      await this.attendeeModel
        .updateMany(
          { _id: { $in: siblingIds } },
          { $set: { ...sent, 'certificateEmail.groupedWith': attendee._id } },
        )
        .exec();
    }
    return { status: 'sent', to: email };
  }

  async getEventRecipients(
    eventId: string,
    scope: 'pending' | 'all',
    after?: string,
  ) {
    const evId = this.toObjectId(eventId, 'eventId');
    const certificate = await this.findCertificate(evId);
    if (!certificate?.hasDesign) {
      throw new BadRequestException('El certificado todavía no tiene diseño');
    }
    if (!this.settingsOf(certificate).enabled) {
      throw new BadRequestException(
        'Habilita y guarda el envío de correos antes de enviar',
      );
    }
    this.assertConfigured();
    // Un destinatario por persona (el primer certificado de cada miembro)
    const attendees = await this.attendeeModel
      .aggregate<{ _id: Types.ObjectId }>([
        {
          $match: {
            eventId: evId,
            attended: true,
            ...(scope === 'pending' ? pendingAttachment : {}),
          },
        },
        { $sort: { _id: 1 } },
        // Los certificados con clave se agrupan por persona; los demás van uno a uno
        {
          $group: {
            _id: {
              $cond: [
                { $gt: [{ $ifNull: ['$certificateKey', ''] }, ''] },
                { $ifNull: ['$memberId', '$_id'] },
                '$_id',
              ],
            },
            first: { $first: '$_id' },
          },
        },
        { $project: { _id: '$first' } },
        ...(after ? [{ $match: { _id: { $gt: this.toObjectId(after, 'after') } } }] : []),
        { $sort: { _id: 1 } },
        { $limit: RECIPIENT_PAGE_SIZE + 1 },
      ])
      .exec();
    const ids = attendees
      .slice(0, RECIPIENT_PAGE_SIZE)
      .map(({ _id }) => String(_id));
    return {
      ids,
      next:
        attendees.length > RECIPIENT_PAGE_SIZE
          ? ids[ids.length - 1]
          : undefined,
    };
  }

  private toObjectId(value: string, name: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value))
      throw new BadRequestException(`${name} inválido`);
    return new Types.ObjectId(value);
  }
}
