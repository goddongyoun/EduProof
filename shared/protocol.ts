import canonicalize from 'canonicalize';
import {
  Contract,
  FetchRequest,
  JsonRpcProvider,
  keccak256,
  toUtf8Bytes,
  verifyTypedData
} from 'ethers';
import { z } from 'zod';

const bytes32 = z.string().regex(/^0x[\da-fA-F]{64}$/);
const address = z.string().regex(/^0x[\da-fA-F]{40}$/);
const text = z.string().min(1).max(160);
export const payloadSchema = z
  .object({
    version: z.literal('eduproof/2'),
    credentialId: bytes32,
    kind: z.literal('GraduationCredential'),
    issuer: z.object({ id: bytes32, name: text, signer: address }).strict(),
    subject: z
      .object({
        studentId: text,
        name: text,
        department: text,
        degree: text,
        graduationDate: z.string().date(),
        holderAddress: address
      })
      .strict(),
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    salt: bytes32,
    chain: z
      .object({ chainId: z.number().int().positive(), registry: address, deploymentId: bytes32 })
      .strict()
  })
  .strict();

export const credentialSchema = z
  .object({
    payload: payloadSchema,
    proof: z
      .object({ type: z.literal('EIP712'), signature: z.string().regex(/^0x[\da-fA-F]{130}$/) })
      .strict()
  })
  .strict();

export type CredentialPayload = z.infer<typeof payloadSchema>;
export const CREDENTIAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const isExpired = (payload: Pick<CredentialPayload, 'expiresAt'>, now = Date.now()) =>
  Date.parse(payload.expiresAt) <= now;
export type Credential = z.infer<typeof credentialSchema>;
export type ChainConfig = {
  rpcUrl: string;
  chainId: number;
  registry: string;
  deploymentId: string;
};
export type CheckState = 'pass' | 'fail' | 'unknown';
export type VerificationCheck = { key: string; label: string; state: CheckState; detail: string };
export type VerificationResult = {
  status: 'valid' | 'invalid' | 'unavailable';
  title: string;
  checks: VerificationCheck[];
  checkedAt: string;
  blockNumber?: number;
  credential?: Credential;
  digest?: string;
};

export const registryAbi = [
  'function deploymentId() view returns (bytes32)',
  'function owner() view returns (address)',
  'function addIssuer(bytes32,string,address)',
  'function setIssuerActive(bytes32,bool)',
  'function issue(bytes32,bytes32)',
  'function revoke(bytes32)',
  'function getIssuer(bytes32) view returns (tuple(string name,address signer,bool active))',
  'function getRecord(bytes32) view returns (tuple(bytes32 issuerId,address signer,bytes32 digest,uint64 registeredAt,uint64 revokedAt))',
  'event CredentialIssued(bytes32 indexed credentialId,bytes32 indexed issuerId,bytes32 digest)',
  'event CredentialRevoked(bytes32 indexed credentialId,bytes32 indexed issuerId)'
];

export function digestPayload(payload: CredentialPayload): string {
  return keccak256(toUtf8Bytes(canonicalize(payload)!));
}

export function signingData(payload: CredentialPayload) {
  return {
    domain: {
      name: 'EduProof',
      version: '1',
      chainId: payload.chain.chainId,
      verifyingContract: payload.chain.registry,
      salt: payload.chain.deploymentId
    },
    types: {
      Credential: [
        { name: 'credentialId', type: 'bytes32' },
        { name: 'digest', type: 'bytes32' }
      ]
    },
    value: { credentialId: payload.credentialId, digest: digestPayload(payload) }
  };
}

