import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { JSDOM } from 'jsdom';
import { Wallet, hexlify, id, randomBytes } from 'ethers';
import type { AuthUser, Bootstrap, CredentialEntry, Student, SessionUser } from '../shared/types';
import { signingData, type CredentialPayload } from '../shared/protocol';
import { App } from '../src/App';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import {
  PDF_VERIFICATION_KEY,
  pdfVerificationValue,
  signCredentialPdf
} from '../shared/credential-pdf';

// DOM component tests, without controlling a browser or the user's desktop.
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://127.0.0.1:5173'
});
for (const key of [
  'window',
  'localStorage',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLDialogElement',
  'Node',
  'Event',
  'MouseEvent',
  'MutationObserver',
  'getComputedStyle'
]) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: (dom.window as unknown as Record<string, unknown>)[key]
  });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
dom.window.HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
const { render, screen, cleanup, waitFor, within } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const wallet = Wallet.createRandom();
let state: Bootstrap;
let postCount: number;
let currentUser: AuthUser | undefined;
const university: SessionUser = {
  id: 'university',
  name: '덩사대학교 담당자',
  role: 'university',
  schoolId: id('school-one')
};
const fetchOriginal = globalThis.fetch;

async function entryFor(student: Student): Promise<CredentialEntry> {
  const school = state.schools.find((s) => s.id === student.schoolId)!;
  const { rpcUrl: _rpcUrl, ...chain } = state.chain;
  const payload: CredentialPayload = {
    version: 'eduproof/2',
    credentialId: hexlify(randomBytes(32)),
    kind: 'GraduationCredential',
    issuer: { id: school.id, name: school.name, signer: wallet.address },
    subject: {
      studentId: student.id,
      name: student.name,
      department: student.department,
      degree: student.degree,
      graduationDate: student.graduationDate,
      holderAddress: wallet.address
    },
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    salt: hexlify(randomBytes(32)),
    chain
  };
  const data = signingData(payload);
  return {
    credential: {
      payload,
      proof: {
        type: 'EIP712',
        signature: await wallet.signTypedData(data.domain, data.types, data.value)
      }
    },
    studentId: student.id,
    schoolId: school.id,
    txHash: id(`tx:${student.id}`),
    blockNumber: 8,
    revoked: false
  };
}
beforeEach(async () => {
  postCount = 0;
  currentUser = university;
  localStorage.clear();
  const schoolId = id('school-one');
  state = {
    user: university,
    schools: [
      {
        id: schoolId,
        name: '덩사대학교',
        englishName: 'DEONGSA UNIVERSITY',
        shortName: '덩사',
        signer: wallet.address,
        accountIndex: 1
      }
    ],
    students: [
      {
        id: '2101371',
        schoolId,
        name: '김민준',
        department: '소프트웨어학과',
        degree: '공학사',
        graduationDate: '2026-02-20',
        eligible: true,
        holderAddress: wallet.address
      },
      {
        id: '2103156',
        schoolId,
        name: '이도윤',
        department: '컴퓨터공학과',
        degree: '공학사',
        graduationDate: '2026-02-20',
        eligible: true,
        holderAddress: wallet.address
      },
      {
        id: '2303162',
        schoolId,
        name: '박지호',
        department: '소프트웨어학과',
        degree: '공학사',
        graduationDate: '2028-02-18',
        eligible: false
      }
    ],
    credentials: [],
    activity: [],
    chain: {
      rpcUrl: 'http://127.0.0.1:18545',
      registry: wallet.address,
      chainId: 31337,
      deploymentId: id('ui-instance')
    },
    blockNumber: 8,
    startedAt: new Date().toISOString()
  };
  state.credentials.push(await entryFor(state.students[0]));
  globalThis.fetch = async (request, init) => {
    const url = String(request);
    if (url === '/api/auth/accounts')
      return Response.json([
        university,
        { id: '2103156', name: '이도윤', role: 'student', studentId: '2103156', schoolId }
      ]);
    if (url === '/api/auth/me')
      return currentUser
        ? Response.json(currentUser)
        : Response.json({ error: '로그인 필요' }, { status: 401 });
    if (url === '/api/auth/logout') {
      currentUser = undefined;
      return Response.json({ ok: true });
    }
    if (url === '/api/auth/login') {
      const body = JSON.parse(String(init?.body));
      if (body.password !== 'Demo!2026')
        return Response.json({ error: '아이디 또는 비밀번호를 확인해 주세요.' }, { status: 401 });
      currentUser =
        body.username === 'university'
          ? university
          : { id: '2103156', name: '이도윤', role: 'student', studentId: '2103156', schoolId };
      return Response.json(currentUser);
    }
    if (url === '/api/presentations') return Response.json([]);
    if (url.endsWith('/download')) {
      const entry = state.credentials.find(
        (item) => item.credential.payload.credentialId === url.split('/')[3]
      );
      assert.ok(entry);
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText('Demo certificate');
      pdf.catalog.set(
        PDFName.of(PDF_VERIFICATION_KEY),
        PDFString.of(pdfVerificationValue(entry.credential))
      );
      const buffer = await signCredentialPdf(
        await pdf.save({ useObjectStreams: false }),
        entry.credential,
        ({ domain, types, value }) => wallet.signTypedData(domain, types, value)
      );
      return new Response(new Uint8Array(buffer), {
        headers: { 'Content-Type': 'application/pdf' }
      });
    }
    if (url === '/api/demo/account') {
      const accounts = currentUser?.demoAccounts;
      const selection = JSON.parse(String(init?.body));
      const account = accounts?.find((candidate) =>
        selection.role ? candidate.role === selection.role : candidate.id === selection.accountId
      );
      assert.ok(account);
      currentUser = { ...account, demoAccounts: accounts };
      return Response.json(currentUser);
    }
    if (url === '/api/demo/reset') {
      const accounts = currentUser?.demoAccounts;
      const account = accounts?.find((candidate) => candidate.id === '2103156');
      assert.ok(account);
      state.credentials = [];
      currentUser = { ...account, demoAccounts: accounts };
      return Response.json(currentUser);
    }
    if (url === '/api/bootstrap')
      return Response.json({
        ...state,
        user: currentUser,
        students:
          currentUser?.role === 'student'
            ? state.students.filter((s) => s.id === currentUser?.studentId)
            : state.students,
        credentials:
          currentUser?.role === 'student'
            ? state.credentials.filter((c) => c.studentId === currentUser?.studentId)
            : state.credentials
      });
    if (url === '/api/credentials' && init?.method === 'POST') {
      postCount++;
      const body = JSON.parse(String(init.body));
      const entry = await entryFor(state.students.find((s) => s.id === body.studentId)!);
      state.credentials.unshift(entry);
      return Response.json(entry, { status: 201 });
    }
    if (url.endsWith('/revoke') && init?.method === 'POST') {
      const credentialId = url.split('/')[3];
      const entry = state.credentials.find(
        (c) => c.credential.payload.credentialId === credentialId
      )!;
      entry.revoked = true;
      entry.revokedAt = new Date().toISOString();
      entry.revokeReason = JSON.parse(String(init.body)).reason;
      return Response.json(entry);
    }
    throw new Error(`Unexpected request in component test: ${url}`);
  };
});
afterEach(() => {
  cleanup();
  globalThis.fetch = fetchOriginal;
});
async function openApp() {
  render(<App />);
  await screen.findByRole('heading', { name: /학력의 증명/ });
  return userEvent.setup();
}

