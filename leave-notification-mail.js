import PDFDocument from 'pdfkit';
import nodemailer from 'nodemailer';

const addressPattern = /^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/;
export function emailAddress(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length <= 254 && addressPattern.test(normalized) ? normalized : null;
}

export function approvalRecipients(recipients, includeApplicant, applicantEmail) {
  return [...new Set([...recipients, ...(includeApplicant ? [applicantEmail] : [])]
    .map(emailAddress).filter(Boolean))];
}

export async function leavePdf(details) {
  const doc = new PDFDocument({ size: 'A4', margin: 54 });
  doc.fontSize(22).text('Leave approval');
  doc.moveDown();
  for (const [label, value] of [
    ['Workflow reference', details.processId],
    ['Employee', details.employeeName],
    ['Employee code', details.employeeCode],
    ['Leave type', details.leaveType],
    ['From', details.fromDate],
    ['To', details.toDate],
    ['Units', details.units],
    ['Final approval date', details.approvedDate]
  ]) {
    doc.font('Helvetica-Bold').fontSize(11).text(label);
    doc.font('Helvetica').text(String(value ?? 'Unavailable')).moveDown(0.6);
  }
  const chunks = [];
  doc.end();
  for await (const chunk of doc) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function smtpSettings() {
  return {
    host: process.env.SAGE_LEAVE_SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SAGE_LEAVE_SMTP_PORT || 465),
    from: process.env.SAGE_LEAVE_SMTP_FROM || 'brightonbanda13@gmail.com',
    user: process.env.SAGE_LEAVE_SMTP_USER || "brightonbanda13@gmail.com",
    password: process.env.SAGE_LEAVE_SMTP_PASSWORD || "tswk aufu lkep qpcs"
  };
}

let transport;
export function mailConfigured() {
  const { host, from, user, password } = smtpSettings();
  return Boolean(host && emailAddress(from) && Boolean(user) === Boolean(password));
}

export async function deliverApproval(recipient, details) {
  const { host, port, from, user, password } = smtpSettings();
  if (!transport) {
    transport = nodemailer.createTransport({
      host, port, secure: port === 465, requireTLS: port !== 465,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 30000,
      auth: user ? { user, pass: password } : undefined
    });
  }
  const pdf = await leavePdf(details);
  await transport.sendMail({
    from, to: recipient,
    subject: 'Leave approved - reference ' + details.processId,
    text: 'The leave application has been fully approved in Sage. The approval details are attached.',
    attachments: [{ filename: 'leave-approval-' + details.processId + '.pdf', content: pdf, contentType: 'application/pdf' }]
  });
}
