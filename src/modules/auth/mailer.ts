import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/**
 * Sends email through SMTP when configured. Without SMTP, the message is printed to the
 * console in development only, so password reset can be tried locally. In any other
 * environment the content is never logged because it contains a secret link.
 */
export async function sendMail(mail: Mail): Promise<void> {
  if (env.SMTP_HOST) {
    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT ?? 587),
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
    });
    await transport.sendMail({ from: env.EMAIL_FROM ?? env.SMTP_USER, ...mail });
    return;
  }
  if (env.NODE_ENV === 'development') {
    logger.info(`\n--- DEV EMAIL (SMTP not configured) ---\nTo: ${mail.to}\n${mail.subject}\n${mail.text}\n---`);
    return;
  }
  logger.warn('SMTP is not configured; email was not sent');
}
