import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, open, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer, type Server } from 'node:net';
import { Contract, Wallet, hexlify, randomBytes } from 'ethers';
import { PDFDocument } from 'pdf-lib';
import type { Server as HttpServer } from 'node:http';
import { createService } from '../server/service';
import { createApp } from '../server/app';
import { createReadOnlyRpcProxy } from '../server/rpc-proxy';
import {
  digestPayload,
  registryAbi,
  signingData,
  verifyCredential,
  type Credential
} from '../shared/protocol';
import {
  holderMessage,
  verificationLogAbi,
  type Presentation,
  type VerificationFlow
} from '../shared/holder';
import { DEMO_PASSWORD } from '../server/auth';
import { CREDENTIAL_TTL_MS } from '../shared/protocol';
import type { AuthUser, Bootstrap, CredentialEntry } from '../shared/types';
import { verifyCredentialPdf } from '../shared/credential-pdf';

let chain: ChildProcess;
let service: Awaited<ReturnType<typeof createService>>;
let apiServer: HttpServer;
let publicRpcServer: HttpServer;
let publicRpcUrl: string;
let baseUrl: string;
let issued: CredentialEntry;
let issuedPdf: Uint8Array;
let dataDir: string;
let log: Awaited<ReturnType<typeof open>>;
let testNow = Date.now();
const holder = Wallet.createRandom();
const cookies = new Map<string, string>();
const rpcUrl = 'http://127.0.0.1:18545';

before(
  async () => {
    // Refuse to attach to an existing test chain; never reset somebody else's process.
    await new Promise<void>((resolvePromise, reject) => {
      const probe: Server = createServer();
      probe.once('error', () => reject(new Error('Test port 18545 is already in use.')));
      probe.listen(18545, '127.0.0.1', () => probe.close(() => resolvePromise()));
    });
    dataDir = resolve('.data', 'tests', `run-${Date.now()}`);
    await mkdir(dataDir, { recursive: true });
    log = await open(join(dataDir, 'chain.log'), 'w');
    chain = spawn(
      process.execPath,
      [
        'node_modules/hardhat/dist/src/cli.js',
        'node',
        '--hostname',
        '127.0.0.1',
        '--port',
        '18545'
      ],
      { stdio: ['ignore', log.fd, log.fd], windowsHide: true }
    );
    let ready = false;
    for (let i = 0; i < 80; i++) {
      if (chain.exitCode !== null)
        throw new Error(await readFile(join(dataDir, 'chain.log'), 'utf8'));
      try {
        const response = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
          signal: AbortSignal.timeout(1000)
        });
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        /* wait for our test process */
      }
      await delay(200);
    }
    assert.ok(ready, 'Test chain started');
    service = await createService({ rpcUrl, dataDir, seed: false, now: () => testNow });
    for (const student of service.state.students.filter((s) => s.id !== '20210086'))
      await service.registerHolderKey(student.id, holder.address);
    apiServer = createApp(service, { now: () => testNow }).listen(0, '127.0.0.1');
    await new Promise<void>((r) => apiServer.once('listening', r));
    const address = apiServer.address();
    assert.ok(address && typeof address !== 'string');
    baseUrl = `http://127.0.0.1:${address.port}`;
    publicRpcServer = createReadOnlyRpcProxy(rpcUrl).listen(0, '127.0.0.1');
    await new Promise<void>((r) => publicRpcServer.once('listening', r));
    const publicAddress = publicRpcServer.address();
    assert.ok(publicAddress && typeof publicAddress !== 'string');
    publicRpcUrl = `http://127.0.0.1:${publicAddress.port}/rpc`;
  },
  { timeout: 60000 }
);

after(async () => {
  if (publicRpcServer) await new Promise<void>((r) => publicRpcServer.close(() => r()));
  if (apiServer) await new Promise<void>((r) => apiServer.close(() => r()));
  service?.close();
  if (chain && chain.exitCode === null) {
    const exited = new Promise<void>((r) => chain.once('exit', () => r()));
    chain.kill();
    await exited;
  }
  await log?.close();
});

