import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { Contract, ContractFactory, hexlify, id, randomBytes } from 'ethers';
import { compileContract } from '../scripts/compile';
import {
  createProvider,
  digestPayload,
  registryAbi,
  signingData,
  CREDENTIAL_TTL_MS,
  isExpired,
  verifyCredential,
  type Credential,
  type CredentialPayload
} from '../shared/protocol';
import type { Bootstrap, CredentialEntry, School, SessionUser, Student } from '../shared/types';
import {
  verificationLogAbi,
  type VerificationFlow,
  type VerificationReceipt
} from '../shared/holder';

export const schoolDefinitions = [
  {
    id: id('eduproof:deongsa'),
    name: '덩사대학교',
    englishName: 'DEONGSA UNIVERSITY',
    shortName: '덩사',
    accountIndex: 1
  },
  {
    id: id('eduproof:hanbit'),
    name: '한빛대학교',
    englishName: 'HANBIT UNIVERSITY',
    shortName: '한빛',
    accountIndex: 2
  }
];

export const students: Student[] = [
  {
    id: '2101371',
    schoolId: schoolDefinitions[0].id,
    name: '김민준',
    department: '소프트웨어학과',
    degree: '공학사',
    graduationDate: '2026-02-20',
    eligible: true
  },
  {
    id: '2102088',
    schoolId: schoolDefinitions[0].id,
    name: '이서윤',
    department: '경영학과',
    degree: '경영학사',
    graduationDate: '2026-02-20',
    eligible: true
  },
  {
    id: '2103156',
    schoolId: schoolDefinitions[0].id,
    name: '이도윤',
    department: '컴퓨터공학과',
    degree: '공학사',
    graduationDate: '2026-02-20',
    eligible: true
  },
  {
    id: '2303162',
    schoolId: schoolDefinitions[0].id,
    name: '박지호',
    department: '소프트웨어학과',
    degree: '공학사',
    graduationDate: '2028-02-18',
    eligible: false
  },
  {
    id: '20210042',
    schoolId: schoolDefinitions[1].id,
    name: '정하은',
    department: '디자인학과',
    degree: '미술학사',
    graduationDate: '2026-02-27',
    eligible: true
  },
  {
    id: '20210086',
    schoolId: schoolDefinitions[1].id,
    name: '최유진',
    department: '정보보안학과',
    degree: '공학사',
    graduationDate: '2026-02-27',
    eligible: true
  }
];