test('로그인 후 서버 계정에 맞는 메뉴를 표시하고 로그아웃한다', async () => {
  currentUser = undefined;
  render(<App />);
  await screen.findByRole('heading', { name: '학력증명 워크스페이스' });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('아이디'), '2103156');
  await user.type(screen.getByLabelText('비밀번호'), 'wrong');
  await user.click(screen.getByRole('button', { name: '로그인' }));
  await screen.findByRole('alert');
  await user.clear(screen.getByLabelText('비밀번호'));
  await user.type(screen.getByLabelText('비밀번호'), 'Demo!2026');
  await user.click(screen.getByRole('button', { name: '로그인' }));
  await screen.findByRole('heading', { name: /학력의 증명/ });
  const nav = screen.getByRole('navigation', { name: '주 메뉴' });
  assert.equal(within(nav).queryByRole('button', { name: '증명서 발급' }), null);
  assert.ok(within(nav).getByRole('button', { name: '내 증명서' }));
  assert.equal(screen.queryByRole('group', { name: '시연 역할 전환' }), null);
  assert.equal(screen.queryByLabelText('데모 역할'), null);
  await user.click(within(nav).getByRole('button', { name: '내 증명서' }));
  assert.ok(screen.getByText('아직 발급된 증명서가 없습니다'));
  await user.click(screen.getByRole('button', { name: '로그아웃' }));
  await screen.findByRole('heading', { name: '학력증명 워크스페이스' });
});

