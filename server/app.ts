import express from 'express';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { keccak256, verifyMessage } from 'ethers';
import { createAuth, demoAccounts } from './auth';
import { ServiceError, type createService } from './service';
import type { SessionUser } from '../shared/types';
import {
  credentialSchema,
  digestPayload,
  verifyCredential,
  type Credential
} from '../shared/protocol';
import { holderMessage, type Presentation, type VerificationFlow } from '../shared/holder';
import { createCertificatePdf } from './certificate-pdf';
import { MAX_CERTIFICATE_BYTES, verifyCredentialPdf } from '../shared/credential-pdf';

type Service = Awaited<ReturnType<typeof createService>>;
export function createApp(service: Service, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const app = express();
  const auth = createAuth(now);
  let resetting = false;
  const keyChallenges = new Map<string, { message: string; expires: number }>();
  type StoredPresentation = Presentation & {
    credential: Credential;
    flowId: string;
    signature?: string;
    recording?: boolean;
  };
  const presentations = new Map<string, StoredPresentation>();
  const flowIdSchema = z.string().regex(/^0x[\da-f]{64}$/);
  const user = (res: express.Response) => res.locals.user as SessionUser;
  const requireRole = (res: express.Response, role: SessionUser['role']) => {
    const current = user(res);
    if (current.role !== role)
      throw new ServiceError(403, '이 계정에는 해당 작업 권한이 없습니다.');
    return current;
  };
  const canRead = (u: SessionUser, entry: Service['state']['credentials'][number]) =>
    u.role === 'university'
      ? u.schoolId === entry.schoolId
      : u.role === 'student' && u.studentId === entry.studentId;
  const view = (p: StoredPresentation): Presentation => ({
    challenge: p.challenge,
    studentName: p.studentName,
    holderAddress: p.holderAddress,
    status: p.status,
    verifiedAt: p.verifiedAt
  });
  const presentation = (id: string, u: SessionUser) => {
    const p = presentations.get(id);
    if (!p) throw new ServiceError(404, '제출 요청을 찾을 수 없습니다.');
    if (
      !(u.role === 'company' && p.challenge.verifierId === u.id) &&
      !(u.role === 'student' && p.credential.payload.subject.studentId === u.studentId)
    )
      throw new ServiceError(403, '본인에게 연결된 제출 요청만 볼 수 있습니다.');
    return p;
  };
  const requirePendingTime = (p: StoredPresentation) => {
    if (Date.parse(p.challenge.expiresAt) <= now())
      throw new ServiceError(410, '제출 요청이 만료되었습니다. 기업에서 다시 요청하세요.');
  };
  app.disable('x-powered-by');
  app.use(express.json({ limit: '128kb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const pdfUpload =
        req.method === 'POST' && req.path === '/verification-flows' && req.is('application/pdf');
      if (!pdfUpload && !req.is('application/json'))
        throw new ServiceError(415, '지원하는 요청 형식이 아닙니다.');
      const origin = req.get('origin');
      if (origin && new URL(origin).host !== req.get('host'))
        throw new ServiceError(403, '다른 사이트의 요청은 허용하지 않습니다.');
    }
    next();
  });
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', mode: 'classroom-demo' }));
  app.get('/api/auth/accounts', (_req, res) => res.json(demoAccounts));
  app.post('/api/auth/login', (req, res) => {
    const body = z
      .object({ username: z.string().min(1).max(80), password: z.string().min(1).max(128) })
      .strict()
      .parse(req.body);
    res.json(auth.login(req, res, body.username, body.password));
  });
  app.post('/api/auth/logout', (req, res) => {
    auth.logout(req, res);
    res.json({ ok: true });
  });
  app.use('/api', auth.require);
  app.use('/api', (_req, _res, next) => {
    if (resetting)
      throw new ServiceError(409, '시연을 초기화하는 중입니다. 잠시 뒤 다시 시도하세요.');
    next();
  });
  app.get('/api/auth/me', (_req, res) => res.json(auth.current(res)));
  app.post('/api/demo/account', (req, res) => {
    const selection = z
      .union([
        z.object({ accountId: z.string().min(1).max(80) }).strict(),
        z.object({ role: z.enum(['university', 'student', 'company']) }).strict()
      ])
      .parse(req.body);
    res.json(auth.switchDemoAccount(res, selection));
  });
  app.post('/api/demo/reset', async (req, res) => {
    auth.requireAdmin(res);
    z.object({}).strict().parse(req.body);
    resetting = true;
    try {
      await service.resetDemo();
      presentations.clear();
      keyChallenges.clear();
      res.json(auth.resetDemoAccount(res));
    } finally {
      resetting = false;
    }
  });
  app.get('/api/bootstrap', async (_req, res) => {
    const db = await service.snapshot();
    const u = user(res);
    const credentials = db.credentials.filter((e) => canRead(u, e));
    const hashes = new Set(credentials.flatMap((e) => [e.txHash, e.revokeTxHash]));
    res.json({
      ...db,
      user: u,
      schools: db.schools.filter((s) => u.role === 'company' || s.id === u.schoolId),
      students: db.students.filter((s) =>
        u.role === 'university'
          ? s.schoolId === u.schoolId
          : u.role === 'student' && s.id === u.studentId
      ),
      credentials,
      activity: db.activity.filter((a) => hashes.has(a.txHash)),
      verificationFlows: (db.verificationFlows ?? []).filter((flow) =>
        u.role === 'company'
          ? flow.companyId === u.id
          : u.role === 'student' && flow.studentId === u.studentId
      )
    });
  });
  app.get('/api/credentials/:id/download', async (req, res) => {
    const entry = service.state.credentials.find(
      (c) => c.credential.payload.credentialId === req.params.id
    );
    if (!entry) throw new ServiceError(404, '증명서를 찾을 수 없습니다.');
    if (!canRead(user(res), entry))
      throw new ServiceError(403, '이 증명서를 내려받을 권한이 없습니다.');
    const school = service.state.schools.find((issuer) => issuer.id === entry.schoolId)!;
    const signer = await service.provider.getSigner(school.accountIndex);
    const pdf = await createCertificatePdf(entry.credential, signer);
    const id = entry.credential.payload.credentialId.slice(2, 10);
    res.attachment(`EduProof_${entry.credential.payload.subject.name}_${id}.pdf`);
    res.send(Buffer.from(pdf));
  });
  app.post('/api/credentials', async (req, res) => {
    const u = requireRole(res, 'university');
    const body = z
      .object({ studentId: z.string().min(1).max(32) })
      .strict()
      .parse(req.body);
    res.status(201).json(await service.issue(u.schoolId!, body.studentId));
  });
  app.post('/api/demo/expired', async (req, res) => {
    const u = requireRole(res, 'university');
    const body = z
      .object({ studentId: z.string().min(1).max(32) })
      .strict()
      .parse(req.body);
    res.status(201).json(await service.issue(u.schoolId!, body.studentId, true));
  });
  app.post('/api/credentials/:id/revoke', async (req, res) => {
    const body = z
      .object({ reason: z.string().trim().min(2).max(200) })
      .strict()
      .parse(req.body);
    res.json(await service.revoke(user(res), req.params.id, body.reason));
  });
  app.post('/api/me/key-challenge', (_req, res) => {
    const u = requireRole(res, 'student');
    const message = JSON.stringify({
      purpose: 'EduProof register student key',
      studentId: u.studentId,
      deploymentId: service.state.chain.deploymentId,
      nonce: randomBytes(32).toString('hex'),
      expiresAt: new Date(now() + 300000).toISOString()
    });
    keyChallenges.set(u.id, { message, expires: now() + 300000 });
    res.json({ message });
  });
  app.post('/api/me/holder-key', async (req, res) => {
    const u = requireRole(res, 'student');
    const body = z
      .object({
        address: z.string().regex(/^0x[\da-fA-F]{40}$/),
        signature: z.string().regex(/^0x[\da-fA-F]{130}$/)
      })
      .strict()
      .parse(req.body);
    const challenge = keyChallenges.get(u.id);
    if (!challenge || challenge.expires <= now())
      throw new ServiceError(410, '키 등록 요청이 만료되었습니다. 다시 등록하세요.');
    let signer = '';
    try {
      signer = verifyMessage(challenge.message, body.signature);
    } catch {
      /* invalid signature */
    }
    if (signer.toLowerCase() !== body.address.toLowerCase())
      throw new ServiceError(400, '키 등록 서명이 올바르지 않습니다.');
    keyChallenges.delete(u.id);
    res.json(await service.registerHolderKey(u.studentId!, signer));
  });
  app.get('/api/presentations', (_req, res) => {
    const u = user(res);
    const list = [...presentations.values()].filter((p) =>
      u.role === 'company'
        ? p.challenge.verifierId === u.id
        : u.role === 'student' && p.credential.payload.subject.studentId === u.studentId
    );
    res.json(list.map(view));
  });
  const companyOnly: express.RequestHandler = (_req, res, next) => {
    requireRole(res, 'company');
    next();
  };
  app.post(
    '/api/verification-flows',
    companyOnly,
    express.raw({ type: 'application/pdf', limit: MAX_CERTIFICATE_BYTES, inflate: false }),
    async (req, res) => {
      const company = user(res);
      const flowId = flowIdSchema.parse(req.query.id);
      let credential: Credential;
      let fileHash: string | undefined;
      if (req.is('application/pdf')) {
        if (!Buffer.isBuffer(req.body)) throw new ServiceError(400, 'PDF 원본이 필요합니다.');
        const result = await verifyCredentialPdf(req.body, service.state.chain, now());
        if (result.status !== 'valid' || !result.credential)
          throw new ServiceError(result.status === 'unavailable' ? 503 : 400, result.title);
        credential = result.credential;
        fileHash = keccak256(req.body);
      } else {
        credential = credentialSchema.parse(req.body.credential);
      }
      const flow = await service.recordVerification(credential, flowId, company, 1, fileHash);
      res.status(201).json(flow);
    }
  );
  app.post('/api/presentations', async (req, res) => {
    const u = requireRole(res, 'company');
    const { credential, flowId } = z
      .object({
        credential: credentialSchema,
        flowId: flowIdSchema.optional()
      })
      .strict()
      .parse(req.body);
    for (const [id, p] of presentations)
      if (Date.parse(p.challenge.expiresAt) < now() - 3600000) presentations.delete(id);
    if (presentations.size >= 500)
      throw new ServiceError(429, '제출 요청이 많습니다. 잠시 뒤 다시 시도하세요.');
    let flow: VerificationFlow | undefined;
    if (flowId) {
      const existing = service.state.verificationFlows?.find((item) => item.id === flowId);
      if (existing?.companyId !== u.id || existing.digest !== digestPayload(credential.payload))
        throw new ServiceError(404, '먼저 기업에서 문서를 검증해 주세요.');
      const result = await verifyCredential(credential, service.state.chain, now());
      if (result.status !== 'valid')
        throw new ServiceError(result.status === 'unavailable' ? 503 : 400, result.title);
      if (resetting || !service.state.verificationFlows?.includes(existing))
        throw new ServiceError(409, '시연 환경이 바뀌었습니다. 문서를 다시 검증하세요.');
      flow = existing;
    } else {
      flow = await service.recordVerification(
        credential,
        '0x' + randomBytes(32).toString('hex'),
        u,
        1
      );
    }
    if (flow.stages.length !== 1)
      throw new ServiceError(409, '이미 진행한 요청입니다. 증명서를 다시 검증하세요.');
    const previous = [...presentations.values()].find((item) => item.flowId === flow.id);
    if (previous) {
      requirePendingTime(previous);
      res.json(view(previous));
      return;
    }
    const id = randomBytes(16).toString('hex');
    const p: StoredPresentation = {
      challenge: {
        purpose: 'EduProof presentation',
        id,
        nonce: '0x' + randomBytes(32).toString('hex'),
        credentialId: credential.payload.credentialId,
        digest: digestPayload(credential.payload),
        verifierId: u.id,
        verifierName: u.name,
        deploymentId: service.state.chain.deploymentId,
        expiresAt: new Date(now() + 300000).toISOString()
      },
      studentName: credential.payload.subject.name,
      holderAddress: credential.payload.subject.holderAddress,
      status: 'pending',
      credential,
      flowId: flow.id
    };
    presentations.set(id, p);
    res.status(201).json(view(p));
  });
  app.post('/api/presentations/:id/respond', async (req, res) => {
    const u = requireRole(res, 'student');
    const p = presentation(req.params.id, u);
    requirePendingTime(p);
    if (p.status !== 'pending' || p.recording)
      throw new ServiceError(409, '이미 처리 중이거나 응답한 제출 요청입니다.');
    const body = z
      .object({ signature: z.string().regex(/^0x[\da-fA-F]{130}$/) })
      .strict()
      .parse(req.body);
    let signer = '';
    try {
      signer = verifyMessage(holderMessage(p.challenge), body.signature);
    } catch {
      /* invalid */
    }
    if (signer.toLowerCase() !== p.holderAddress.toLowerCase())
      throw new ServiceError(403, '증명서에 연결된 학생 키의 서명이 아닙니다.');
    p.recording = true;
    try {
      await service.recordVerification(
        p.credential,
        p.flowId,
        { id: p.challenge.verifierId, name: p.challenge.verifierName },
        2,
        body.signature.toLowerCase(),
        p.challenge.expiresAt
      );
      p.signature = body.signature;
      p.status = 'signed';
      res.json(view(p));
    } finally {
      p.recording = false;
    }
  });
  app.post('/api/presentations/:id/verify', async (req, res) => {
    const u = requireRole(res, 'company');
    const p = presentation(req.params.id, u);
    requirePendingTime(p);
    if (p.status !== 'signed' || p.recording)
      throw new ServiceError(
        409,
        p.status === 'verified'
          ? '이미 사용한 일회성 확인입니다. 새 요청을 만드세요.'
          : '학생 서명 응답을 먼저 받아야 합니다.'
      );
    p.recording = true;
    try {
      if (
        verifyMessage(holderMessage(p.challenge), p.signature!).toLowerCase() !==
        p.holderAddress.toLowerCase()
      )
        throw new ServiceError(403, '제출자 서명이 올바르지 않습니다.');
      const flow = await service.recordVerification(
        p.credential,
        p.flowId,
        u,
        3,
        p.signature!.toLowerCase(),
        p.challenge.expiresAt
      );
      p.status = 'verified';
      p.verifiedAt = flow.stages[2].at;
      res.json(view(p));
    } finally {
      p.recording = false;
    }
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: '요청한 API가 없습니다.' }));
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        res.status(400).json({ error: '입력값 또는 JSON 형식을 확인해 주세요.' });
        return;
      }
      if (error instanceof ServiceError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      console.error('[API]', error instanceof Error ? error.message : 'Unknown error');
      res
        .status(503)
        .json({ error: '처리하지 못했습니다. 로컬 체인 연결을 확인하고 다시 시도해 주세요.' });
    }
  );
  return app;
}
