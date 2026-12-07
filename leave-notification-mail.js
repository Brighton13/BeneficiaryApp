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

let transport;
export function mailConfigured() {
  return Boolean(process.env.SAGE_LEAVE_SMTP_HOST && emailAddress(process.env.SAGE_LEAVE_SMTP_FROM) &&
    (Boolean(process.env.SAGE_LEAVE_SMTP_USER) === Boolean(process.env.SAGE_LEAVE_SMTP_PASSWORD)));
}

export async function deliverApproval(recipient, details) {
  if (!transport) {
    const port = Number(process.env.SAGE_LEAVE_SMTP_PORT || 465);
    transport = nodemailer.createTransport({
      host: process.env.SAGE_LEAVE_SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465, requireTLS: port !== 465,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 30000,
      auth: process.env.SAGE_LEAVE_SMTP_USER || "brightonbanda13@gmail.com" ? {
        user: process.env.SAGE_LEAVE_SMTP_USER, pass: process.env.SAGE_LEAVE_SMTP_PASSWORD || "tswk aufu lkep qpcs"
      } : undefined
    });
  }
  const pdf = await leavePdf(details);
  await transport.sendMail({
    from: process.env.SAGE_LEAVE_SMTP_FROM, to: recipient,
    subject: 'Leave approved - reference ' + details.processId,
    text: 'The leave application has been fully approved in Sage. The approval details are attached.',
    attachments: [{ filename: 'leave-approval-' + details.processId + '.pdf', content: pdf, contentType: 'application/pdf' }]
  });
}