test('발급 대상 선택·제출·성공 안내가 연결되고 중복 버튼은 비활성화된다', async () => {
  const user = await openApp();
  await user.click(
    within(screen.getByRole('navigation')).getByRole('button', { name: '증명서 발급' })
  );
  const select = screen.getByLabelText('발급 대상 학생');
  const existing = within(select).getByRole('option', { name: /김민준/ }) as HTMLOptionElement;
  const enrolled = within(select).getByRole('option', { name: /박지호/ }) as HTMLOptionElement;
  assert.match(existing.textContent ?? '', /유효 증명서 있음/);
  assert.ok(enrolled.disabled);
  const submit = within(screen.getByRole('main')).getByRole('button', { name: '증명서 발급' });
  assert.ok((submit as HTMLButtonElement).disabled);
  await user.selectOptions(select, '2103156');
  await user.click(submit);
  await screen.findByText('발급이 완료되었습니다');
  assert.equal(postCount, 1);
  assert.ok((submit as HTMLButtonElement).disabled);
});

test('검색·상태 필터와 빈 결과 안내가 동작한다', async () => {
  const user = await openApp();
  await user.click(
    within(screen.getByRole('navigation')).getByRole('button', { name: '증명서 관리' })
  );
  await user.type(screen.getByLabelText('증명서 검색'), '없는이름');
  assert.ok(screen.getByText('검색 결과가 없습니다'));
  await user.click(screen.getByLabelText('검색 초기화'));
  assert.ok(screen.getByRole('button', { name: /김민준 졸업증명서/ }));
  await user.selectOptions(screen.getByLabelText('상태 필터'), 'revoked');
  assert.ok(screen.getByText('검색 결과가 없습니다'));
});

test('상세 창에서 취소한 뒤 목록 상태가 갱신된다', async () => {
  const user = await openApp();
  await user.click(screen.getByRole('button', { name: '김민준 증명서 상세' }));
  await user.click(screen.getByRole('button', { name: '이 증명서 발급 취소' }));
  const dialog = screen.getByRole('dialog', { name: '증명서 발급 취소' });
  await user.click(within(dialog).getByRole('button', { name: '발급 취소' }));
  await waitFor(() =>
    assert.equal(screen.queryByRole('dialog', { name: '증명서 발급 취소' }), null)
  );
  assert.ok(screen.getByText('취소됨'));
});

test('학생은 내 증명서에서 본인 증명서를 취소할 수 있다', async () => {
  const student = state.students[0];
  currentUser = {
    id: student.id,
    name: student.name,
    role: 'student',
    schoolId: student.schoolId,
    studentId: student.id
  };
  const user = await openApp();
  await user.click(
    within(screen.getByRole('navigation')).getByRole('button', { name: '내 증명서' })
  );
  await user.click(screen.getByRole('button', { name: /김민준 졸업증명서/ }));
  await user.click(screen.getByRole('button', { name: '이 증명서 발급 취소' }));
  const dialog = screen.getByRole('dialog', { name: '증명서 발급 취소' });
  await user.click(within(dialog).getByRole('button', { name: '돌아가기' }));
  assert.equal(state.credentials[0].revoked, false);
  await user.click(screen.getByRole('button', { name: '이 증명서 발급 취소' }));
  await user.click(
    within(screen.getByRole('dialog', { name: '증명서 발급 취소' })).getByRole('button', {
      name: '발급 취소'
    })
  );
  await screen.findByText('취소됨', { exact: true });
  await user.click(screen.getByRole('button', { name: /김민준 졸업증명서/ }));
  assert.equal(screen.queryByRole('button', { name: '이 증명서 발급 취소' }), null);
  assert.ok(screen.getByText('본인 요청'));
});

