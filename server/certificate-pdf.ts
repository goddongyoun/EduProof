import { readFile } from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import {
  PDF_VERIFICATION_KEY,
  pdfVerificationValue,
  signCredentialPdf
} from '../shared/credential-pdf';
import type { Credential } from '../shared/protocol';
import type { Signer } from 'ethers';

let fontFile: Promise<Buffer> | undefined;
const date = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: 'long',
  day: 'numeric'
});
const clock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23'
});

export async function createCertificatePdf(credential: Credential, signer: Signer) {
  const { payload } = credential;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  fontFile ??= readFile(new URL('./assets/NanumMyeongjo-Regular.ttf', import.meta.url));
  const korean = await pdf.embedFont(await fontFile);
  const latin = await pdf.embedFont(StandardFonts.Helvetica);
  const mono = await pdf.embedFont(StandardFonts.Courier);
  const page = pdf.addPage([595.28, 841.89]);
  const { width, height } = page.getSize();
  const navy = rgb(0.08, 0.2, 0.26);
  const ink = rgb(0.12, 0.18, 0.19);
  const muted = rgb(0.32, 0.38, 0.39);
  const gold = rgb(0.6, 0.44, 0.21);
  const line = rgb(0.87, 0.87, 0.81);

  function put(text: string, x: number, y: number, size: number, font = korean, color = ink) {
    page.drawText(text, { x, y, size, font, color });
  }
  function centered(text: string, y: number, size: number, font = korean, color = ink) {
    put(text, (width - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color);
  }
  function rule(x1: number, x2: number, y: number, color = line) {
    page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 0.7, color });
  }
  function field(value: string, x: number, y: number, font: PDFFont) {
    const fontSize = Math.min(19, (350 / font.widthOfTextAtSize(value, 19)) * 19);
    put(value, x, y, fontSize, font);
  }

  pdf.setTitle('졸업증명서');
  pdf.setAuthor(payload.issuer.name);
  pdf.setCreator('EduProof');
  pdf.setLanguage('ko-KR');
  pdf.setCreationDate(new Date(payload.issuedAt));
  pdf.setModificationDate(new Date(payload.issuedAt));
  page.drawRectangle({
    x: 27,
    y: 27,
    width: width - 54,
    height: height - 54,
    borderColor: navy,
    borderWidth: 1.2
  });
  page.drawRectangle({
    x: 32,
    y: 32,
    width: width - 64,
    height: height - 64,
    borderColor: gold,
    borderWidth: 0.5
  });
  centered('E D U P R O O F', 754, 11, latin, navy);
  centered(payload.issuer.name, 719, 19, korean, navy);
  rule(72, width - 72, 693, gold);
  centered('졸 업 증 명 서', 631, 37, korean, navy);
  centered('CERTIFICATE OF GRADUATION', 605, 10, latin, muted);

  const { subject } = payload;
  const fields: [string, string, PDFFont][] = [
    ['성명', subject.name, korean],
    ['학번', subject.studentId, latin],
    ['학과', subject.department, korean],
    ['학위', subject.degree, korean],
    ['졸업일', date.format(new Date(subject.graduationDate + 'T00:00:00+09:00')), korean]
  ];
  for (const [i, [label, value, font]] of fields.entries()) {
    const y = 547 - 38 * i;
    put(label, 88, y, 14, korean, muted);
    field(value, 178, y - 1, font);
    rule(86, width - 86, y - 13);
  }
  centered('위 사람은 본 대학교의 소정의 과정을 이수하고', 341, 16);
  centered('졸업하였음을 증명합니다.', 312, 16);
  centered(date.format(new Date(payload.issuedAt)), 260, 16);
  centered(payload.issuer.name + ' 총장', 208, 23, korean, navy);
  page.drawCircle({ x: 462, y: 220, size: 26, borderColor: gold, borderWidth: 0.7 });
  page.drawCircle({ x: 462, y: 220, size: 22, borderColor: gold, borderWidth: 0.4 });
  put('전자서명', 443, 217, 9, korean, gold);

  rule(72, width - 72, 168, gold);
  put('검증 유효기간', 73, 141, 11, korean, muted);
  put(clock.format(new Date(payload.expiresAt)) + ' (KST)', 159, 141, 11, latin, ink);
  put('증명서 ID', 73, 118, 11, korean, muted);
  put(payload.credentialId, 159, 118, 8.1, mono, ink);
  centered(
    'EduProof에서 이 PDF 원본을 업로드해 현재 상태를 확인할 수 있습니다.',
    85,
    11,
    korean,
    muted
  );
  centered('학교 프로젝트 시연용 · 가상 학적 증명서', 61, 10, korean, muted);

  pdf.catalog.set(PDFName.of(PDF_VERIFICATION_KEY), PDFString.of(pdfVerificationValue(credential)));
  const bytes = await pdf.save({ useObjectStreams: false });
  return signCredentialPdf(bytes, credential, ({ domain, types, value }) =>
    signer.signTypedData(domain, types, value)
  );
}
