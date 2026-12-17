const PDFDocument = require('pdfkit');

const REGULAR = require.resolve('../../assets/fonts/Sarabun-Regular.ttf');
const BOLD = require.resolve('../../assets/fonts/Sarabun-Bold.ttf');

const MARGIN = 50;
const RIGHT = 545; // A4 595 - 50
const WIDTH = RIGHT - MARGIN;

/**
 * Renders the printed leave form: แบบใบลาป่วย ลากิจส่วนตัว ลาคลอดบุตร (sick/personal) or แบบใบลาพักผ่อน (vacation),
 * following the layout of the organisation's own forms on ONE A4 page (a second page lists the whole approval committee,
 * "ตอนที่ 4 คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ", when the request has one). `form` is built by leaveRequestService.form():
 * every value is already a display string; signatures are PNG buffers or null. A missing value prints as a dotted blank.
 */
function renderLeaveRequestPdf(form) {
  return new Promise((resolve, reject) => {
    // The bottom margin is small on purpose: every position below is absolute, and pdfkit would otherwise start a
    // new page for any text that lands inside a large bottom margin.
    const doc = new PDFDocument({ size: 'A4', margins: { top: 30, bottom: 8, left: MARGIN, right: 50 }, compress: true, info: { Title: form.title } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    try {
      doc.registerFont('S', REGULAR);
      doc.registerFont('SB', BOLD);
      draw(doc, form);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

function draw(doc, f) {
  const text = (value, x, y, o = {}) => {
    doc.font(o.bold ? 'SB' : 'S').fontSize(o.size || 13).text(String(value ?? ''), x, y, { lineBreak: false, ...o });
  };
  const dotted = (x1, x2, y) => doc.save().lineWidth(0.5).dash(1, { space: 2 }).moveTo(x1, y).lineTo(x2, y).stroke().restore();
  /** label, then the value on a dotted line that runs to `x + width`. */
  const field = (label, value, x, y, width, size = 13) => {
    const lw = label ? doc.font('S').fontSize(size).widthOfString(label) + 4 : 0;
    if (label) text(label, x, y, { size });
    dotted(x + lw, x + width, y + 15);
    if (value !== null && value !== undefined && value !== '') text(value, x + lw + 2, y, { size, width: x + width - (x + lw) - 2, ellipsis: true });
  };
  const radio = (label, selected, x, y, size = 13) => {
    doc.save().lineWidth(0.8).circle(x + 5, y + 8, 5).stroke().restore();
    if (selected) doc.save().circle(x + 5, y + 8, 3).fill('#000').restore();
    text(label, x + 14, y, { size });
    return x + 14 + doc.font('S').fontSize(size).widthOfString(label) + 8;
  };
  const sign = (png, x, y, w = 120, h = 34) => { if (png) doc.image(png, x, y, { fit: [w, h] }); };

  text(f.title, MARGIN, 36, { bold: true, size: 17, width: WIDTH, align: 'center', underline: true });
  field('เขียนที่', f.writtenAt, 250, 68, 295);
  field('วันที่', f.dateParts.day, 280, 88, 62);
  field('เดือน', f.dateParts.month, 350, 88, 105);
  field('พ.ศ.', f.dateParts.year, 462, 88, 83);

  text('เรื่อง', MARGIN, 116, { bold: true });
  field('', f.subject, MARGIN + 34, 116, 300);
  field('เรียน', f.addressee, MARGIN, 140, WIDTH);
  field('ข้าพเจ้า', f.name, MARGIN, 166, 245);
  text('ลูกจ้างจ้างเหมา ตำแหน่ง', 300, 166);
  field('', f.position, 424, 166, 121);
  field('สังกัด', f.department, MARGIN, 190, WIDTH);

  let y = 218;
  if (f.kind === 'vacation') {
    field('มีวันลาพักผ่อนประจำปีนี้', f.entitlementDays, MARGIN, y, 190);
    text('วันทำการ ขอลาพักผ่อน', 246, y);
    field('ตั้งแต่วันที่', f.startLabel, 372, y, 173);
    y += 24;
    field('ถึงวันที่', f.endLabel, MARGIN, y, 200);
    field('มีกำหนด', f.days, 256, y, 92);
    text('วัน ในระหว่างลาพักผ่อนจะติดต่อข้าพเจ้าได้ที่', 350, y, { size: 11 });
  } else {
    radio('ป่วย', f.leaveType === 'sick', MARGIN + 40, y);
    text('เนื่องจาก', MARGIN + 100, y);
    field('', f.leaveType === 'sick' ? f.reason : '', MARGIN + 150, y, WIDTH - 150);
    y += 22;
    text('ขอลา', MARGIN, y);
    radio('กิจส่วนตัว', f.leaveType === 'personal', MARGIN + 40, y);
    field('', f.leaveType === 'personal' ? f.reason : '', MARGIN + 150, y, WIDTH - 150);
    y += 22;
    radio('คลอดบุตร', false, MARGIN + 40, y);
    field('', '', MARGIN + 150, y, WIDTH - 150);
    y += 24;
    field('ตั้งแต่วันที่', f.startLabel, MARGIN, y, 215);
    field('ถึงวันที่', f.endLabel, 270, y, 200);
    field('มีกำหนด', f.days, 474, y, 52);
    text('วัน', 529, y);
    y += 23;
    text('ข้าพเจ้าได้ลา', MARGIN, y);
    let rx = radio('ป่วย', f.leaveType === 'sick', MARGIN + 72, y);
    rx = radio('กิจส่วนตัว', f.leaveType === 'personal', rx, y);
    rx = radio('คลอดบุตร', false, rx, y);
    field('ครั้งสุดท้ายตั้งแต่วันที่', f.last.from, rx, y, RIGHT - rx, 12);
    y += 23;
    field('ถึงวันที่', f.last.to, MARGIN, y, 195, 12);
    field('มีกำหนด', f.last.days, 250, y, 95, 12);
    text('วัน ในระหว่างลาจะติดต่อข้าพเจ้าได้ที่', 352, y, { size: 12 });
  }
  y += 23;
  field('', f.contactAddress, MARGIN, y, WIDTH);
  y += 23;
  field('หมายเลขโทรศัพท์', f.contactPhone, MARGIN, y, 300);
  y += 30;
  text('ขอแสดงความนับถือ', MARGIN, y, { width: WIDTH, align: 'center' });
  y += 20;
  sign(f.requesterSignature, 310, y, 130, 36);
  y += 38;
  field('ลงชื่อ', '', 270, y, 230);
  text(`(${f.name ?? ''})`, 270, y + 19, { width: 230, align: 'center', size: 12 });

  // ---- statistics (left) and supervisor opinion (right)
  const top = y + 52;
  const vacation = f.kind === 'vacation';
  text(`สถิติการลาในปีงบประมาณ ${f.fiscalYearBe}`, MARGIN, top, { bold: true, size: 12 });
  const colW = vacation ? [80, 80, 80] : [78, 54, 54, 54];
  const head = vacation ? ['ลามาแล้ว\nวันทำการ', 'ลาครั้งนี้\nวันทำการ', 'รวมเป็น\nวันทำการ'] : ['ประเภทการลา', 'ลามาแล้ว', 'ลาครั้งนี้', 'รวมเป็น'];
  const headH = vacation ? 34 : 22;
  const rowH = vacation ? 34 : 20;
  const cell = (str, cx, cy, w, h, bold) => {
    doc.rect(cx, cy, w, h).lineWidth(0.6).stroke();
    doc.font(bold ? 'SB' : 'S').fontSize(10.5).text(String(str), cx + 2, cy + (h > 28 ? 5 : 3), { width: w - 4, align: 'center', height: h - 4 });
  };
  let ty = top + 20;
  let cx = MARGIN;
  head.forEach((h, i) => { cell(h, cx, ty, colW[i], headH, true); cx += colW[i]; });
  ty += headH;
  for (const r of f.statsRows) {
    cx = MARGIN;
    r.forEach((v, i) => { cell(v, cx, ty, colW[i], rowH, false); cx += colW[i]; });
    ty += rowH;
  }

  const rx = 300;
  text('ความเห็นของผู้บังคับบัญชา', rx, top, { bold: true, underline: true });
  const opinion = [f.opinion.decisionLabel, f.opinion.note].filter(Boolean).join(' — ');
  doc.font('S').fontSize(12).text(opinion, rx, top + 20, { width: 245, height: 32 });
  dotted(rx, RIGHT, top + 33);
  dotted(rx, RIGHT, top + 51);
  sign(f.opinion.signature, rx + 60, top + 54, 120, 30);
  field('ลงชื่อ', '', rx + 20, top + 82, 225, 12);
  text(`(${f.opinion.name ?? ''})`, rx + 20, top + 99, { width: 225, align: 'center', size: 12 });
  text(f.opinion.dateLabel ?? '', rx + 20, top + 113, { width: 225, align: 'center', size: 12 });

  // ---- checker (left) and order (right)
  const by = top + 142;
  sign(f.checker.signature, MARGIN + 25, by, 120, 30);
  field('ลงชื่อ', '', MARGIN, by + 28, 235, 12);
  text('ผู้ตรวจสอบ', MARGIN + 188, by + 28, { size: 12 });
  field('ตำแหน่ง', f.checker.position, MARGIN, by + 50, 245, 12);
  field('วันที่', f.checker.dateLabel, MARGIN, by + 72, 245, 12);

  text('คำสั่ง', rx, by - 6, { bold: true, underline: true });
  const ox = radio('อนุญาต', f.director.decision === 'approved', rx + 40, by - 6);
  radio('ไม่อนุญาต', f.director.decision === 'rejected', ox + 20, by - 6);
  doc.font('S').fontSize(12).text(f.director.note || '', rx + 40, by + 14, { width: 205, height: 30 });
  dotted(rx + 40, RIGHT, by + 27);
  dotted(rx + 40, RIGHT, by + 45);
  sign(f.director.signature, rx + 70, by + 46, 120, 30);
  field('ลงชื่อ', '', rx + 20, by + 76, 225, 12);
  text(`(${f.director.name ?? ''})`, rx + 20, by + 93, { width: 225, align: 'center', size: 12 });
  text(f.director.dateLabel ?? '', rx + 20, by + 107, { width: 225, align: 'center', size: 12 });

  text(f.footer, MARGIN, 812, { size: 9, width: WIDTH, align: 'center' });
  if (f.committee) drawCommittee(doc, f);
}

/** Page 2: the committee the request was filed against, with each role's result and signature. */
function drawCommittee(doc, f) {
  doc.addPage();
  const text = (value, x, y, o = {}) => {
    doc.font(o.bold ? 'SB' : 'S').fontSize(o.size || 12).text(String(value ?? ''), x, y, { lineBreak: false, ...o });
  };
  text('ตอนที่ 4 คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ', MARGIN, 40, { bold: true, size: 15, width: WIDTH, align: 'center', underline: true });
  text(`${f.name ?? ''} · ${f.subject ?? ''} ${f.startLabel}${f.endLabel !== f.startLabel ? ` – ${f.endLabel}` : ''} (${f.days} วัน)`, MARGIN, 64, { width: WIDTH, align: 'center', size: 11 });
  const widths = [24, 134, 118, 50, 80, 89];
  const heads = ['ที่', 'ชื่อ - สกุล / ตำแหน่ง', 'ตำแหน่งการอนุญาต', 'รูปแบบ', 'ผลการพิจารณา', 'ลายมือชื่อ'];
  const cell = (str, x, y, w, h, o = {}) => {
    doc.rect(x, y, w, h).lineWidth(0.6).stroke();
    doc.font(o.bold ? 'SB' : 'S').fontSize(o.size || 11).text(String(str ?? ''), x + 3, y + 4, { width: w - 6, height: h - 6, align: o.align || 'left' });
  };
  let y = 92;
  let x = MARGIN;
  heads.forEach((h, i) => { cell(h, x, y, widths[i], 22, { bold: true, align: 'center' }); x += widths[i]; });
  y += 22;
  f.committee.forEach((row, i) => {
    const h = 48;
    x = MARGIN;
    cell(i + 1, x, y, widths[0], h, { align: 'center' }); x += widths[0];
    cell(`${row.name}\n${row.position}`, x, y, widths[1], h); x += widths[1];
    cell(row.roleLabel, x, y, widths[2], h); x += widths[2];
    cell(row.format, x, y, widths[3], h, { align: 'center' }); x += widths[3];
    cell(`${row.result}${row.dateLabel ? `\n${row.dateLabel}` : ''}`, x, y, widths[4], h, { size: 10 }); x += widths[4];
    cell('', x, y, widths[5], h);
    if (row.signature) doc.image(row.signature, x + 4, y + 4, { fit: [widths[5] - 8, h - 8] });
    y += h;
  });
  text(f.footer, MARGIN, 812, { size: 9, width: WIDTH, align: 'center' });
}

module.exports = { renderLeaveRequestPdf };