test('관리자는 역할 탭을 전환하고 확인 후 학생 화면에서 다시 시작할 수 있다', async () => {
  const student = state.students[1];
  const studentAccount: SessionUser = {
    id: student.id,
    name: student.name,
    role: 'student',
    schoolId: student.schoolId,
    studentId: student.id
  };
  const company: SessionUser = { id: 'company', name: '새봄기업 채용팀', role: 'company' };
  currentUser = { ...studentAccount, demoAccounts: [university, studentAccount, company] };
  const user = await openApp();
  const tabs = () => within(screen.getByRole('group', { name: '시연 역할 전환' }));
  const nav = () => within(screen.getByRole('navigation', { name: '주 메뉴' }));
  await user.click(tabs().getByRole('button', { name: '대학' }));
  await nav().findByRole('button', { name: '증명서 발급' });
  await user.click(tabs().getByRole('button', { name: '기업' }));
  await waitFor(() => assert.equal(nav().queryByRole('button', { name: '증명서 발급' }), null));
  await user.click(screen.getByRole('button', { name: '시연 초기화' }));
  const reset = () => within(screen.getByRole('dialog', { name: '시연 초기화' }));
  await user.click(reset().getByRole('button', { name: '돌아가기' }));
  assert.equal(state.credentials.length, 1);
  await user.click(screen.getByRole('button', { name: '시연 초기화' }));
  await user.click(reset().getByRole('button', { name: '초기화하기' }));
  await nav().findByRole('button', { name: '내 증명서' });
  assert.equal(tabs().getByRole('button', { name: '학생' }).getAttribute('aria-pressed'), 'true');
  assert.equal(state.credentials.length, 0);
});

test('변조 PDF 샘플은 파일 서명 검사 실패와 이유를 화면에 표시한다', async () => {
  const user = await openApp();
  await user.click(
    within(screen.getByRole('navigation')).getByRole('button', { name: '증명서 검증' })
  );
  await user.click(screen.getByRole('button', { name: '내용 변조' }));
  await screen.findByText('변조_김민준_졸업증명서.pdf');
  await user.click(screen.getByRole('button', { name: '검증하기' }));
  await screen.findByRole('heading', { name: 'PDF 파일이 변경되었습니다' });
  assert.ok(
    screen.getByText('발급기관의 PDF 서명이 일치하지 않습니다. 내려받은 원본으로 검증하세요.')
  );
});

test('잘못된 PDF 업로드는 오류를 표시하고 검증 버튼을 비활성화한다', async () => {
  const user = await openApp();
  await user.click(
    within(screen.getByRole('navigation')).getByRole('button', { name: '증명서 검증' })
  );
  const file = new dom.window.File(['invalid pdf'], 'broken.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => new TextEncoder().encode('invalid pdf').buffer
  });
  await user.upload(screen.getByLabelText('증명서 파일 선택'), file);
  await screen.findByRole('alert');
  assert.ok((screen.getByRole('button', { name: '검증하기' }) as HTMLButtonElement).disabled);
  assert.match(screen.getByRole('alert').textContent ?? '', /PDF/);
});

test('서버 연결 실패 시 재시도 안내를 표시한다', async () => {
  globalThis.fetch = async () => {
    throw new Error('offline');
  };
  render(<App />);
  await screen.findByRole('alert');
  assert.ok(screen.getByRole('button', { name: '다시 연결' }));
});