export class ServiceError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export async function createService(
  options: {
    rpcUrl?: string;
    dataDir?: string;
    publicDir?: string;
    seed?: boolean;
    now?: () => number;
  } = {}
) {
  const rpcUrl = options.rpcUrl ?? 'http://127.0.0.1:8545';
  const dataDir = options.dataDir ?? '.data';
  const now = options.now ?? Date.now;
  const provider = createProvider(rpcUrl);
  provider.pollingInterval = 100;
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== 31337)
    throw new Error('EduProof 데모는 chainId 31337 로컬 체인에서만 실행됩니다.');
  await mkdir(dataDir, { recursive: true });
  const statePath = join(dataDir, 'state.json');
  let state: Bootstrap | undefined;
  try {
    const stored = JSON.parse(await readFile(statePath, 'utf8')) as Bootstrap;
    if ((await provider.getCode(stored.chain.registry)) !== '0x') {
      const registered = new Contract(stored.chain.registry, registryAbi, provider);
      if ((await registered.deploymentId()) === stored.chain.deploymentId) state = stored;
    }
  } catch (error) {
    // Missing local state is expected on first launch. Malformed state is kept as a backup.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      try {
        await rename(statePath, join(dataDir, `state-backup-${Date.now()}.json`));
      } catch {
        /* no file to back up */
      }
    }
  }

  async function newDemoState(): Promise<Bootstrap> {
    const artifact = await compileContract();
    const owner = await provider.getSigner(0);
    const instanceId = hexlify(randomBytes(32));
    const contract = await new ContractFactory(artifact.abi, artifact.bytecode, owner).deploy(
      instanceId
    );
    await contract.waitForDeployment();
    const registry = await contract.getAddress();
    const schools: School[] = [];
    for (const definition of schoolDefinitions) {
      const signer = await (await provider.getSigner(definition.accountIndex)).getAddress();
      await (
        await contract.getFunction('addIssuer')(definition.id, definition.name, signer)
      ).wait();
      schools.push({ ...definition, signer });
    }
    return {
      schools,
      students: structuredClone(students),
      credentials: [],
      activity: [],
      chain: { rpcUrl, chainId: 31337, registry, deploymentId: instanceId },
      blockNumber: await provider.getBlockNumber(),
      startedAt: new Date().toISOString()
    };
  }
  const db = state ?? (await newDemoState());
  db.chain.rpcUrl = rpcUrl;
  async function deployVerificationLog(deploymentId: string) {
    const artifact = await compileContract('EduProofVerificationLog');
    const signer = await provider.getSigner(0);
    const log = await new ContractFactory(artifact.abi, artifact.bytecode, signer).deploy(
      deploymentId
    );
    await log.waitForDeployment();
    return log.getAddress();
  }
  if (!db.verificationLog) db.verificationLog = await deployVerificationLog(db.chain.deploymentId);
  db.verificationFlows ??= [];
  const save = async (next = db) => {
    await writeFile(`${statePath}.tmp`, JSON.stringify(next, null, 2));
    await rename(`${statePath}.tmp`, statePath);
  };
  const publishChainConfig = async (chain: Bootstrap['chain']) => {
    if (!options.publicDir) return;
    await mkdir(options.publicDir, { recursive: true });
    const configPath = join(options.publicDir, 'chain-config.json');
    await writeFile(`${configPath}.tmp`, JSON.stringify(chain, null, 2));
    await rename(`${configPath}.tmp`, configPath);
  };
  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation);
    queue = next.catch(() => undefined);
    return next;
  };

  async function recordVerification(
    credential: Credential,
    flowId: string,
    company: { id: string; name: string },
    stage: 1 | 2 | 3,
    evidence = '',
    requestExpiresAt?: string
  ): Promise<VerificationFlow> {
    return serialize(async () => {
      const digest = digestPayload(credential.payload);
      const flows = db.verificationFlows!;
      const existing = flows.find((flow) => flow.id === flowId);
      if (existing && (existing.companyId !== company.id || existing.digest !== digest))
        throw new ServiceError(403, '이 문서에 연결된 기업의 검증 기록이 아닙니다.');
      if ((!existing && stage !== 1) || (existing && existing.stages.length < stage - 1))
        throw new ServiceError(409, '앞 단계의 검증 기록이 필요합니다.');

      const commitment = id(
        JSON.stringify([
          'EduProof verification v1',
          db.chain.deploymentId,
          flowId,
          stage,
          digest,
          company.id,
          evidence
        ])
      );
      const recorded = existing?.stages[stage - 1];
      if (recorded) {
        if (recorded.commitment !== commitment)
          throw new ServiceError(409, '이미 다른 내용으로 기록한 단계입니다.');
        return existing!;
      }

      const verification = await verifyCredential(credential, db.chain, now());
      if (verification.status !== 'valid')
        throw new ServiceError(
          verification.status === 'unavailable' ? 503 : 400,
          verification.title
        );
      if (isExpired(credential.payload, now())) throw new ServiceError(400, '만료된 증명서입니다');
      if (requestExpiresAt && Date.parse(requestExpiresAt) <= now())
        throw new ServiceError(410, '제출 요청이 만료되었습니다. 기업에서 다시 요청하세요.');

      const log = new Contract(
        db.verificationLog!,
        verificationLogAbi,
        await provider.getSigner(0)
      );
      const filter = log.filters.VerificationRecorded(flowId, stage);
      let events;
      if (Number(await log.lastStage(flowId)) >= stage) {
        // Recover a mined transaction if saving its local receipt failed.
        events = await log.queryFilter(filter);
      } else {
        const receipt = await (await log.record(flowId, stage, commitment)).wait();
        if (!receipt || receipt.status !== 1) throw new Error('검증 거래를 확인하지 못했습니다.');
        events = receipt.logs;
      }
      const event = events.find(
        (candidate: { fragment?: { name: string } }) =>
          candidate.fragment?.name === 'VerificationRecorded'
      );
      if (!event || event.args.commitment !== commitment)
        throw new ServiceError(409, '이미 다른 내용으로 기록한 단계입니다.');
      const detail: VerificationReceipt = {
        txHash: event.transactionHash,
        blockNumber: event.blockNumber,
        at: new Date(Number(event.args.recordedAt) * 1000).toISOString(),
        commitment
      };
      const flow: VerificationFlow = {
        id: flowId,
        studentId: credential.payload.subject.studentId,
        studentName: credential.payload.subject.name,
        companyId: company.id,
        companyName: company.name,
        digest,
        stages: [...(existing?.stages ?? []), detail]
      };
      const next = {
        ...db,
        blockNumber: detail.blockNumber,
        verificationFlows: [flow, ...flows.filter((item) => item.id !== flowId)]
      };
      await save(next);
      Object.assign(db, next);
      return flow;
    });
  }

  async function issue(
    schoolId: string,
    studentId: string,
    demoExpired = false
  ): Promise<CredentialEntry> {
    return serialize(async () => {
      const school = db.schools.find((s) => s.id === schoolId);
      const student = db.students.find((s) => s.id === studentId && s.schoolId === schoolId);
      if (!school || !student) throw new ServiceError(404, '해당 학교의 학생을 찾을 수 없습니다.');
      if (!student.eligible)
        throw new ServiceError(400, '재학 중인 학생에게는 졸업증명서를 발급할 수 없습니다.');
      if (!student.holderAddress)
        throw new ServiceError(400, '학생이 먼저 로그인하여 제출용 키를 등록해야 합니다.');
      if (
        !demoExpired &&
        db.credentials.some(
          (c) => c.studentId === studentId && !c.revoked && !isExpired(c.credential.payload, now())
        )
      )
        throw new ServiceError(
          409,
          '이미 유효한 졸업증명서가 있습니다. 기존 증명서를 취소한 뒤 재발급하세요.'
        );
      const signer = await provider.getSigner(school.accountIndex);
      const issuedAt = now() - (demoExpired ? 8 * 24 * 60 * 60 * 1000 : 0);
      const payload: CredentialPayload = {
        version: 'eduproof/2',
        kind: 'GraduationCredential',
        credentialId: hexlify(randomBytes(32)),
        issuer: { id: school.id, name: school.name, signer: school.signer },
        subject: {
          studentId: student.id,
          name: student.name,
          department: student.department,
          degree: student.degree,
          graduationDate: student.graduationDate,
          holderAddress: student.holderAddress
        },
        issuedAt: new Date(issuedAt).toISOString(),
        expiresAt: new Date(issuedAt + CREDENTIAL_TTL_MS).toISOString(),
        salt: hexlify(randomBytes(32)),
        chain: {
          chainId: db.chain.chainId,
          registry: db.chain.registry,
          deploymentId: db.chain.deploymentId
        }
      };
      const signing = signingData(payload);
      const signature = await signer.signTypedData(signing.domain, signing.types, signing.value);
      const credential: Credential = { payload, proof: { type: 'EIP712', signature } };
      const contract = new Contract(db.chain.registry, registryAbi, signer);
      const tx = await contract.issue(payload.credentialId, digestPayload(payload));
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error('체인 등록을 확인하지 못했습니다.');
      const entry: CredentialEntry = {
        credential,
        studentId,
        schoolId,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber,
        revoked: false,
        demoExpired
      };
      db.credentials.unshift(entry);
      db.activity.unshift({
        id: hexlify(randomBytes(8)),
        type: 'issue',
        studentName: student.name,
        schoolName: school.name,
        at: payload.issuedAt,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber
      });
      db.blockNumber = receipt.blockNumber;
      await save();
      return entry;
    });
  }

  async function revoke(
    actor: SessionUser,
    credentialId: string,
    reason: string
  ): Promise<CredentialEntry> {
    if (actor.role === 'company')
      throw new ServiceError(403, '이 계정에는 해당 작업 권한이 없습니다.');
    return serialize(async () => {
      const entry = db.credentials.find((c) => c.credential.payload.credentialId === credentialId);
      if (!entry) throw new ServiceError(404, '증명서를 찾을 수 없습니다.');
      if (actor.role === 'university' && entry.schoolId !== actor.schoolId)
        throw new ServiceError(403, '자기 학교가 발급한 증명서만 취소할 수 있습니다.');
      if (actor.role === 'student' && entry.studentId !== actor.studentId)
        throw new ServiceError(403, '본인의 증명서만 취소할 수 있습니다.');
      if (entry.revoked) throw new ServiceError(409, '이미 취소한 증명서입니다.');
      // The registry accepts a revocation transaction from the original issuer.
      const school = db.schools.find((s) => s.id === entry.schoolId)!;
      const signer = await provider.getSigner(school.accountIndex);
      const contract = new Contract(db.chain.registry, registryAbi, signer);
      const receipt = await (await contract.revoke(credentialId)).wait();
      if (!receipt || receipt.status !== 1) throw new Error('취소 거래를 확인하지 못했습니다.');
      entry.revoked = true;
      entry.revokeReason = reason;
      entry.revokeTxHash = receipt.hash;
      entry.revokedAt = new Date().toISOString();
      db.activity.unshift({
        id: hexlify(randomBytes(8)),
        type: 'revoke',
        studentName: entry.credential.payload.subject.name,
        schoolName: school.name,
        at: entry.revokedAt,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber
      });
      db.blockNumber = receipt.blockNumber;
      await save();
      return entry;
    });
  }

  // Students register their own browser key before the school can issue a certificate.
  await save();
  await publishChainConfig(db.chain);
  return {
    state: db,
    provider,
    issue,
    revoke,
    recordVerification,
    async resetDemo() {
      return serialize(async () => {
        const next = await newDemoState();
        next.verificationLog = await deployVerificationLog(next.chain.deploymentId);
        next.verificationFlows = [];
        await publishChainConfig(next.chain);
        try {
          await save(next);
        } catch (error) {
          await publishChainConfig(db.chain);
          throw error;
        }
        Object.assign(db, next);
      });
    },
    async registerHolderKey(studentId: string, holderAddress: string) {
      return serialize(async () => {
        const student = db.students.find((s) => s.id === studentId);
        if (!student) throw new ServiceError(404, '학생을 찾을 수 없습니다.');
        if (
          student.holderAddress &&
          student.holderAddress.toLowerCase() !== holderAddress.toLowerCase()
        )
          throw new ServiceError(409, '이미 등록된 키가 있습니다. 등록한 브라우저에서 진행하세요.');
        student.holderAddress = holderAddress;
        await save();
        return student;
      });
    },
    async snapshot(): Promise<Bootstrap> {
      const blockNumber = await provider.getBlockNumber();
      return { ...db, blockNumber };
    },
    close() {
      provider.destroy();
    }
  };
}
