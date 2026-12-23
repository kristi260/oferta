const crypto = require('crypto');
const nodemailer = require('nodemailer');

const DEFAULT_RECIPIENT = 'k.radchenko@amf-life.pl';
const DEFAULT_PASS_HASH = 'eba6280d33dacd0077b6599703a49ce12dfc9b1bff3ef7fdf00d7115b3c2afb2';
const MAX_PDF_BYTES = 4 * 1024 * 1024; // 4 MB safety limit

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeFilename(name) {
  const base = String(name || 'Zapotrzebowanie_AMF_Life.pdf')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 100);
  return base.toLowerCase().endsWith('.pdf') ? base : base + '.pdf';
}

function buildHtmlBody(meta, fallbackText) {
  const m = meta || {};
  return `
    <div style="font-family:Arial,Helvetica,sans-serif;color:#1c2418;max-width:620px;margin:0 auto;border:1px solid #d5e2c3;border-radius:6px;overflow:hidden;">
      <div style="height:6px;background:linear-gradient(90deg,#3c701d 62%,#95b81f 62%);"></div>
      <div style="padding:20px 24px;">
        <h2 style="margin:0 0 6px;color:#3c701d;font-size:18px;">Nowe zapotrzebowanie — AMF Life</h2>
        <p style="margin:0 0 16px;color:#5d6757;font-size:14px;">W załączniku znajduje się pełny formularz w formacie PDF.</p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;border-top:2px solid #3c701d;">
          <tr><td style="padding:7px 10px;background:#f1f6ea;font-weight:600;width:42%;border-bottom:1px solid #d5e2c3;">Data złożenia wniosku</td><td style="padding:7px 10px;border-bottom:1px solid #d5e2c3;">${escapeHtml(m.data_wniosku || '-')}</td></tr>
          <tr><td style="padding:7px 10px;background:#f1f6ea;font-weight:600;border-bottom:1px solid #d5e2c3;">Menedżer (Sprzedaż)</td><td style="padding:7px 10px;border-bottom:1px solid #d5e2c3;">${escapeHtml(m.menedzer || '-')}</td></tr>
          <tr><td style="padding:7px 10px;background:#f1f6ea;font-weight:600;border-bottom:1px solid #d5e2c3;">Klient docelowy</td><td style="padding:7px 10px;border-bottom:1px solid #d5e2c3;">${escapeHtml(m.klient || '-')}</td></tr>
          <tr><td style="padding:7px 10px;background:#f1f6ea;font-weight:600;border-bottom:1px solid #d5e2c3;">Produkt</td><td style="padding:7px 10px;border-bottom:1px solid #d5e2c3;">${escapeHtml(m.produkt || '-')}</td></tr>
          <tr><td style="padding:7px 10px;background:#f1f6ea;font-weight:600;border-bottom:1px solid #d5e2c3;">Ilość</td><td style="padding:7px 10px;border-bottom:1px solid #d5e2c3;">${escapeHtml(m.ilosc ? m.ilosc + ' t' : '-')}</td></tr>
          <tr><td style="padding:7px 10px;background:#f1f6ea;font-weight:600;border-bottom:1px solid #d5e2c3;">Cena docelowa</td><td style="padding:7px 10px;border-bottom:1px solid #d5e2c3;">${escapeHtml(m.cena || '-')}</td></tr>
        </table>
        <pre style="margin:16px 0 0;padding:12px;background:#fafcf7;border:1px solid #e4edd7;border-radius:4px;font-family:Consolas,monospace;font-size:12px;white-space:pre-wrap;color:#33412b;">${escapeHtml(fallbackText || '')}</pre>
      </div>
      <div style="padding:10px 24px;background:#f1f6ea;font-size:11px;color:#5d6757;text-align:center;">
        AMF LIFE Sp. z o.o. | Wola Rzędzińska 410D, 33-150 Wola Rzędzińska
      </div>
    </div>
  `;
}

async function sendViaSmtp({ to, subject, text, html, filename, pdfBuffer }) {
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });

  const from = process.env.SMTP_FROM || `AMF Life Zapotrzebowanie <${process.env.SMTP_USER}>`;

  await transporter.sendMail({
    from,
    to,
    subject,
    text,
    html,
    attachments: [
      {
        filename,
        content: pdfBuffer,
        contentType: 'application/pdf'
      }
    ]
  });
}

async function sendViaResend({ to, subject, text, html, filename, pdfBase64 }) {
  const from = process.env.RESEND_FROM || 'AMF Life Formularz <onboarding@resend.dev>';

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text,
      html,
      attachments: [
        {
          filename,
          content: pdfBase64
        }
      ]
    })
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.message || `Resend HTTP ${res.status}`);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }

  /* Verify access token */
  const expectedHash = process.env.ACCESS_PASSWORD
    ? crypto.createHash('sha256').update(process.env.ACCESS_PASSWORD).digest('hex')
    : DEFAULT_PASS_HASH;

  const token = String(req.headers['x-auth-token'] || '').trim().toLowerCase();
  if (!token || token !== expectedHash) {
    return res.status(401).json({ ok: false, error: 'Brak autoryzacji. Zaloguj się ponownie.' });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const subject = String(body.subject || 'Zapotrzebowanie — AMF Life').slice(0, 200);
  const text = String(body.text || '').slice(0, 20000);
  const filename = sanitizeFilename(body.filename);
  const pdfBase64 = String(body.pdfBase64 || '').replace(/^data:application\/pdf;base64,/i, '').trim();

  if (!pdfBase64) {
    return res.status(400).json({ ok: false, error: 'Brak załącznika PDF w żądaniu.' });
  }

  const pdfBuffer = Buffer.from(pdfBase64, 'base64');
  if (pdfBuffer.length === 0 || pdfBuffer.length > MAX_PDF_BYTES) {
    return res.status(413).json({ ok: false, error: 'Plik PDF jest pusty lub przekracza limit 4 MB.' });
  }
  if (pdfBuffer.slice(0, 4).toString('ascii') !== '%PDF') {
    return res.status(400).json({ ok: false, error: 'Nieprawidłowy format pliku PDF.' });
  }

  const to = process.env.RECIPIENT_EMAIL || DEFAULT_RECIPIENT;
  const html = buildHtmlBody(body.meta, text);

  const hasSmtp = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const hasResend = Boolean(process.env.RESEND_API_KEY);

  if (!hasSmtp && !hasResend) {
    return res.status(503).json({
      ok: false,
      code: 'NOT_CONFIGURED',
      error: 'Serwer poczty nie jest jeszcze skonfigurowany w Vercel. Dodaj SMTP_HOST/SMTP_USER/SMTP_PASS lub RESEND_API_KEY w Settings → Environment Variables i zrób Redeploy.'
    });
  }

  try {
    if (hasSmtp) {
      await sendViaSmtp({ to, subject, text, html, filename, pdfBuffer });
    } else {
      await sendViaResend({ to, subject, text, html, filename, pdfBase64 });
    }
    return res.status(200).json({ ok: true, to, filename });
  } catch (err) {
    console.error('PDF email send error:', err);
    return res.status(502).json({
      ok: false,
      error: 'Nie udało się wysłać wiadomości e-mail: ' + (err && err.message ? err.message : 'Błąd SMTP/API')
    });
  }
};
