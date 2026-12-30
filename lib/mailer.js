'use strict';
/**
 * ResiDine mailer — password-reset email delivery.
 *
 * Transport choice: minimal SMTP implemented by hand over node:tls /
 * node:net (AUTH LOGIN, EHLO, MAIL FROM, RCPT TO, DATA). This project
 * is stdlib-only end to end — package.json declares no dependencies and
 * the Netlify Function bundles exactly what is in this repository — so
 * adding nodemailer would change the project's dependency posture for a
 * single, small, well-understood protocol exchange. The hand-rolled
 * client covers what Gmail SMTP needs: implicit TLS on port 465 and
 * STARTTLS on other ports (e.g., 587).
 *
 * Configuration comes from environment variables only:
 *   SMTP_HOST (default smtp.gmail.com), SMTP_PORT (default 465),
 *   SMTP_USER, SMTP_PASS (a Gmail App Password), MAIL_FROM (default
 *   SMTP_USER).
 *
 * Honesty rule: `configured` is true only when SMTP_USER and SMTP_PASS
 * are both set. When the mailer is not configured, sendPasswordReset
 * refuses with a typed error and the API records the reset as not sent —
 * the application never claims an email went out when it did not.
 */
const net = require('net');
const tls = require('tls');

const DEFAULT_HOST = 'smtp.gmail.com';
const DEFAULT_PORT = 465;
const TIMEOUT_MS = 15000;

class MailNotConfiguredError extends Error {
  constructor() {
    super('Email sending is not configured (SMTP_USER / SMTP_PASS are not set).');
    this.code = 'MAIL_NOT_CONFIGURED';
  }
}

function configFromEnv(env = process.env) {
  const user = env.SMTP_USER || '';
  const pass = env.SMTP_PASS || '';
  return {
    host: env.SMTP_HOST || DEFAULT_HOST,
    port: Number.parseInt(env.SMTP_PORT || '', 10) || DEFAULT_PORT,
    user,
    pass,
    from: env.MAIL_FROM || user,
    configured: Boolean(user && pass),
  };
}

/** Line-buffered SMTP dialog over a socket. */
function dialog(socket) {
  let buffer = '';
  const waiters = [];
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i];
        w.lines.push(line);
        // A reply ends with "NNN " (space after the code); "NNN-" continues.
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          waiters.splice(i, 1);
          w.resolve(w.lines);
        }
      }
    }
  });
  return {
    readReply() {
      return new Promise((resolve, reject) => {
        const w = { lines: [], resolve, reject };
        waiters.push(w);
      });
    },
    async command(line, expectCodes) {
      socket.write(`${line}\r\n`);
      const lines = await this.readReply();
      const code = Number.parseInt(lines[lines.length - 1].slice(0, 3), 10);
      if (expectCodes && !expectCodes.includes(code)) {
        throw new Error(`SMTP command "${line.split(' ')[0]}" failed: ${lines.join(' | ')}`);
      }
      return lines;
    },
  };
}

function connectSocket({ host, port }) {
  return new Promise((resolve, reject) => {
    const socket = port === 465
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    const onError = (err) => reject(err);
    socket.once('error', onError);
    socket.once(port === 465 ? 'secureConnect' : 'connect', () => {
      socket.removeListener('error', onError);
      socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('SMTP connection timed out.')));
      resolve(socket);
    });
  });
}

async function upgradeToTls(socket, host) {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: host });
    secure.once('secureConnect', () => resolve(secure));
    secure.once('error', reject);
  });
}

function buildMessage({ from, to, subject, body }) {
  const text = Array.isArray(body) ? body.join('\r\n') : String(body);
  const data = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    text,
  ].join('\r\n');
  // Dot-stuffing: a line starting with "." would end DATA early.
  return data.split('\r\n').map((l) => (l.startsWith('.') ? `.${l}` : l)).join('\r\n');
}

function createMailer(env = process.env) {
  const config = configFromEnv(env);

  async function deliver({ to, subject, body }) {
    if (!config.configured) throw new MailNotConfiguredError();
    let socket = await connectSocket(config);
    try {
      let d = dialog(socket);
      await d.readReply(); // server greeting (220)
      const ehlo = await d.command(`EHLO ${config.host}`, [250]);
      if (config.port !== 465 && ehlo.some((l) => /STARTTLS/i.test(l))) {
        await d.command('STARTTLS', [220]);
        socket = await upgradeToTls(socket, config.host);
        d = dialog(socket);
        await d.command(`EHLO ${config.host}`, [250]);
      }
      await d.command('AUTH LOGIN', [334]);
      await d.command(Buffer.from(config.user, 'utf8').toString('base64'), [334]);
      await d.command(Buffer.from(config.pass, 'utf8').toString('base64'), [235]);
      await d.command(`MAIL FROM:<${config.from}>`, [250]);
      await d.command(`RCPT TO:<${to}>`, [250, 251]);
      await d.command('DATA', [354]);
      socket.write(`${buildMessage({ from: config.from, to, subject, body })}\r\n.\r\n`);
      const accepted = await d.readReply();
      const acceptedCode = Number.parseInt(accepted[accepted.length - 1].slice(0, 3), 10);
      if (acceptedCode !== 250) throw new Error(`SMTP message not accepted: ${accepted.join(' | ')}`);
      await d.command('QUIT', [221]).catch(() => {});
      return { sent: true };
    } finally {
      socket.destroy();
    }
  }

  return {
    configured: config.configured,
    from: config.from,
    host: config.host,
    port: config.port,
    async sendPasswordReset({ to, code }) {
      return deliver({
        to,
        subject: 'Your ResiDine password reset code',
        body: [
          'Hello,',
          '',
          `Your ResiDine password reset code is: ${code}`,
          '',
          'Enter this code on the ResiDine sign-in screen within 10 minutes to choose a new password.',
          'If you did not ask for a password reset, you can ignore this email — your password has not changed.',
          '',
          '— ResiDine',
        ],
      });
    },
    // Wave 15: the owner account's second-factor code for confirming
    // a password change the owner themselves requested while signed
    // in. Different wording from a reset, on purpose: the recipient
    // is mid-change, not locked out.
    async sendSecurityCode({ to, code }) {
      return deliver({
        to,
        subject: 'Your ResiDine security code',
        body: [
          'Hello,',
          '',
          `Your ResiDine security code is: ${code}`,
          '',
          'Enter this code within 10 minutes to confirm the password change you just requested for the owner account.',
          'If you did not request a password change, do not enter the code — sign in and check your account instead.',
          '',
          '— ResiDine',
        ],
      });
    },
  };
}

module.exports = { createMailer, configFromEnv, MailNotConfiguredError };
