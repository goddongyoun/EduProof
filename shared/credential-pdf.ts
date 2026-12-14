import { decodeBase64, encodeBase64, keccak256, toUtf8Bytes, verifyTypedData } from 'ethers';
import {
  credentialSchema,
  signingData,
  verifyCredential,
  type ChainConfig,
  type Credential,
  type VerificationResult
} from './protocol';

export const PDF_VERIFICATION_KEY = 'EduProofVerification';
export const MAX_CERTIFICATE_BYTES = 4 * 1024 * 1024;
const prefix = `/${PDF_VERIFICATION_KEY} (EduProof1.`;
const emptySignature = '0'.repeat(130);

export function hasPdfHeader(bytes: Uint8Array): boolean {
  return (
    bytes[0] === 37 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 70 && bytes[4] === 45
  );
}

export function pdfVerificationValue(credential: Credential): string {
  const encoded = encodeBase64(toUtf8Bytes(JSON.stringify(credential)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  return `EduProof1.${encoded}.${emptySignature}`;
}

function pdfEnvelope(bytes: Uint8Array) {
  if (bytes.length > MAX_CERTIFICATE_BYTES) throw new Error('PDF 파일이 너무 큽니다.');
  // Latin-1 keeps text positions aligned with byte offsets, even inside binary streams.
  const text = new TextDecoder('latin1').decode(bytes);
  if (!hasPdfHeader(bytes)) throw new Error('PDF 파일 형식이 올바르지 않습니다.');
  const start = text.indexOf(prefix);
  if (start === -1 || text.indexOf(prefix, start + prefix.length) !== -1)
    throw new Error('EduProof 검증 데이터가 포함된 PDF 원본을 선택하세요.');
  const value = /^([A-Za-z0-9_-]{1,20000})\.([a-fA-F0-9]{130})\)/.exec(
    text.slice(start + prefix.length)
  );
  if (!value) throw new Error('PDF에 들어 있는 검증 데이터가 올바르지 않습니다.');
  return {
    encoded: value[1],
    signature: value[2],
    offset: start + prefix.length + value[1].length + 1
  };
}

function pdfSigningData(bytes: Uint8Array, credential: Credential, offset: number) {
  const unsigned = new Uint8Array(bytes);
  // The signature occupies a fixed-width field. Every other byte is signed.
  unsigned.fill(48, offset, offset + emptySignature.length);
  return {
    domain: signingData(credential.payload).domain,
    types: {
      CredentialPdf: [
        { name: 'credentialId', type: 'bytes32' },
        { name: 'fileHash', type: 'bytes32' }
      ]
    },
    value: { credentialId: credential.payload.credentialId, fileHash: keccak256(unsigned) }
  };
}

export async function signCredentialPdf(
  bytes: Uint8Array,
  credential: Credential,
  sign: (data: ReturnType<typeof pdfSigningData>) => Promise<string>
): Promise<Uint8Array> {
  const { offset, signature } = pdfEnvelope(bytes);
  if (signature !== emptySignature) throw new Error('PDF signature slot is not empty.');
  const signed = await sign(pdfSigningData(bytes, credential, offset));
  if (!/^0x[a-fA-F0-9]{130}$/.test(signed)) throw new Error('Invalid PDF signature.');
  bytes.set(toUtf8Bytes(signed.slice(2)), offset);
  return bytes;
}

export async function verifyCredentialPdf(
  bytes: Uint8Array,
  config: ChainConfig,
  now = Date.now()
): Promise<VerificationResult> {
  let credential: Credential;
  let pdfSignature: ReturnType<typeof pdfSigningData>;
  let signature: string;
  try {
    const envelope = pdfEnvelope(bytes);
    const json = new TextDecoder('utf-8', { fatal: true }).decode(
      decodeBase64(envelope.encoded.replaceAll('-', '+').replaceAll('_', '/'))
    );
    credential = credentialSchema.parse(JSON.parse(json));
    pdfSignature = pdfSigningData(bytes, credential, envelope.offset);
    signature = '0x' + envelope.signature;
  } catch (error) {
    const detail =
      error instanceof Error && error.message.includes('PDF')
        ? error.message
        : 'PDF 안의 증명 데이터가 올바르지 않습니다.';
    return {
      status: 'invalid',
      title: '검증 가능한 PDF 원본이 아닙니다',
      checkedAt: new Date(now).toISOString(),
      checks: [{ key: 'pdf', label: 'PDF 원본', state: 'fail', detail }]
    };
  }
  try {
    const signer = verifyTypedData(
      pdfSignature.domain,
      pdfSignature.types,
      pdfSignature.value,
      signature
    );
    if (signer.toLowerCase() !== credential.payload.issuer.signer.toLowerCase())
      throw new Error('PDF signature mismatch');
  } catch {
    return {
      status: 'invalid',
      title: 'PDF 파일이 변경되었습니다',
      checkedAt: new Date(now).toISOString(),
      checks: [
        {
          key: 'pdf',
          label: 'PDF 파일 무결성',
          state: 'fail',
          detail: '발급기관의 PDF 서명이 일치하지 않습니다. 내려받은 원본으로 검증하세요.'
        }
      ]
    };
  }
  const result = await verifyCredential(credential, config, now);
  result.checks.unshift({
    key: 'pdf',
    label: 'PDF 파일 무결성',
    state: 'pass',
    detail: 'PDF에 기록된 서명이 파일 내용과 일치합니다.'
  });
  return result;
}