export function createProvider(rpcUrl: string) {
  const request = new FetchRequest(rpcUrl);
  request.timeout = 5000;
  return new JsonRpcProvider(request, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Does not call the school API. The verifier's own config is the trust anchor. */
export async function verifyCredential(
  input: unknown,
  config: ChainConfig,
  now = Date.now()
): Promise<VerificationResult> {
  const checks: VerificationCheck[] = [];
  const result: VerificationResult = {
    status: 'invalid',
    title: '증명서를 확인할 수 없습니다',
    checks,
    checkedAt: new Date().toISOString()
  };
  const check = (key: string, label: string, state: CheckState, detail: string) =>
    checks.push({ key, label, state, detail });
  const parsed = credentialSchema.safeParse(input);
  if (!parsed.success) {
    check(
      'format',
      '원본 형식',
      'fail',
      'EduProof 원본 JSON 형식이 아니거나 필수 항목이 올바르지 않습니다.'
    );
    return result;
  }
  const credential = parsed.data;
  result.credential = credential;
  const { payload, proof } = credential;
  check('format', '원본 형식', 'pass', '학생 키와 7일 유효기간을 포함한 EduProof v2 원본입니다.');

  if (
    payload.chain.chainId !== config.chainId ||
    !same(payload.chain.registry, config.registry) ||
    !same(payload.chain.deploymentId, config.deploymentId)
  ) {
    check(
      'network',
      '신뢰하는 등록소',
      'fail',
      '이 검증기가 사용하는 체인·등록소와 다릅니다. 로컬 체인 재시작 전 파일도 여기에 해당합니다.'
    );
    return result;
  }
  const signing = signingData(payload);
  const digest = signing.value.digest;
  result.digest = digest;
  try {
    const recovered = verifyTypedData(
      signing.domain,
      signing.types,
      signing.value,
      proof.signature
    );
    if (!same(recovered, payload.issuer.signer)) throw new Error('signature mismatch');
    check(
      'signature',
      '전자서명·내용',
      'pass',
      '학교 서명이 일치하고 서명 이후 원문이 변경되지 않았습니다.'
    );
  } catch {
    check(
      'signature',
      '전자서명·내용',
      'fail',
      '내용이 변경되었거나 발급기관의 서명이 올바르지 않습니다.'
    );
    result.title = '내용 또는 서명이 변경되었습니다';
    return result;
  }

  const provider = createProvider(config.rpcUrl);
  try {
    const network = await provider.getNetwork();
    if (Number(network.chainId) !== config.chainId) throw new Error('RPC network mismatch');
    const registry = new Contract(config.registry, registryAbi, provider);
    const block = await provider.getBlockNumber();
    result.blockNumber = block;
    const [instance, record, issuer] = await Promise.all([
      registry.deploymentId({ blockTag: block }),
      registry.getRecord(payload.credentialId, { blockTag: block }),
      registry.getIssuer(payload.issuer.id, { blockTag: block })
    ]);
    if (!same(instance, config.deploymentId)) throw new Error('Deployment changed');
    const issued = record.registeredAt > 0n;
    const issuerMatch =
      issued &&
      same(record.issuerId, payload.issuer.id) &&
      same(record.signer, payload.issuer.signer) &&
      same(issuer.signer, payload.issuer.signer) &&
      issuer.name === payload.issuer.name;
    check(
      'issuer',
      '발급기관 승인',
      issuerMatch ? 'pass' : 'fail',
      issuerMatch
        ? '등록 당시 승인된 학교의 키로 발급되었습니다.'
        : '승인된 학교의 발급 기록을 확인할 수 없습니다.'
    );
    const digestMatch = issued && same(record.digest, digest);
    check(
      'anchor',
      '블록체인 등록',
      digestMatch ? 'pass' : 'fail',
      digestMatch
        ? `블록 #${block}에서 조회한 등록 해시가 원본과 일치합니다.`
        : issued
          ? '등록된 해시와 원본이 일치하지 않습니다.'
          : '블록체인에 등록되지 않은 증명서입니다.'
    );
    const revoked = record.revokedAt > 0n;
    const expired = isExpired(payload, now);
    const future = Date.parse(payload.issuedAt) > now + 60000;
    const validPeriod =
      Date.parse(payload.expiresAt) - Date.parse(payload.issuedAt) === CREDENTIAL_TTL_MS;
    check(
      'status',
      '현재 유효 상태',
      issued && !revoked && !expired && !future && validPeriod ? 'pass' : 'fail',
      !issued
        ? '발급 기록이 없습니다.'
        : revoked
          ? '블록체인에 취소 기록이 있는 증명서입니다.'
          : expired
            ? '증명서 유효기간이 지났습니다.'
            : future
              ? '발급일이 미래로 설정되어 있습니다.'
              : !validPeriod
                ? '발급일부터 정확히 7일인 유효기간이 아닙니다.'
                : '취소되지 않았으며 발급 후 7일 이내입니다.'
    );
    result.status = checks.every((c) => c.state === 'pass') ? 'valid' : 'invalid';
    result.title =
      result.status === 'valid'
        ? '유효한 졸업증명서입니다'
        : revoked
          ? '취소된 증명서입니다'
          : expired
            ? '만료된 증명서입니다'
            : '증명서 검증에 실패했습니다';
  } catch {
    result.status = 'unavailable';
    result.title = '현재 상태를 확인할 수 없습니다';
    check(
      'network',
      '블록체인 연결',
      'unknown',
      '로컬 블록체인 연결 또는 등록소 조회에 실패했습니다. 위조 여부를 판정한 결과가 아닙니다.'
    );
  } finally {
    provider.destroy();
  }
  return result;
}
