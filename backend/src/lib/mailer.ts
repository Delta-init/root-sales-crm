import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../config/env.js";
import { EmailLog, type IEmailLog } from "../models/EmailLog.js";

/**
 * The portal's mail: sign-in codes, and a backup that did not happen.
 *
 * Built lazily and kept, because a transport opened per message would pay a
 * TLS handshake for every sign-in, and a code is worth nothing if it arrives
 * late.
 *
 * Nothing here throws on a missing configuration. A portal that would not
 * start because an SMTP host was absent would be a worse outcome than one
 * where a sign-in method is unavailable — password sign-in is untouched, and
 * `isConfigured` lets the endpoint say so plainly rather than accepting an
 * address and quietly sending nothing.
 */

let transport: Transporter | null = null;

export const isConfigured = (): boolean =>
  Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);

const get = (): Transporter => {
  if (transport) return transport;
  transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT) || 587,
    // 465 is implicit TLS; 587 starts plain and upgrades with STARTTLS, which
    // nodemailer does on its own. Saying `secure: true` on 587 hangs.
    secure: Number(env.SMTP_PORT) === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  return transport;
};

/** Falls back to the authenticating user when no From header is configured. */
const from = (): string => env.SMTP_EMAIL_FROM || env.SMTP_USER;

/**
 * Sends and records (2026-12-18): every message Root sends is logged, sent or failed. A failure to write the log
 * never stops the mail, and the send's own error is still thrown to the caller as before.
 */
async function sendLogged(kind: IEmailLog["kind"], msg: { to: string[]; subject: string; text: string; html?: string }, logged: { subject: string; body: string }) {
  const started = Date.now();
  const entry = { kind, to: msg.to, from: from(), subject: logged.subject, body: logged.body, at: new Date() };
  if (!isConfigured()) {
    await EmailLog.create({ ...entry, status: "NOT_CONFIGURED", error: "SMTP isn't configured on this server" }).catch(() => undefined);
    throw new Error("SMTP isn't configured");
  }
  try {
    const info = await get().sendMail({ from: from(), to: msg.to.join(", "), subject: msg.subject, text: msg.text, ...(msg.html ? { html: msg.html } : {}) });
    await EmailLog.create({ ...entry, status: "SENT", messageId: String(info?.messageId ?? ""), durationMs: Date.now() - started }).catch(() => undefined);
  } catch (e) {
    const error = String((e as Error)?.message ?? e).replace(String(env.SMTP_PASS || "\u0000"), "…").slice(0, 500);
    await EmailLog.create({ ...entry, status: "FAILED", error, durationMs: Date.now() - started }).catch(() => undefined);
    throw e;
  }
}

export const mailer = {
  isConfigured,

  /**
   * Send somebody the code that signs them in.
   *
   * The code is in the subject as well as the body: most people read it off a
   * notification without opening anything, and one that makes them open the
   * message to find six digits is a worse version of the same thing.
   */
  async sendLoginCode(to: string, code: string, minutes: number): Promise<void> {
    // Logged in full, code included (asked for 2026-12-18): only root admins can read the email logs.
    await sendLogged("LOGIN_CODE", {
      to: [to],
      subject: `${code} is your Root portal sign-in code`,
      text: [
        `Your sign-in code is ${code}.`,
        ``,
        `It works once and expires in ${minutes} minutes.`,
        ``,
        `If you did not ask to sign in, you can ignore this message — somebody`,
        `typed your address and nothing has happened to your account.`,
      ].join("\n"),
      html: `
        <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;color:#111">
          <p>Your sign-in code is</p>
          <p style="font-size:30px;font-weight:700;letter-spacing:.18em;margin:16px 0">${code}</p>
          <p style="color:#555">It works once and expires in ${minutes} minutes.</p>
          <p style="color:#777;font-size:13px;margin-top:24px">
            If you did not ask to sign in, you can ignore this message — somebody
            typed your address and nothing has happened to your account.
          </p>
        </div>
      `,
    }, { subject: `${code} is your Root portal sign-in code`, body: `Your sign-in code is ${code}. It works once and expires in ${minutes} minutes.` });
  },

  /** A portal's backup failed or could not run (2026-10-16). Plain text: it is read on a phone. */
  async sendBackupAlert(to: string[], subject: string, text: string): Promise<void> {
    await sendLogged("BACKUP_ALERT", { to, subject, text }, { subject, body: text });
  },
};
