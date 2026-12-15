import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import type { ExerciseRow, Transferor } from './form3921';
// Unmodified https://www.irs.gov/pub/irs-pdf/f3921.pdf (April 2025). Wrangler bundles .bin as ArrayBuffer.
import template from './f3921.pdf.bin';

function printableDate(date: string) {
  const [year, month, day] = date.split('-');
  return `${month}/${day}/${year}`;
}

export async function formPdf(t: Transferor, r: ExerciseRow, copy: 'B' | 'C', corrected: boolean) {
  const doc = await PDFDocument.load(template);
  const acro = doc.catalog.getOrCreateAcroForm();
  acro.dict.delete(PDFName.of('XFA'));
  doc.catalog.delete(PDFName.of('Perms')); // original usage-rights signature no longer applies
  // Keep only the selected copy in both the interactive field tree and page tree.
  for (const [field] of acro.getAllFields()) {
    const name = field.getPartialName() || '';
    if (name.startsWith('Copy') && name !== 'CopyHeader[0]' && name !== `Copy${copy}[0]`) acro.removeField(field);
  }
  for (let i = 3; i >= 0; i--) {
    if (copy === 'B' ? i !== 1 && i !== 2 : i !== 3) doc.removePage(i);
  }
  const form = doc.getForm();
  const root = `topmostSubform[0].Copy${copy}[0].`;
  if (corrected) form.getCheckBox(root + (copy === 'B' ? 'CopyHeader[0].' : '') + 'c2_1[0]').check();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const address = r.address!.trim().split(/\r?\n|,\s*/).map(s => s.trim()).filter(Boolean);
  const values = [
    `${t.company}\n${t.address}`, t.ein, '', // Complete employee TIN offline, never submit it to the Worker.
    r.name, address[0], address.slice(1).join(', '), r.account,
    printableDate(r.grant_date), printableDate(r.effective_date), String(r.price), String(r.fmv), String(r.quantity),
  ];
  for (const [index, value] of values.entries()) {
    if (!value) continue;
    const column = index < 7 ? 'LeftColumn' : 'RghtCol';
    const field = form.getTextField(`${root}${column}[0].f2_${index + 1}[0]`);
    const { width, height } = field.acroField.getWidgets()[0].getRectangle();
    const lines = value.split(/\r?\n/);
    const widest = Math.max(...lines.map(line => font.widthOfTextAtSize(line, 1)));
    const size = Math.min(9, (width - 4) / widest, (height - 2) / (1.2 * lines.length));
    if (size < 6) throw new Error('Field too long');
    field.setFontSize(size);
    field.setText(value);
  }
  form.updateFieldAppearances(font);
  return doc.save();
}