async function post(
  path: string,
  body: unknown,
  role = 'university',
  schoolId = service.state.schools[0].id
) {
  const username =
    role === 'university'
      ? schoolId === service.state.schools[0].id
        ? 'university'
        : 'university2'
      : role === 'student'
        ? '2101371'
        : 'company';
  return asUser(username, path, body);
}
async function login(username: string, password = DEMO_PASSWORD) {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
}
async function asUser(
  username: string,
  path: string,
  body?: unknown,
  extra: Record<string, string> = {}
) {
  if (!cookies.has(username)) {
    const response = await login(username);
    assert.equal(response.status, 200);
    cookies.set(username, response.headers.get('set-cookie')!.split(';')[0]);
  }
  return fetch(`${baseUrl}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookies.get(username)!, ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

async function signedVariant(mutator: (credential: Credential) => void, register = true) {
  const credential = structuredClone(issued.credential);
  credential.payload.credentialId = hexlify(randomBytes(32));
  mutator(credential);
  const signer = await service.provider.getSigner(1);
  const data = signingData(credential.payload);
  credential.proof.signature = await signer.signTypedData(data.domain, data.types, data.value);
  if (register)
    await (
      await new Contract(service.state.chain.registry, registryAbi, signer).issue(
        credential.payload.credentialId,
        digestPayload(credential.payload)
      )
    ).wait();
  return credential;
}

async function downloadPdf(username: string, credential: Credential) {
  const response = await asUser(
    username,
    `/credentials/${credential.payload.credentialId}/download`
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.match(response.headers.get('content-disposition') ?? '', /\.pdf/);
  return new Uint8Array(await response.arrayBuffer());
}

test('졸업생 발급은 실제 EVM 거래와 서명된 JSON을 생성한다', async () => {
  const response = await post('/credentials', { studentId: '2101371' });
  assert.equal(response.status, 201);
  issued = (await response.json()) as CredentialEntry;
  assert.equal(issued.credential.payload.subject.name, '김민준');
  const receipt = await service.provider.getTransactionReceipt(issued.txHash);
  assert.equal(receipt?.status, 1);
  const result = await verifyCredential(issued.credential, service.state.chain);
  assert.equal(result.status, 'valid');
  assert.equal(result.checks.length, 5);
});

test('JSON 키 순서와 공백이 달라도 같은 원본으로 검증한다', async () => {
  const reordered = JSON.parse(JSON.stringify(issued.credential, null, 4)) as Credential;
  reordered.payload = Object.fromEntries(
    Object.entries(reordered.payload).reverse()
  ) as Credential['payload'];
  assert.equal(digestPayload(reordered.payload), digestPayload(issued.credential.payload));
  assert.equal((await verifyCredential(reordered, service.state.chain)).status, 'valid');
});

test('학생이 받은 PDF는 원본 데이터와 파일 서명을 포함하며 편집한 페이지를 거절한다', async () => {
  issuedPdf = await downloadPdf('2101371', issued.credential);
  const result = await verifyCredentialPdf(issuedPdf, service.state.chain);
  assert.equal(result.status, 'valid');
  assert.deepEqual(result.credential, issued.credential);
  assert.ok(result.checks.some((check) => check.key === 'pdf' && check.state === 'pass'));

  const altered = await PDFDocument.load(issuedPdf);
  altered.getPage(0).drawText('EDITED', { x: 160, y: 545, size: 25 });
  const signedDataCopied = await altered.save({ useObjectStreams: false });
  const rejected = await verifyCredentialPdf(signedDataCopied, service.state.chain);
  assert.equal(rejected.status, 'invalid');
  assert.match(rejected.title, /PDF 파일이 변경/);

  const unsigned = await PDFDocument.create();
  unsigned.addPage();
  assert.equal(
    (await verifyCredentialPdf(await unsigned.save(), service.state.chain)).status,
    'invalid'
  );
});

test('이름·학과·발급일 변조는 학교 서명 검증에 실패한다', async () => {
  for (const field of ['name', 'department', 'issuedAt']) {
    const changed = structuredClone(issued.credential);
    if (field === 'issuedAt') changed.payload.issuedAt = '2025-01-01T00:00:00.000Z';
    else changed.payload.subject[field as 'name' | 'department'] = '변조된 내용';
    const result = await verifyCredential(changed, service.state.chain);
    assert.equal(result.status, 'invalid');
    assert.ok(result.checks.some((c) => c.key === 'signature' && c.state === 'fail'));
  }
});

test('난수나 서명을 수정해도 검증을 통과하지 못한다', async () => {
  const changed = structuredClone(issued.credential);
  changed.payload.salt = hexlify(randomBytes(32));
  assert.equal((await verifyCredential(changed, service.state.chain)).status, 'invalid');
  changed.proof.signature = `0x${'00'.repeat(65)}`;
  assert.equal((await verifyCredential(changed, service.state.chain)).status, 'invalid');
});

test('파일에 적힌 임의 등록소와 이전 실행의 등록소는 신뢰하지 않는다', async () => {
  const changed = structuredClone(issued.credential);
  changed.payload.chain.registry = '0x0000000000000000000000000000000000000001';
  const result = await verifyCredential(changed, service.state.chain);
  assert.equal(result.status, 'invalid');
  assert.equal(result.checks.at(-1)?.key, 'network');
  changed.payload.chain.registry = service.state.chain.registry;
  changed.payload.chain.deploymentId = hexlify(randomBytes(32));
  assert.equal((await verifyCredential(changed, service.state.chain)).status, 'invalid');
});

test('서명만 있고 체인에 등록되지 않은 증명서를 거부한다', async () => {
  const credential = await signedVariant(() => {}, false);
  const result = await verifyCredential(credential, service.state.chain);
  assert.equal(result.status, 'invalid');
  assert.ok(result.checks.some((c) => c.key === 'anchor' && c.state === 'fail'));
});

test('서명된 학교명도 체인에 승인된 기관명과 일치해야 한다', async () => {
  const credential = await signedVariant((c) => {
    c.payload.issuer.name = '사칭대학교';
  });
  const result = await verifyCredential(credential, service.state.chain);
  assert.equal(result.status, 'invalid');
  assert.ok(result.checks.some((c) => c.key === 'issuer' && c.state === 'fail'));
});

test('만료된 증명서는 서명과 등록값이 정상이어도 거부한다', async () => {
  const credential = await signedVariant((c) => {
    c.payload.expiresAt = '2020-01-01T00:00:00.000Z';
  });
  const result = await verifyCredential(credential, service.state.chain);
  assert.equal(result.status, 'invalid');
  assert.match(result.title, /만료/);
});

test('재학생·다른 학교 학생·중복 발급 요청을 차단한다', async () => {
  assert.equal((await post('/credentials', { studentId: '2303162' })).status, 400);
  assert.equal((await post('/credentials', { studentId: '20210042' })).status, 404);
  assert.equal((await post('/credentials', { studentId: '2101371' })).status, 409);
});

test('학생·기업 역할의 발급 요청과 잘못된 입력을 차단한다', async () => {
  assert.equal((await post('/credentials', { studentId: '2103156' }, 'student')).status, 403);
  assert.equal((await post('/credentials', { studentId: '2103156' }, 'company')).status, 403);
  assert.equal((await post('/credentials', { studentId: 123 })).status, 400);
  assert.equal(
    (await post('/credentials', { studentId: '2103156', name: '임의 변경' })).status,
    400
  );
});

test('스마트 컨트랙트가 미승인 발급기관과 중복 ID를 직접 차단한다', async () => {
  const outsider = new Contract(
    service.state.chain.registry,
    registryAbi,
    await service.provider.getSigner(3)
  );
  await assert.rejects(outsider.issue(hexlify(randomBytes(32)), hexlify(randomBytes(32))));
  const issuer = new Contract(
    service.state.chain.registry,
    registryAbi,
    await service.provider.getSigner(1)
  );
  await assert.rejects(
    issuer.issue(issued.credential.payload.credentialId, digestPayload(issued.credential.payload))
  );
});

test('다른 학교의 취소 시도는 API와 컨트랙트 모두 거부한다', async () => {
  const response = await post(
    `/credentials/${issued.credential.payload.credentialId}/revoke`,
    { reason: '잘못된 학교의 취소 시도' },
    'university',
    service.state.schools[1].id
  );
  assert.equal(response.status, 403);
  const other = new Contract(
    service.state.chain.registry,
    registryAbi,
    await service.provider.getSigner(2)
  );
  await assert.rejects(other.revoke(issued.credential.payload.credentialId));
  assert.equal((await verifyCredential(issued.credential, service.state.chain)).status, 'valid');
});

test('학교 발급 중지는 기존 증명서를 무효화하지 않으며 신규 발급만 차단한다', async () => {
  const owner = new Contract(
    service.state.chain.registry,
    registryAbi,
    await service.provider.getSigner(0)
  );
  const issuer = new Contract(
    service.state.chain.registry,
    registryAbi,
    await service.provider.getSigner(1)
  );
  await (await owner.setIssuerActive(service.state.schools[0].id, false)).wait();
  await assert.rejects(issuer.issue(hexlify(randomBytes(32)), hexlify(randomBytes(32))));
  assert.equal((await verifyCredential(issued.credential, service.state.chain)).status, 'valid');
  await (await owner.setIssuerActive(service.state.schools[0].id, true)).wait();
});

test('취소하면 이미 내려받은 원본도 다음 검증에서 취소 상태가 된다', async () => {
  const copy = structuredClone(issued.credential);
  const response = await post(`/credentials/${copy.payload.credentialId}/revoke`, {
    reason: '학적 정보 정정'
  });
  assert.equal(response.status, 200);
  const entry = (await response.json()) as CredentialEntry;
  assert.ok(entry.revokeTxHash);
  assert.equal((await service.provider.getTransactionReceipt(entry.revokeTxHash))?.status, 1);
  const result = await verifyCredential(copy, service.state.chain);
  assert.equal(result.status, 'invalid');
  assert.match(result.title, /취소/);
  assert.match((await verifyCredentialPdf(issuedPdf, service.state.chain)).title, /취소/);
  assert.equal(
    (await post(`/credentials/${copy.payload.credentialId}/revoke`, { reason: '중복 취소' }))
      .status,
    409
  );
});

test('재발급은 새로운 증명서 ID를 만들고 이전 취소 이력을 보존한다', async () => {
  const response = await post('/credentials', { studentId: '2101371' });
  assert.equal(response.status, 201);
  const replacement = (await response.json()) as CredentialEntry;
  assert.notEqual(
    replacement.credential.payload.credentialId,
    issued.credential.payload.credentialId
  );
  assert.equal(
    (await verifyCredential(replacement.credential, service.state.chain)).status,
    'valid'
  );
  assert.equal((await verifyCredential(issued.credential, service.state.chain)).status, 'invalid');
});

test('동시 중복 발급 요청은 한 번만 등록한다', async () => {
  const results = await Promise.all([
    post('/credentials', { studentId: '2103156' }),
    post('/credentials', { studentId: '2103156' })
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
});

test('같은 체인에서 업무 서버를 다시 열면 저장된 기록을 복원한다', async () => {
  const restored = await createService({ rpcUrl, dataDir, seed: false, now: () => testNow });
  assert.equal(restored.state.chain.registry, service.state.chain.registry);
  assert.equal(restored.state.credentials.length, service.state.credentials.length);
  assert.equal(
    restored.state.credentials.find(
      (c) => c.credential.payload.credentialId === issued.credential.payload.credentialId
    )?.revoked,
    true
  );
  restored.close();
});

test('잘못된 원본 형식은 실패하고, 네트워크 장애는 확인 불가로 구분한다', async () => {
  assert.equal((await verifyCredential({ hello: 'world' }, service.state.chain)).status, 'invalid');
  const latest = service.state.credentials.find((c) => !c.revoked && !c.demoExpired)!;
  const result = await verifyCredential(latest.credential, {
    ...service.state.chain,
    rpcUrl: 'http://127.0.0.1:1'
  });
  assert.equal(result.status, 'unavailable');
  assert.ok(result.checks.some((c) => c.state === 'unknown'));
});

test('인증 없이 헤더만 바꿔도 조회·발급·다운로드할 수 없다', async () => {
  for (const path of [
    '/bootstrap',
    `/credentials/${issued.credential.payload.credentialId}/download`
  ]) {
    assert.equal(
      (await fetch(baseUrl + '/api' + path, { headers: { 'x-demo-role': 'university' } })).status,
      401
    );
  }
  assert.equal(
    (
      await fetch(baseUrl + '/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-demo-role': 'university' },
        body: JSON.stringify({ studentId: '2103156' })
      })
    ).status,
    401
  );
  assert.equal((await login('university', 'wrong')).status, 401);
});

test('로그인 계정별 목록·다운로드·권한을 서버에서 제한한다', async () => {
  const own = await (await asUser('2101371', '/bootstrap')).json();
  assert.equal(own.students.length, 1);
  assert.ok(own.credentials.every((c: CredentialEntry) => c.studentId === '2101371'));
  assert.equal(
    (await asUser('2103156', `/credentials/${issued.credential.payload.credentialId}/download`))
      .status,
    403
  );
  const company = await (await asUser('company', '/bootstrap')).json();
  assert.equal(company.students.length, 0);
  assert.equal(company.credentials.length, 0);
  assert.equal(company.activity.length, 0);
  assert.equal(
    (await asUser('company', `/credentials/${issued.credential.payload.credentialId}/download`))
      .status,
    403
  );
  assert.equal(
    (
      await asUser(
        '2101371',
        '/credentials',
        { studentId: '2103156' },
        { 'x-demo-role': 'university', 'x-demo-school': service.state.schools[0].id }
      )
    ).status,
    403
  );
  assert.equal(
    (
      await asUser(
        'university2',
        '/credentials',
        { studentId: '2103156' },
        { 'x-demo-school': service.state.schools[0].id }
      )
    ).status,
    404
  );
  assert.equal(
    (
      await asUser('2103156', `/credentials/${issued.credential.payload.credentialId}/revoke`, {
        reason: '다른 학생의 증명서 취소'
      })
    ).status,
    403
  );
  assert.equal(
    (
      await asUser('company', `/credentials/${issued.credential.payload.credentialId}/revoke`, {
        reason: '기업 계정의 취소 시도'
      })
    ).status,
    403
  );
});

test('로그아웃한 세션은 재사용할 수 없고 교차 출처 변경 요청을 거부한다', async () => {
  await asUser('company2', '/auth/me');
  const cookie = cookies.get('company2')!;
  assert.equal(
    (await asUser('company2', '/auth/logout', {}, { Origin: 'http://evil.example' })).status,
    403
  );
  assert.equal((await asUser('company2', '/auth/logout', {})).status, 200);
  assert.equal(
    (await fetch(baseUrl + '/api/auth/me', { headers: { Cookie: cookie } })).status,
    401
  );
  cookies.delete('company2');
});

test('학생 키 등록은 본인 세션과 서명이 필요하고 기존 키를 임의 교체할 수 없다', async () => {
  assert.equal((await asUser('company', '/me/key-challenge', {})).status, 403);
  assert.equal(
    (await asUser('university2', '/credentials', { studentId: '20210086' })).status,
    400
  );
  const challenge = await (await asUser('20210086', '/me/key-challenge', {})).json();
  const wallet = Wallet.createRandom();
  assert.equal(
    (
      await asUser('20210086', '/me/holder-key', {
        address: wallet.address,
        signature: await holder.signMessage(challenge.message)
      })
    ).status,
    400
  );
  assert.equal(
    (
      await asUser('20210086', '/me/holder-key', {
        address: wallet.address,
        signature: await wallet.signMessage(challenge.message)
      })
    ).status,
    200
  );
  assert.equal(
    (
      await asUser('20210086', '/me/holder-key', {
        address: wallet.address,
        signature: await wallet.signMessage(challenge.message)
      })
    ).status,
    410
  );
  const second = await (await asUser('20210086', '/me/key-challenge', {})).json();
  assert.equal(
    (
      await asUser('20210086', '/me/holder-key', {
        address: holder.address,
        signature: await holder.signMessage(second.message)
      })
    ).status,
    409
  );
  const response = await asUser('university2', '/credentials', { studentId: '20210086' });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).credential.payload.subject.holderAddress, wallet.address);
});

test('증명서는 정확히 7일 유효하며 경계 시각부터 만료되고 날짜·키 변조도 실패한다', async () => {
  const c = service.state.credentials.find(
    (c) => c.studentId === '2101371' && !c.revoked
  )!.credential;
  const expiry = Date.parse(c.payload.expiresAt);
  assert.equal(expiry - Date.parse(c.payload.issuedAt), CREDENTIAL_TTL_MS);
  assert.equal((await verifyCredential(c, service.state.chain, expiry - 1)).status, 'valid');
  assert.match((await verifyCredential(c, service.state.chain, expiry)).title, /만료/);
  for (const change of ['expiresAt', 'holderAddress']) {
    const tampered = structuredClone(c);
    if (change === 'expiresAt')
      tampered.payload.expiresAt = new Date(expiry + 86400000).toISOString();
    else tampered.payload.subject.holderAddress = Wallet.createRandom().address;
    const result = await verifyCredential(tampered, service.state.chain);
    assert.ok(result.checks.some((c) => c.key === 'signature' && c.state === 'fail'));
  }
});

test('만료 예시는 실제 서명된 7일 문서이며 만료 후 취소 없이 재발급 가능하다', async () => {
  assert.equal((await asUser('2101371', '/demo/expired', { studentId: '2102088' })).status, 403);
  const response = await asUser('university', '/demo/expired', { studentId: '2102088' });
  assert.equal(response.status, 201);
  const expired = (await response.json()) as CredentialEntry;
  assert.ok(expired.demoExpired);
  const result = await verifyCredential(expired.credential, service.state.chain);
  assert.ok(result.checks.some((c) => c.key === 'signature' && c.state === 'pass'));
  assert.match(result.title, /만료/);
  const expiredPdf = await downloadPdf('2102088', expired.credential);
  assert.match((await verifyCredentialPdf(expiredPdf, service.state.chain)).title, /만료/);
  assert.equal(
    (await asUser('company', '/presentations', { credential: expired.credential })).status,
    400
  );
  assert.equal((await asUser('university', '/credentials', { studentId: '2102088' })).status, 201);
});

async function requestHolder(credential: Credential) {
  const response = await asUser('company', '/presentations', { credential });
  assert.equal(response.status, 201);
  return (await response.json()) as Presentation;
}
test('학생 키 확인은 기업·문서에 묶이고 잘못된 키·타인 응답·재사용을 차단한다', async () => {
  const c = service.state.credentials.find(
    (c) => c.studentId === '2101371' && !c.revoked
  )!.credential;
  const pdf = await downloadPdf('2101371', c);
  const flowId = hexlify(randomBytes(32));
  await asUser('company', '/auth/me');
  const recordPdf = (bytes: Uint8Array) =>
    fetch(`${baseUrl}/api/verification-flows?id=${flowId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf', Cookie: cookies.get('company')! },
      body: new Uint8Array(bytes)
    });
  const tampered = pdf.slice();
  tampered[tampered.length - 2] ^= 1;
  assert.equal((await recordPdf(tampered)).status, 400);
  const first = await recordPdf(pdf);
  assert.equal(first.status, 201, await first.clone().text());
  const firstRecord: VerificationFlow = await first.json();
  assert.equal(firstRecord.stages.length, 1);
  const retry: VerificationFlow = await (await recordPdf(pdf)).json();
  assert.equal(retry.stages[0].txHash, firstRecord.stages[0].txHash);
  const start = await asUser('company', '/presentations', { credential: c, flowId });
  assert.equal(start.status, 201, await start.clone().text());
  const p: Presentation = await start.json();
  const path = `/presentations/${p.challenge.id}`;
  assert.equal((await asUser('company', path + '/verify', {})).status, 409);
  const wrong = await Wallet.createRandom().signMessage(holderMessage(p.challenge));
  assert.equal((await asUser('2101371', path + '/respond', { signature: wrong })).status, 403);
  const signature = await holder.signMessage(holderMessage(p.challenge));
  assert.equal((await asUser('2103156', path + '/respond', { signature })).status, 403);
  assert.equal((await asUser('2101371', path + '/respond', { signature })).status, 200);
  assert.equal((await asUser('company2', path + '/verify', {})).status, 403);
  const results = await Promise.all([
    asUser('company', path + '/verify', {}),
    asUser('company', path + '/verify', {})
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const log = new Contract(service.state.verificationLog!, verificationLogAbi, service.provider);
  const events = await log.queryFilter(log.filters.VerificationRecorded(flowId));
  assert.deepEqual(
    events.map((event) => 'args' in event && Number(event.args[1])),
    [1, 2, 3]
  );
  const company: Bootstrap = await (await asUser('company', '/bootstrap')).json();
  const flow = company.verificationFlows!.find((item) => item.id === flowId)!;
  assert.deepEqual(
    flow.stages.map((stage) => stage.txHash),
    events.map((event) => event.transactionHash)
  );
  const student: Bootstrap = await (await asUser('2101371', '/bootstrap')).json();
  assert.ok(student.verificationFlows?.some((item) => item.id === flowId));
  const otherCompany: Bootstrap = await (await asUser('company2', '/bootstrap')).json();
  assert.ok(!otherCompany.verificationFlows?.some((item) => item.id === flowId));
  const otherStudent: Bootstrap = await (await asUser('2103156', '/bootstrap')).json();
  assert.ok(!otherStudent.verificationFlows?.some((item) => item.id === flowId));
  const restored = await createService({ rpcUrl, dataDir });
  assert.equal(restored.state.verificationLog, service.state.verificationLog);
  assert.deepEqual(
    restored.state.verificationFlows?.find((item) => item.id === flowId),
    flow
  );
  restored.close();
  assert.equal((await asUser('2101371', path + '/respond', { signature })).status, 409);
  assert.equal((await asUser('company', path + '/verify', {})).status, 409);
  const p2 = await requestHolder(c);
  assert.equal(
    (await asUser('2101371', `/presentations/${p2.challenge.id}/respond`, { signature })).status,
    403
  );
  assert.ok(
    (await (await asUser('2103156', '/presentations')).json()).every(
      (r: Presentation) => r.studentName !== '김민준'
    )
  );
});

test('제출 요청은 5분 후 만료된다', async () => {
  const c = service.state.credentials.find(
    (c) => c.studentId === '2101371' && !c.revoked
  )!.credential;
  const p = await requestHolder(c);
  const previous = testNow;
  try {
    testNow = Date.parse(p.challenge.expiresAt);
    assert.equal(
      (
        await asUser('2101371', `/presentations/${p.challenge.id}/respond`, {
          signature: await holder.signMessage(holderMessage(p.challenge))
        })
      ).status,
      410
    );
  } finally {
    testNow = previous;
  }
});

test('학생이 서명 후 본인 증명서를 취소하거나 문서가 만료되면 기업의 최종 확인이 실패한다', async () => {
  const c = service.state.credentials.find(
    (c) => c.studentId === '2102088' && !c.revoked && !c.demoExpired
  )!.credential;
  const p = await requestHolder(c);
  assert.equal(
    (
      await asUser('2102088', `/presentations/${p.challenge.id}/respond`, {
        signature: await holder.signMessage(holderMessage(p.challenge))
      })
    ).status,
    200
  );
  const revokePath = `/credentials/${c.payload.credentialId}/revoke`;
  const reason = '본인 요청';
  const cancelled = await asUser('2102088', revokePath, { reason });
  assert.equal(cancelled.status, 200);
  assert.equal((await asUser('university', revokePath, { reason })).status, 409);
  const entry = (await cancelled.json()) as CredentialEntry;
  assert.equal(entry.revoked, true);
  assert.equal(entry.revokeReason, reason);
  assert.ok(entry.revokeTxHash);
  assert.equal((await service.provider.getTransactionReceipt(entry.revokeTxHash))?.status, 1);
  const revokedDocument = await verifyCredential(c, service.state.chain);
  assert.equal(revokedDocument.status, 'invalid');
  assert.match(revokedDocument.title, /취소/);
  assert.equal(
    (await asUser('company', `/presentations/${p.challenge.id}/verify`, {})).status,
    400
  );
  const valid = service.state.credentials.find(
    (c) => c.studentId === '2101371' && !c.revoked
  )!.credential;
  const previous = testNow;
  try {
    testNow = Date.parse(valid.payload.expiresAt) - 1000;
    cookies.clear();
    const expiring = await requestHolder(valid);
    assert.equal(
      (
        await asUser('2101371', `/presentations/${expiring.challenge.id}/respond`, {
          signature: await holder.signMessage(holderMessage(expiring.challenge))
        })
      ).status,
      200
    );
    testNow += 1000;
    const failed = await asUser('company', `/presentations/${expiring.challenge.id}/verify`, {});
    assert.equal(failed.status, 400);
    assert.match((await failed.json()).error, /만료/);
  } finally {
    testNow = previous;
    cookies.clear();
  }
});

test('관리자 세션만 역할을 전환하고 시연을 초기화할 수 있다', async () => {
  assert.equal((await login('admin', 'wrong')).status, 401);
  for (const account of ['university', '2103156', 'company']) {
    assert.equal((await asUser(account, '/demo/account', { accountId: 'university' })).status, 403);
    assert.equal((await asUser(account, '/demo/reset', {})).status, 403);
  }
  const admin: AuthUser = await (await asUser('admin', '/auth/me')).json();
  assert.equal(admin.id, '2103156');
  assert.ok(admin.demoAccounts?.some((account) => account.id === 'university2'));
  const previousDeployment = service.state.chain.deploymentId;
  const old = service.state.credentials.find((entry) => !entry.revoked && !entry.demoExpired)!;
  const pending = await requestHolder(old.credential);
  await asUser('admin', '/me/key-challenge', {});

  assert.equal((await asUser('admin', '/demo/account', { accountId: 'admin' })).status, 404);
  const switched = await asUser('admin', '/demo/account', { accountId: 'university2' });
  assert.equal(switched.status, 200);
  const campus: Bootstrap = await (await asUser('admin', '/bootstrap')).json();
  assert.equal(campus.user?.id, 'university2');
  assert.ok(campus.students.length > 0);
  assert.ok(campus.students.every((student) => student.schoolId === campus.user?.schoolId));
  await asUser('admin', '/demo/account', { accountId: 'company' });
  assert.equal((await asUser('admin', '/credentials', { studentId: '2103156' })).status, 403);
  assert.ok(
    (await (await asUser('admin', '/presentations')).json()).some(
      (request: Presentation) => request.challenge.id === pending.challenge.id
    )
  );
  const remembered = await asUser('admin', '/demo/account', { role: 'university' });
  assert.equal((await remembered.json()).id, 'university2');

  const reset = await asUser('admin', '/demo/reset', {});
  assert.equal(reset.status, 200);
  const student: AuthUser = await reset.json();
  assert.equal(student.id, '2103156');
  assert.ok(student.demoAccounts?.length);
  assert.notEqual(service.state.chain.deploymentId, previousDeployment);
  assert.equal(service.state.credentials.length, 0);
  assert.equal(service.state.activity.length, 0);
  assert.deepEqual(service.state.verificationFlows, []);
  assert.ok(service.state.students.every((entry) => !entry.holderAddress));
  assert.deepEqual(await (await asUser('company', '/presentations')).json(), []);
  assert.equal(
    (
      await asUser('admin', '/me/holder-key', {
        address: holder.address,
        signature: await holder.signMessage('previous key request')
      })
    ).status,
    410
  );
  assert.equal(
    (await asUser('company', `/presentations/${pending.challenge.id}/verify`, {})).status,
    404
  );
  assert.equal((await verifyCredential(old.credential, service.state.chain)).status, 'invalid');
  const disk = JSON.parse(await readFile(join(dataDir, 'state.json'), 'utf8')) as Bootstrap;
  assert.equal(disk.chain.deploymentId, service.state.chain.deploymentId);
  assert.deepEqual(disk.credentials, []);

  const challenge = await asUser('admin', '/me/key-challenge', {});
  assert.equal(challenge.status, 200);
  const { message } = await challenge.json();
  assert.equal(
    (
      await asUser('admin', '/me/holder-key', {
        address: holder.address,
        signature: await holder.signMessage(message)
      })
    ).status,
    200
  );
  await asUser('admin', '/demo/account', { accountId: 'university' });
  const issuedAgain = await asUser('admin', '/credentials', { studentId: '2103156' });
  assert.equal(issuedAgain.status, 201);
  assert.equal(
    (await verifyCredential((await issuedAgain.json()).credential, service.state.chain)).status,
    'valid'
  );
});

test('학교 API가 종료되어도 원본과 체인으로 독립 검증한다', async () => {
  const latest = service.state.credentials.find((c) => !c.revoked && !c.demoExpired)!;
  const pdf = await downloadPdf('university', latest.credential);
  await new Promise<void>((r) => apiServer.close(() => r()));
  assert.equal(
    (
      await verifyCredentialPdf(pdf, {
        ...service.state.chain,
        rpcUrl: publicRpcUrl
      })
    ).status,
    'valid'
  );
});

test('외부 검증 경로는 체인 조회만 허용하고 서명·거래·초기화 요청을 거부한다', async () => {
  for (const method of ['eth_sendTransaction', 'eth_signTypedData_v4', 'hardhat_reset']) {
    const response = await fetch(publicRpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, -32601);
  }
  const response = await fetch(publicRpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'hardhat_reset', params: [] }])
  });
  assert.equal(response.status, 400);
  const latest = service.state.credentials.find((c) => !c.revoked && !c.demoExpired)!;
  assert.equal(
    (
      await verifyCredential(latest.credential, {
        ...service.state.chain,
        rpcUrl: publicRpcUrl
      })
    ).status,
    'valid'
  );
});
