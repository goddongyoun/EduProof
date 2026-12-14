import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Copy,
  ExternalLink,
  FileCheck2,
  FilePlus2,
  FileText,
  GraduationCap,
  History,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
  Menu,
  Plus,
  Search,
  ShieldCheck,
  Wallet,
  X,
  XCircle
} from 'lucide-react';
import type {
  AuthUser,
  Bootstrap,
  CredentialEntry,
  DemoSelection,
  Student,
  SessionUser
} from '../shared/types';
import type { Credential } from '../shared/protocol';
import { digestPayload, isExpired } from '../shared/protocol';
import { Auth, type DemoAction } from './Auth';
import { Holder } from './Holder';
import { Verification } from './Verification';
import { verificationStages } from '../shared/holder';
import { api, date, downloadCredential, loadBootstrap, shortHash, time } from './lib';

type Role = 'university' | 'student' | 'company';
type Page = 'dashboard' | 'issue' | 'credentials' | 'verify' | 'activity' | 'guide' | 'holder';
const roles: Record<Role, string> = {
  university: '대학 담당자',
  student: '학생 · 졸업생',
  company: '기업 담당자'
};
const labels: Record<Page, string> = {
  dashboard: '대시보드',
  issue: '증명서 발급',
  credentials: '증명서 관리',
  verify: '증명서 검증',
  activity: '블록체인 기록',
  guide: '시연 가이드',
  holder: '제출자 확인'
};

export function App() {
  return (
    <Auth>
      {(user, logout, demoAction) => (
        <Workspace user={user} logout={logout} demoAction={demoAction} />
      )}
    </Auth>
  );
}

function Workspace({
  user,
  logout,
  demoAction
}: {
  user: AuthUser;
  logout: () => Promise<void>;
  demoAction: (action: DemoAction) => Promise<void>;
}) {
  const [data, setData] = useState<Bootstrap>();
  const [loadError, setLoadError] = useState('');
  const role = user.role;
  const schoolId = user.schoolId ?? '';
  const studentId = user.studentId ?? '';
  const [page, setPage] = useState<Page>('dashboard');
  const [detail, setDetail] = useState<CredentialEntry>();
  const [revokeTarget, setRevokeTarget] = useState<CredentialEntry>();
  const [revokeReason, setRevokeReason] = useState('');
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState('');
  const [verifyInitial, setVerifyInitial] = useState<Credential>();
  const [verifyKey, setVerifyKey] = useState(0);
  const [toast, setToast] = useState('');
  const [mobileNav, setMobileNav] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  async function refresh() {
    try {
      const result = await loadBootstrap();
      if (result.user && result.user.id !== user.id) {
        window.dispatchEvent(new Event('eduproof-account-changed'));
        return;
      }
      setData(result);

      setLoadError('');
    } catch {
      setLoadError(
        '업무 서버에 연결할 수 없습니다. 터미널에서 npm run dev가 실행 중인지 확인해 주세요.'
      );
    }
  }
  useEffect(() => {
    void refresh();
    const refreshTimer = setInterval(() => void refresh(), 15000);
    return () => {
      clearInterval(refreshTimer);
      clearTimeout(toastTimer.current);
    };
  }, []);
  const notify = (message: string) => {
    clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => setToast(''), 4500);
  };
  const navigate = (next: Page) => {
    if (next === 'issue' && role !== 'university') return;
    setPage(next);
    setMobileNav(false);
    if (next === 'activity') void refresh();
    if (next === 'verify') {
      setVerifyInitial(undefined);
      setVerifyKey((k) => k + 1);
    }
  };
  const verify = (entry: CredentialEntry) => {
    setDetail(undefined);
    setVerifyInitial(entry.credential);
    setVerifyKey((k) => k + 1);
    setPage('verify');
  };
  const school = data?.schools.find((s) => s.id === schoolId);
  const student = data?.students.find((s) => s.id === studentId);
  const entries =
    data?.credentials.filter((e) =>
      role === 'university'
        ? e.schoolId === schoolId
        : role === 'student'
          ? e.studentId === studentId
          : true
    ) ?? [];
  const nav: { id: Page; icon: typeof LayoutDashboard; label: string }[] = [
    { id: 'dashboard', icon: LayoutDashboard, label: '대시보드' },
    ...(role === 'university'
      ? [{ id: 'issue' as Page, icon: FilePlus2, label: '증명서 발급' }]
      : []),
    ...(role !== 'company'
      ? [
          {
            id: 'credentials' as Page,
            icon: role === 'student' ? Wallet : FileText,
            label: role === 'student' ? '내 증명서' : '증명서 관리'
          }
        ]
      : []),
    { id: 'verify', icon: ShieldCheck, label: '증명서 검증' },
    { id: 'activity', icon: History, label: '블록체인 기록' },
    ...(role !== 'university'
      ? [{ id: 'holder' as Page, icon: LockKeyhole, label: '제출자 확인' }]
      : [])
  ];

  async function revoke() {
    if (!revokeTarget) return;
    setRevoking(true);
    setRevokeError('');
    try {
      await api(`/credentials/${revokeTarget.credential.payload.credentialId}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: revokeReason })
      });
      await refresh();
      setRevokeTarget(undefined);
      setDetail(undefined);
      notify('취소 기록이 블록체인에 등록되었습니다.');
    } catch (error) {
      setRevokeError((error as Error).message);
    } finally {
      setRevoking(false);
    }
  }

  async function changeDemo(action: DemoAction) {
    setDemoBusy(true);
    setDemoError('');
    try {
      await demoAction(action);
    } catch (error) {
      setDemoError((error as Error).message);
    } finally {
      setDemoBusy(false);
    }
  }

  return (
    <div className="app-shell">
      {mobileNav && (
        <button
          className="nav-backdrop"
          aria-label="메뉴 닫기"
          onClick={() => setMobileNav(false)}
        />
      )}
      <aside className={`sidebar ${mobileNav ? 'open' : ''}`}>
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate('dashboard');
          }}
          className="brand"
        >
          <span className="brand-mark">
            E<span />
          </span>
          EduProof<span className="brand-period">.</span>
        </a>
        <div className="workspace-label">ACADEMIC WORKSPACE</div>
        <div className="organization">
          <span className="organization-icon">
            {role === 'university' ? (
              <Building2 size={20} />
            ) : role === 'student' ? (
              <GraduationCap size={20} />
            ) : (
              <ShieldCheck size={20} />
            )}
          </span>
          <div>
            <strong>
              {role === 'university'
                ? (school?.name ?? '대학 워크스페이스')
                : role === 'student'
                  ? `${student?.name ?? ''}의 보관함`
                  : '기업 검증 센터'}
            </strong>
            <span>
              {role === 'university'
                ? '학사행정팀'
                : role === 'student'
                  ? '내 학력증명 관리'
                  : '채용 담당자'}
            </span>
          </div>
        </div>
        <nav aria-label="주 메뉴">
          {nav.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${page === item.id ? 'active' : ''}`}
              onClick={() => navigate(item.id)}
            >
              <item.icon size={19} />
              <span>{item.label}</span>
              {page === item.id && <span className="nav-current" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button
            className={`nav-item ${page === 'guide' ? 'active' : ''}`}
            onClick={() => navigate('guide')}
          >
            <CircleHelp size={19} />
            <span>시연 가이드</span>
            <ArrowUpRight size={15} />
          </button>
          <div className="demo-note">
            <span className="demo-dot" />
            FINAL PROTOTYPE
            <p>
              가상 대학과 학적으로
              <br />
              핵심 흐름을 경험해 보세요.
            </p>
          </div>
          <div className="sidebar-foot">
            <span>EduProof</span>
            <span>v0.2</span>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className={`topbar${user.demoAccounts ? ' demo-topbar' : ''}`}>
          <div className="breadcrumb">
            <button
              className="icon-button menu-button"
              aria-label="메뉴 열기"
              onClick={() => setMobileNav(true)}
            >
              <Menu size={22} />
            </button>
            <span>워크스페이스</span>
            <ChevronRight size={14} />
            <strong>
              {page === 'credentials' && role === 'student' ? '내 증명서' : labels[page]}
            </strong>
          </div>
          <div className="header-actions">
            <span className="live-label">
              <span className={`status-dot ${loadError ? 'offline' : ''}`} />
              {loadError ? 'API 연결 확인' : 'Local EVM'}
            </span>
            <span className="header-divider" />
            <span>
              {user.name} · {roles[role]}
            </span>
            <button className="button secondary" disabled={demoBusy} onClick={() => void logout()}>
              로그아웃
            </button>
            <span className="avatar">
              {role === 'university' ? '학' : role === 'student' ? student?.name.slice(0, 1) : '기'}
            </span>
          </div>
          {user.demoAccounts && (
            <DemoControls
              user={user}
              accounts={user.demoAccounts}
              busy={demoBusy}
              onSwitch={(selection) => void changeDemo(selection)}
              onReset={() => {
                setDemoError('');
                setConfirmReset(true);
              }}
            />
          )}
        </header>
        {demoError && !confirmReset && (
          <p className="error-inline demo-switch-error" role="alert">
            {demoError}
          </p>
        )}
        <main className="content">
          {!data ? (
            <div className="panel loading-panel">
              {loadError ? (
                <>
                  <XCircle size={30} />
                  <h2>서버 연결을 확인해 주세요</h2>
                  <p>{loadError}</p>
                  <button className="button primary" onClick={() => void refresh()}>
                    다시 연결
                  </button>
                </>
              ) : (
                <>
                  <LoaderCircle className="spin" size={28} />
                  <h2>워크스페이스를 준비하고 있어요</h2>
                  <p>가상 대학과 블록체인 발급 기록을 불러옵니다.</p>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="context-row">
                <span className="eyebrow">
                  {role === 'university'
                    ? 'UNIVERSITY PORTAL'
                    : role === 'student'
                      ? 'STUDENT WALLET'
                      : 'VERIFICATION CENTER'}
                </span>
                <span className="context-caption">
                  {role === 'company' ? '기업 검증 계정' : school?.name}{' '}
                  {role === 'student' ? `· ${student?.name}` : ''}
                </span>
              </div>
              {loadError && (
                <div className="error-inline">
                  <XCircle size={17} />
                  {loadError}
                  <button onClick={() => void refresh()}>다시 연결</button>
                </div>
              )}
              {(page === 'holder' || (page === 'dashboard' && role === 'student')) &&
                role !== 'university' && <Holder data={data} refresh={refresh} />}
              {page === 'dashboard' && (
                <Dashboard
                  data={data}
                  entries={entries}
                  role={role}
                  schoolId={schoolId}
                  onNavigate={navigate}
                  onDetail={setDetail}
                  onVerify={verify}
                />
              )}
              {page === 'issue' && role === 'university' && (
                <Issue
                  data={data}
                  schoolId={schoolId}
                  onIssued={async (entry) => {
                    await refresh();
                    notify('증명서 발급과 블록체인 등록을 완료했습니다.');
                    return entry;
                  }}
                  onDetail={setDetail}
                  onCancel={() => navigate('credentials')}
                />
              )}
              {page === 'credentials' && (
                <>
                  <PageTitle
                    title={
                      role === 'student' ? '내 학력을, 내 손안에.' : '발급한 증명서를 관리하세요'
                    }
                    description={
                      role === 'student'
                        ? '학교가 서명한 원본을 보관하고 필요할 때 직접 검증하세요.'
                        : '발급 현황을 확인하고, 정정이 필요한 증명서를 취소할 수 있습니다.'
                    }
                  >
                    {role === 'university' && (
                      <button className="button primary" onClick={() => navigate('issue')}>
                        <Plus size={17} />새 증명서 발급
                      </button>
                    )}
                  </PageTitle>
                  <CredentialTable entries={entries} onDetail={setDetail} onVerify={verify} />
                </>
              )}
              {page === 'verify' && (
                <>
                  <PageTitle
                    title="신뢰를 확인하는 가장 확실한 방법"
                    description="원본의 전자서명과 블록체인 기록을 직접 대조합니다."
                  />
                  <Verification
                    key={verifyKey}
                    config={data.chain}
                    entries={data.credentials}
                    initial={verifyInitial}
                    canRequestHolder={role === 'company'}
                    onRecorded={refresh}
                  />
                </>
              )}
              {page === 'activity' && <ActivityPage data={data} />}
              {page === 'guide' && <Guide onNavigate={navigate} />}
              <footer className="page-footer">
                <span>EduProof · Academic credentials, independently verified.</span>
                <span>가상 데이터 · 최종발표 프로토타입</span>
              </footer>
            </>
          )}
        </main>
      </div>
      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 size={19} />
          {toast}
          <button aria-label="알림 닫기" onClick={() => setToast('')}>
            <X size={15} />
          </button>
        </div>
      )}
      {detail && (
        <Modal title="졸업증명서 상세" onClose={() => setDetail(undefined)}>
          <CertificateDetail
            entry={detail}
            onVerify={() => verify(detail)}
            onDownload={async () => {
              try {
                await downloadCredential(detail.credential);
                notify('졸업증명서 PDF를 내려받았습니다.');
              } catch (error) {
                notify((error as Error).message);
              }
            }}
            onRevoke={
              !detail.revoked &&
              ((role === 'university' && detail.schoolId === schoolId) ||
                (role === 'student' && detail.studentId === studentId))
                ? () => {
                    setRevokeTarget(detail);
                    setRevokeError('');
                    setRevokeReason(role === 'student' ? '본인 요청' : '학적 정보 정정');
                  }
                : undefined
            }
            onCopy={notify}
          />
        </Modal>
      )}
      {revokeTarget && (
        <Modal
          title="증명서 발급 취소"
          onClose={() => {
            if (!revoking) setRevokeTarget(undefined);
          }}
          small
        >
          <div className="revoke-body">
            <span className="danger-icon">
              <XCircle size={27} />
            </span>
            <h2>{revokeTarget.credential.payload.subject.name}님의 증명서를 취소할까요?</h2>
            <p>
              취소 이력은 블록체인에 기록되며 되돌릴 수 없습니다. 새 증명서는 대학이 발급할 수
              있습니다.
            </p>
            <label className="field">
              취소 사유
              <textarea
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                maxLength={200}
                rows={3}
                disabled={revoking}
              />
            </label>
            {revokeError && (
              <p className="error-inline" role="alert">
                {revokeError}
              </p>
            )}
            <div className="modal-actions">
              <button
                className="button secondary"
                disabled={revoking}
                onClick={() => setRevokeTarget(undefined)}
              >
                돌아가기
              </button>
              <button
                className="button danger"
                disabled={revoking || revokeReason.trim().length < 2}
                onClick={() => void revoke()}
              >
                {revoking ? (
                  <>
                    <LoaderCircle size={17} className="spin" />
                    취소 기록 중
                  </>
                ) : (
                  '발급 취소'
                )}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {confirmReset && (
        <Modal
          title="시연 초기화"
          small
          onClose={() => {
            if (!demoBusy) setConfirmReset(false);
          }}
        >
          <div className="revoke-body">
            <h2>시연을 처음부터 다시 시작할까요?</h2>
            <p>
              발급·취소 목록, 학생 키 등록, 제출 요청을 초기화합니다. 이전 증명서는 새 등록소에서
              검증할 수 없습니다. 초기화가 끝나면 이도윤 학생 화면에서 다시 시작합니다.
            </p>
            {demoError && (
              <p className="error-inline" role="alert">
                {demoError}
              </p>
            )}
            <div className="modal-actions">
              <button
                className="button secondary"
                disabled={demoBusy}
                onClick={() => setConfirmReset(false)}
              >
                돌아가기
              </button>
              <button
                className="button danger"
                disabled={demoBusy}
                onClick={() => void changeDemo('reset')}
              >
                {demoBusy ? '초기화 중' : '초기화하기'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function DemoControls({
  user,
  accounts,
  busy,
  onSwitch,
  onReset
}: {
  user: SessionUser;
  accounts: SessionUser[];
  busy: boolean;
  onSwitch: (selection: DemoSelection) => void;
  onReset: () => void;
}) {
  const tabs = [
    { label: '대학', role: 'university' },
    { label: '학생', role: 'student' },
    { label: '기업', role: 'company' }
  ] as const;
  return (
    <div className="demo-controls">
      <div className="demo-role-tabs" role="group" aria-label="시연 역할 전환">
        {tabs.map((tab) => (
          <button
            key={tab.role}
            type="button"
            aria-pressed={user.role === tab.role}
            disabled={busy}
            onClick={() => {
              if (user.role !== tab.role) onSwitch({ role: tab.role });
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <select
        aria-label="시연 계정"
        disabled={busy}
        value={user.id}
        onChange={(event) => onSwitch({ accountId: event.target.value })}
      >
        {accounts
          .filter((account) => account.role === user.role)
          .map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}
            </option>
          ))}
      </select>
      <button type="button" className="button secondary" disabled={busy} onClick={onReset}>
        시연 초기화
      </button>
    </div>
  );
}

function PageTitle({
  title,
  description,
  children
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="page-title">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children}
    </div>
  );
}

function Dashboard({
  data,
  entries,
  role,
  schoolId,
  onNavigate,
  onDetail,
  onVerify
}: {
  data: Bootstrap;
  entries: CredentialEntry[];
  role: Role;
  schoolId: string;
  onNavigate: (page: Page) => void;
  onDetail: (entry: CredentialEntry) => void;
  onVerify: (entry: CredentialEntry) => void;
}) {
  const active = entries.filter((c) => !c.revoked && !isExpired(c.credential.payload)).length;
  const recentActivity = data.activity
    .filter(
      (a) =>
        role !== 'university' || a.schoolName === data.schools.find((s) => s.id === schoolId)?.name
    )
    .slice(0, 3);
  if (role === 'company')
    return (
      <>
        <PageTitle
          title="제출받은 학력을 확인하세요"
          description="학생에게 받은 증명서 PDF를 검증한 뒤, 일회성 서명으로 제출자 키를 확인합니다."
        />
        <section className="panel holder-panel">
          <h2>기업 검증 순서</h2>
          <p>① 원본 업로드·검증 → ② 제출 확인 요청 → ③ 학생 승인·서명 → ④ 문서·제출자 최종 확인</p>
          <p>
            유효한 문서만 제출을 요청할 수 있습니다. 발급 후 7일이 지나거나 취소된 원본은
            거부합니다.
          </p>
          <div className="detail-actions">
            <button className="button primary" onClick={() => onNavigate('verify')}>
              증명서 검증하기
            </button>
            <button className="button secondary" onClick={() => onNavigate('holder')}>
              제출 요청 확인
            </button>
          </div>
        </section>
      </>
    );
  return (
    <>
      <section className="welcome-hero">
        <div className="hero-copy">
          <span className="hero-kicker">
            <span />A NEW STANDARD OF TRUST
          </span>
          <h1>
            학력의 증명,
            <br />
            <span>신뢰의 연결.</span>
          </h1>
          <p>
            {role === 'university'
              ? '학교가 발급하고, 학생이 보관하고, 기업이 직접 검증하는\n새로운 학력증명 워크스페이스.'
              : role === 'student'
                ? '당신의 학력을 증명하는 원본.\n직접 보관하고, 어디서든 신뢰를 전달하세요.'
                : '제출받은 증명서의 출처와 현재 상태를\n블록체인 기록으로 직접 확인하세요.'}
          </p>
          <button
            className="button hero-button"
            onClick={() =>
              onNavigate(
                role === 'university' ? 'issue' : role === 'student' ? 'credentials' : 'verify'
              )
            }
          >
            {role === 'university'
              ? '새 증명서 발급'
              : role === 'student'
                ? '내 증명서 보기'
                : '증명서 검증하기'}
            <ArrowUpRight size={18} />
          </button>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="art-orbit orbit-one" />
          <div className="art-orbit orbit-two" />
          <div className="floating-label">
            <span className="status-dot" />
            VERIFIED ON CHAIN
          </div>
          <div className="hero-document">
            <div className="mini-doc-header">
              <GraduationCap size={26} />
              <span>
                EDUPROOF
                <br />
                ACADEMIC RECORD
              </span>
            </div>
            <span className="mini-doc-caption">CERTIFICATE OF</span>
            <strong>Graduation</strong>
            <div className="doc-rule" />
            <div className="doc-placeholder long" />
            <div className="doc-placeholder" />
            <div className="doc-placeholder medium" />
            <div className="mini-doc-footer">
              <span>ISSUED & SIGNED</span>
              <span className="mini-seal">
                <ShieldCheck size={31} />
              </span>
            </div>
          </div>
          <div className="art-coordinate">ORIGINAL · SIGNED · VERIFIABLE</div>
        </div>
      </section>
      <div className="stats-grid">
        {[
          {
            label: role === 'student' ? '보관 중인 증명서' : '전체 발급',
            value: entries.length,
            unit: '건',
            icon: FileText,
            detail: '체인에 등록된 증명서'
          },
          {
            label: '유효한 증명서',
            value: active,
            unit: '건',
            icon: ShieldCheck,
            detail: '취소되지 않은 7일 이내 원본',
            green: true
          },
          {
            label: '취소된 증명서',
            value: entries.filter((c) => c.revoked).length,
            unit: '건',
            icon: History,
            detail: '취소 이력 보존'
          },
          {
            label: '최근 블록',
            value: `#${data.blockNumber}`,
            unit: '',
            icon: LinkIcon,
            detail: 'Local EVM · Chain 31337'
          }
        ].map((stat) => (
          <section className={`stat-card ${stat.green ? 'green' : ''}`} key={stat.label}>
            <div>
              <span>{stat.label}</span>
              <stat.icon size={19} />
            </div>
            <strong>
              {stat.value}
              <small>{stat.unit}</small>
            </strong>
            <p>{stat.detail}</p>
          </section>
        ))}
      </div>
      <div className="dashboard-columns">
        <section className="dashboard-table">
          <div className="section-heading">
            <div>
              <h2>
                {role === 'student' ? '내 증명서' : '최근 발급한 증명서'}
                <span className="count-badge">{entries.length}</span>
              </h2>
              <p>검증 가능한 원본과 발급 상태를 한눈에 확인하세요.</p>
            </div>
            <button className="text-button" onClick={() => onNavigate('credentials')}>
              전체 보기
              <ArrowRight size={15} />
            </button>
          </div>
          <CredentialTable
            entries={entries.slice(0, 4)}
            onDetail={onDetail}
            onVerify={onVerify}
            compact
          />
        </section>
        <aside className="panel flow-card">
          <span className="eyebrow">ONE CONNECTED FLOW</span>
          <h2>증명서 한 장의 여정</h2>
          <div className="flow-stages">
            {[
              { icon: Building2, title: '대학이 발급', text: '학적 확인 후 원본에 서명합니다.' },
              { icon: Wallet, title: '학생이 보관', text: '서명된 원본을 내려받습니다.' },
              { icon: ShieldCheck, title: '기업이 검증', text: '공유된 기록과 직접 대조합니다.' }
            ].map((step, i) => (
              <div className="flow-stage" key={step.title}>
                <span className="flow-icon">
                  <step.icon size={19} />
                </span>
                <div>
                  <span>0{i + 1}</span>
                  <strong>{step.title}</strong>
                  <p>{step.text}</p>
                </div>
              </div>
            ))}
          </div>
          <button className="text-button" onClick={() => onNavigate('guide')}>
            시연 흐름 살펴보기
            <ArrowUpRight size={15} />
          </button>
        </aside>
      </div>
      <section className="recent-activity">
        <div className="section-heading">
          <h2>최근 활동</h2>
          <button className="text-button" onClick={() => onNavigate('activity')}>
            기록 보기
            <ArrowRight size={15} />
          </button>
        </div>
        <div className="activity-strip">
          {recentActivity.map((a) => (
            <div key={a.id}>
              <span className={`activity-icon ${a.type}`}>
                {a.type === 'issue' ? <FileCheck2 size={18} /> : <History size={18} />}
              </span>
              <section>
                <strong>
                  {a.studentName} · {a.type === 'issue' ? '증명서 발급' : '발급 취소'}
                </strong>
                <p>
                  {a.schoolName} · {time(a.at)}
                </p>
              </section>
              <span className="block-pill">#{a.blockNumber}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
function LinkIcon({ size }: { size?: number }) {
  return <BookOpen size={size} />;
}

function CredentialTable({
  entries,
  onDetail,
  onVerify,
  compact = false
}: {
  entries: CredentialEntry[];
  onDetail: (entry: CredentialEntry) => void;
  onVerify: (entry: CredentialEntry) => void;
  compact?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const filtered = entries.filter((entry) => {
    const p = entry.credential.payload;
    return (
      `${p.subject.name} ${p.subject.studentId} ${p.subject.department} ${p.issuer.name}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (status === 'all' ||
        (status === 'revoked'
          ? entry.revoked
          : status === 'expired'
            ? !entry.revoked && isExpired(entry.credential.payload)
            : !entry.revoked && !isExpired(entry.credential.payload)))
    );
  });
  return (
    <div className={`panel credential-table ${compact ? 'compact' : ''}`}>
      {!compact && (
        <div className="table-toolbar">
          <label className="search-field">
            <Search size={17} />
            <input
              aria-label="증명서 검색"
              placeholder="이름, 학번, 학과로 검색"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button aria-label="검색 초기화" onClick={() => setQuery('')}>
                <X size={15} />
              </button>
            )}
          </label>
          <select
            className="filter-select"
            aria-label="상태 필터"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="all">모든 상태</option>
            <option value="valid">유효한 증명서</option>
            <option value="revoked">취소된 증명서</option>
            <option value="expired">만료된 증명서</option>
          </select>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>증명서 / 학생</th>
              {!compact && <th>발급기관</th>}
              <th>발급일</th>
              <th>상태</th>
              <th>
                <span className="sr-only">작업</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((entry) => (
              <tr key={entry.credential.payload.credentialId}>
                <td>
                  <button className="table-identity" onClick={() => onDetail(entry)}>
                    <span className={`file-icon ${entry.revoked ? 'muted' : ''}`}>
                      <FileText size={20} />
                    </span>
                    <span>
                      <strong>
                        {entry.credential.payload.subject.name}
                        <small>졸업증명서</small>
                      </strong>
                      <em>{entry.credential.payload.subject.department}</em>
                    </span>
                  </button>
                </td>
                {!compact && (
                  <td>
                    <span className="school-cell">{entry.credential.payload.issuer.name}</span>
                    <small className="cell-sub">{entry.studentId}</small>
                  </td>
                )}
                <td className="date-cell">{date(entry.credential.payload.issuedAt)}</td>
                <td>
                  <StatusBadge
                    revoked={entry.revoked}
                    expired={isExpired(entry.credential.payload)}
                  />
                </td>
                <td>
                  {compact ? (
                    <button
                      className="icon-button"
                      aria-label={`${entry.credential.payload.subject.name} 증명서 상세`}
                      onClick={() => onDetail(entry)}
                    >
                      <ArrowUpRight size={18} />
                    </button>
                  ) : (
                    <div className="row-actions">
                      <button className="small-button" onClick={() => onVerify(entry)}>
                        검증
                      </button>
                      <button
                        className="icon-button"
                        aria-label={`${entry.credential.payload.subject.name} 원본 다운로드`}
                        onClick={() => {
                          void downloadCredential(entry.credential).catch((error: Error) =>
                            window.alert(error.message)
                          );
                        }}
                      >
                        <ArrowDownToLine size={18} />
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!filtered.length && (
        <div className="empty-state">
          <FileText size={26} />
          <strong>
            {query || status !== 'all' ? '검색 결과가 없습니다' : '아직 발급된 증명서가 없습니다'}
          </strong>
          <p>
            {query || status !== 'all'
              ? '검색어나 상태 필터를 바꿔 보세요.'
              : '대학 담당자 화면에서 첫 증명서를 발급해 보세요.'}
          </p>
        </div>
      )}
      {!compact && (
        <div className="table-bottom">
          총 {filtered.length}건<span>발급 원본은 PDF로 내려받을 수 있습니다.</span>
        </div>
      )}
    </div>
  );
}
function StatusBadge({ revoked, expired = false }: { revoked: boolean; expired?: boolean }) {
  return (
    <span className={`badge ${revoked || expired ? 'revoked' : 'valid'}`}>
      <span />
      {revoked ? '취소됨' : expired ? '만료됨' : '유효'}
    </span>
  );
}

function Issue({
  data,
  schoolId,
  onIssued,
  onDetail,
  onCancel
}: {
  data: Bootstrap;
  schoolId: string;
  onIssued: (entry: CredentialEntry) => Promise<CredentialEntry>;
  onDetail: (entry: CredentialEntry) => void;
  onCancel: () => void;
}) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<CredentialEntry>();
  useEffect(() => {
    setSelected('');
    setError('');
    setSuccess(undefined);
  }, [schoolId]);
  const school = data.schools.find((s) => s.id === schoolId)!;
  const candidates = data.students.filter((s) => s.schoolId === schoolId);
  const student = candidates.find((s) => s.id === selected);
  const active = (id: string) =>
    data.credentials.some(
      (c) => c.studentId === id && !c.revoked && !isExpired(c.credential.payload)
    );
  async function submit(expiredDemo = false) {
    if (!student) return;
    setBusy(true);
    setError('');
    try {
      const entry = await api<CredentialEntry>(expiredDemo ? '/demo/expired' : '/credentials', {
        method: 'POST',
        body: JSON.stringify({ studentId: student.id })
      });
      await onIssued(entry);
      setSuccess(entry);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageTitle
        title="새로운 증명을 발급하세요"
        description="학적 정보를 확인하면 학교의 전자서명과 블록체인 등록을 함께 처리합니다."
      />
      <div className="issue-layout">
        <section className="panel issue-form">
          <div className="form-step">
            <span>01</span>
            <div>
              <h2>발급 대상 선택</h2>
              <p>가상 학적 데이터에서 졸업한 학생을 선택하세요.</p>
            </div>
          </div>
          <label className="field">
            학생
            <select
              aria-label="발급 대상 학생"
              disabled={busy}
              value={selected}
              onChange={(e) => {
                setSelected(e.target.value);
                setSuccess(undefined);
                setError('');
              }}
            >
              <option value="">학생을 선택해 주세요</option>
              {candidates.map((s) => (
                <option value={s.id} key={s.id} disabled={!s.eligible || !s.holderAddress}>
                  {s.name} · {s.id} · {s.department}
                  {!s.eligible
                    ? ' (재학 중)'
                    : !s.holderAddress
                      ? ' (학생 키 미등록)'
                      : active(s.id)
                        ? ' (유효 증명서 있음)'
                        : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="student-info-grid">
            <ReadField label="성명" value={student?.name} />
            <ReadField label="학번" value={student?.id} />
            <ReadField label="학과" value={student?.department} />
            <ReadField label="학위" value={student?.degree} />
            <ReadField
              label="졸업일"
              value={student?.graduationDate ? date(student.graduationDate) : undefined}
            />
            <ReadField label="학적 상태" value={student ? '졸업' : undefined} />
          </div>
          <div className="form-divider" />
          <div className="form-step">
            <span>02</span>
            <div>
              <h2>발급 정보 확인</h2>
              <p>선택한 학적 정보로 원본을 생성합니다.</p>
            </div>
          </div>
          <div className="issue-summary">
            <div>
              <span>증명서 종류</span>
              <strong>졸업증명서</strong>
            </div>
            <div>
              <span>발급기관</span>
              <strong>{school.name}</strong>
            </div>
            <div>
              <span>유효기간</span>
              <strong>발급 시각부터 7일</strong>
            </div>
            <div>
              <span>서명 방식</span>
              <strong>학교 키 · EIP-712</strong>
            </div>
            <div>
              <span>등록 네트워크</span>
              <strong>
                <span className="status-dot" />
                Local EVM
              </strong>
            </div>
          </div>
          <div className="info-strip">
            <LockKeyhole size={17} />
            <span>
              개인정보 원문은 체인 밖에 보관합니다.
              <br />
              체인에는 증명서 ID와 검증용 해시를 등록합니다.
            </span>
          </div>
          {error && (
            <div className="error-inline" role="alert">
              <XCircle size={16} />
              {error}
            </div>
          )}
          {success && (
            <div className="issue-success" role="status">
              <CheckCircle2 size={22} />
              <div>
                <strong>발급이 완료되었습니다</strong>
                <p>블록 #{success.blockNumber}에 등록되었습니다.</p>
                <button className="text-button" onClick={() => onDetail(success)}>
                  발급한 증명서 보기
                  <ArrowRight size={15} />
                </button>
              </div>
            </div>
          )}
          <p className="detail-note">
            학생이 먼저 로그인하여 제출용 키를 등록해야 발급할 수 있습니다. 만료된 증명서는 취소
            없이 새로 발급할 수 있습니다.
          </p>
          <button
            className="text-button"
            disabled={!student?.holderAddress || busy}
            onClick={() => void submit(true)}
          >
            시연용: 7일 경과 예시 생성
          </button>
          <p className="detail-note">
            예시는 발급일을 8일 전, 만료일을 1일 전으로 서명합니다. 일반 발급은 현재 시각
            기준입니다.
          </p>
          <div className="form-actions">
            <button className="button secondary" disabled={busy} onClick={onCancel}>
              목록으로
            </button>
            <button
              className="button primary"
              disabled={!student?.holderAddress || busy || active(selected)}
              onClick={() => void submit()}
            >
              {busy ? (
                <>
                  <LoaderCircle className="spin" size={17} />
                  서명 및 체인 등록 중
                </>
              ) : (
                <>
                  <FilePlus2 size={17} />
                  증명서 발급
                </>
              )}
            </button>
          </div>
        </section>
        <aside className="issue-preview">
          <div className="preview-label">
            <span className="eyebrow">LIVE PREVIEW</span>
            <span>발급 전 미리보기</span>
          </div>
          <CertificatePaper
            student={student}
            schoolName={school.name}
            englishName={school.englishName}
          />
          <p className="preview-note">
            발급 후 검증 데이터가 포함된 PDF를 내려받을 수 있습니다.
            <br />이 화면은 가상 학적 기반 미리보기입니다.
          </p>
        </aside>
      </div>
    </>
  );
}
function ReadField({ label, value }: { label: string; value?: string }) {
  return (
    <div className="read-field">
      <span>{label}</span>
      <strong className={!value ? 'placeholder' : ''}>{value ?? '—'}</strong>
    </div>
  );
}

function CertificatePaper({
  student,
  schoolName,
  englishName,
  issuedAt,
  expiresAt,
  revoked = false
}: {
  student?: Pick<Student, 'id' | 'name' | 'department' | 'degree' | 'graduationDate'>;
  schoolName: string;
  englishName?: string;
  issuedAt?: string;
  expiresAt?: string;
  revoked?: boolean;
}) {
  const expired = !!expiresAt && Date.parse(expiresAt) <= Date.now();
  return (
    <div className={`certificate-paper ${revoked || expired ? 'withdrawn' : ''}`}>
      <div className="paper-top">
        <GraduationCap size={27} />
        <span>
          EDUPROOF
          <br />
          ACADEMIC CREDENTIAL
        </span>
      </div>
      <div className="paper-title">
        <span>CERTIFICATE OF GRADUATION</span>
        <h2>졸업증명서</h2>
      </div>
      <dl className="paper-fields">
        <dt>성명</dt>
        <dd>{student?.name ?? '학생 이름'}</dd>
        <dt>학번</dt>
        <dd>{student?.id ?? '—'}</dd>
        <dt>학과</dt>
        <dd>{student?.department ?? '—'}</dd>
        <dt>학위</dt>
        <dd>{student?.degree ?? '—'}</dd>
        <dt>졸업일</dt>
        <dd>{student ? date(student.graduationDate) : '—'}</dd>
      </dl>
      <p className="paper-statement">
        위 사람은 본 대학교의 소정의 과정을
        <br />
        이수하고 졸업하였음을 증명합니다.
      </p>
      <span className="paper-date">{issuedAt ? date(issuedAt) : '발급 시 날짜가 기재됩니다'}</span>
      <p className="detail-note">
        {expiresAt ? `유효기간: ${time(expiresAt)}까지` : '발급 시각부터 7일간 유효'}
      </p>
      <div className="paper-school">
        <strong>{schoolName}</strong>
        <span>{englishName ?? 'EDUPROOF PARTNER UNIVERSITY'}</span>
        <div className="paper-seal">
          <ShieldCheck size={24} />
          <span>{revoked ? 'REVOKED' : expired ? 'EXPIRED' : 'SIGNED'}</span>
        </div>
      </div>
      <div className="paper-bottom">가상 증명서 · 학교 프로젝트 시연용</div>
      {(revoked || expired) && (
        <span className="revoked-watermark">{revoked ? '취소됨' : '만료됨'}</span>
      )}
    </div>
  );
}

function CertificateDetail({
  entry,
  onVerify,
  onDownload,
  onRevoke,
  onCopy
}: {
  entry: CredentialEntry;
  onVerify: () => void;
  onDownload: () => void;
  onRevoke?: () => void;
  onCopy: (message: string) => void;
}) {
  const p = entry.credential.payload;
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      onCopy('클립보드에 복사했습니다.');
    } catch {
      onCopy('복사하지 못했습니다. 값을 직접 선택해 복사해 주세요.');
    }
  }
  return (
    <div className="detail-content">
      <div className="detail-paper">
        <CertificatePaper
          student={{ ...p.subject, id: p.subject.studentId }}
          schoolName={p.issuer.name}
          issuedAt={p.issuedAt}
          expiresAt={p.expiresAt}
          revoked={entry.revoked}
        />
      </div>
      <div className="detail-information">
        <div className="detail-intro">
          <span className="eyebrow">CREDENTIAL RECORD</span>
          <h2>{p.subject.name}님의 졸업증명서</h2>
          <StatusBadge revoked={entry.revoked} expired={isExpired(entry.credential.payload)} />
        </div>
        <dl className="record-fields">
          <dt>발급기관</dt>
          <dd>{p.issuer.name}</dd>
          <dt>만료 시각</dt>
          <dd>{time(p.expiresAt)} · 발급 후 7일</dd>
          <dt>학생 제출용 키</dt>
          <dd className="mono">{shortHash(p.subject.holderAddress)}</dd>
          {entry.demoExpired && (
            <>
              <dt>시연 예시</dt>
              <dd>7일 경과 예시 · 과거 시각으로 생성</dd>
            </>
          )}
          <dt>발급 시각</dt>
          <dd>{time(p.issuedAt)}</dd>
          <dt>등록 블록</dt>
          <dd>#{entry.blockNumber}</dd>
          <dt>증명서 ID</dt>
          <dd className="copy-value">
            <code title={p.credentialId}>{shortHash(p.credentialId, 8)}</code>
            <button
              className="icon-button"
              aria-label="증명서 ID 복사"
              onClick={() => void copy(p.credentialId)}
            >
              <Copy size={14} />
            </button>
          </dd>
          <dt>발급 거래</dt>
          <dd className="copy-value">
            <code title={entry.txHash}>{shortHash(entry.txHash, 8)}</code>
            <button
              className="icon-button"
              aria-label="거래 해시 복사"
              onClick={() => void copy(entry.txHash)}
            >
              <Copy size={14} />
            </button>
          </dd>
          {entry.revoked && (
            <>
              <dt>취소 사유</dt>
              <dd className="text-red">{entry.revokeReason}</dd>
              <dt>취소 시각</dt>
              <dd>{time(entry.revokedAt!)}</dd>
            </>
          )}
        </dl>
        <div className="detail-actions">
          <button className="button primary" onClick={onDownload}>
            <ArrowDownToLine size={17} />
            증명서 PDF 다운로드
          </button>
          <button className="button secondary" onClick={onVerify}>
            <ShieldCheck size={17} />
            원본 검증하기
          </button>
        </div>
        <details className="raw-details">
          <summary>
            서명·해시 데이터
            <ChevronDown size={16} />
          </summary>
          <dl>
            <dt>검증용 해시</dt>
            <dd className="mono">{digestPayload(p)}</dd>
            <dt>발급기관 서명</dt>
            <dd className="mono">{entry.credential.proof.signature}</dd>
          </dl>
        </details>
        {onRevoke && (
          <button className="revoke-link" onClick={onRevoke}>
            이 증명서 발급 취소
          </button>
        )}
        <p className="detail-note">
          문서의 유효성은 검증 화면에서 현재 체인 상태를 기준으로 확인하세요.
        </p>
      </div>
    </div>
  );
}

function Modal({
  title,
  children,
  onClose,
  small = false
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  small?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={`modal ${small ? 'small' : ''}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
    >
      <div className="modal-header">
        <strong>{title}</strong>
        <button className="icon-button" aria-label="닫기" onClick={onClose}>
          <X size={21} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function ActivityPage({ data }: { data: Bootstrap }) {
  const flows = data.verificationFlows ?? [];
  return (
    <>
      <PageTitle
        title="블록체인 기록"
        description="증명서 발급·취소와 제출 검증 거래를 확인하세요."
      />
      <div className="chain-overview">
        <span className="chain-icon">
          <BookOpen size={27} />
        </span>
        <div>
          <span className="eyebrow">EDUPROOF REGISTRY</span>
          <strong className="mono">{data.chain.registry}</strong>
        </div>
        <span className="pill">
          <span className="status-dot" />
          Chain {data.chain.chainId}
        </span>
        <div className="chain-height">
          <span>최근 조회 블록</span>
          <strong>#{data.blockNumber}</strong>
        </div>
      </div>
      {data.user?.role !== 'university' && (
        <section className="panel activity-table">
          <div className="panel-heading">
            <h2>
              제출 검증 기록<span className="count-badge">{flows.length}</span>
            </h2>
            {data.verificationLog && (
              <code title={data.verificationLog}>
                검증 등록소 {shortHash(data.verificationLog)}
              </code>
            )}
          </div>
          {flows.length === 0 && (
            <p className="detail-note verification-flow-empty">기록된 제출 검증이 없습니다.</p>
          )}
          {flows.map((flow) => (
            <div className="verification-flow" key={flow.id}>
              <header>
                <strong>
                  {flow.studentName} 졸업증명서 · {flow.companyName}
                </strong>
                <code title={flow.id}>검증 ID {shortHash(flow.id)}</code>
              </header>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>단계</th>
                      <th>상태</th>
                      <th>처리 시각</th>
                      <th>블록</th>
                      <th>거래 해시</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verificationStages.map((stage, index) => {
                      const receipt = flow.stages[index];
                      return (
                        <tr key={stage}>
                          <td>
                            {index + 1}. {stage}
                          </td>
                          <td>
                            <span className={`badge ${receipt ? 'valid' : 'neutral'}`}>
                              {receipt ? '기록 완료' : '대기'}
                            </span>
                          </td>
                          <td>{receipt ? time(receipt.at) : '—'}</td>
                          <td>{receipt ? `#${receipt.blockNumber}` : '—'}</td>
                          <td>
                            {receipt ? (
                              <details className="hash-details">
                                <summary>{shortHash(receipt.txHash, 8)}</summary>
                                <code>{receipt.txHash}</code>
                                <br />
                                <span>검증 해시</span>
                                <code>{receipt.commitment}</code>
                              </details>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </section>
      )}
      <section className="panel activity-table">
        <div className="panel-heading">
          <h2>
            거래 기록<span className="count-badge">{data.activity.length}</span>
          </h2>
          <span className="context-caption">발급·취소 이력 · 최신순</span>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>유형</th>
                <th>증명서</th>
                <th>발급기관</th>
                <th>블록</th>
                <th>거래 해시</th>
                <th>처리 시각</th>
              </tr>
            </thead>
            <tbody>
              {data.activity.map((a) => (
                <tr key={a.id}>
                  <td>
                    <span className={`badge ${a.type === 'issue' ? 'valid' : 'revoked'}`}>
                      {a.type === 'issue' ? '발급' : '취소'}
                    </span>
                  </td>
                  <td>
                    <strong>{a.studentName}</strong>
                    <small className="cell-sub">졸업증명서</small>
                  </td>
                  <td>{a.schoolName}</td>
                  <td className="mono">#{a.blockNumber}</td>
                  <td>
                    <code className="hash-select" title={a.txHash}>
                      {shortHash(a.txHash, 8)}
                    </code>
                    <details className="hash-details">
                      <summary>전체 해시</summary>
                      <code>{a.txHash}</code>
                    </details>
                  </td>
                  <td className="date-cell">{time(a.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="info-strip">
        <CircleHelp size={19} />
        <span>
          목록의 학생 이름은 로컬 업무 데이터에서 표시합니다. 스마트 컨트랙트에는 이름·학번·학과를
          저장하지 않습니다.
          <br />
          개발용 체인은 전체 재시작 시 초기화되며, 이전 실행에서 내려받은 원본은 새 등록소에서
          유효하지 않습니다.
        </span>
      </div>
    </>
  );
}

function Guide({ onNavigate }: { onNavigate: (page: Page) => void }) {
  return (
    <>
      <PageTitle
        title="최종발표, 이 흐름으로 보여주세요"
        description="학생 키 등록, 발급, 기업 검증과 일회성 제출 확인, 7일 만료를 시연합니다."
      />
      <div className="guide-layout">
        <section className="panel guide-steps">
          {[
            [
              '01',
              '대학에서 증명서 발급',
              '먼저 학생 2103156으로 로그인해 제출용 키를 등록하세요. 로그아웃 후 university 계정으로 이도윤의 증명서를 발급합니다.',
              'issue' as Page,
              '발급 화면으로'
            ],
            [
              '02',
              '학생이 원본 다운로드',
              '학생 2103156으로 로그인하고 내 증명서에서 PDF를 내려받습니다. 만료 시각과 연결된 학생 키도 확인하세요.',
              'credentials' as Page,
              '증명서 목록으로'
            ],
            [
              '03',
              '기업이 직접 검증',
              'company 계정으로 로그인해 원본을 검증하고 제출자 확인 요청을 만드세요. 문서 유효만으로 학생 키 확인이 끝난 것은 아닙니다.',
              'verify' as Page,
              '검증 화면으로'
            ],
            [
              '04',
              '학생 서명과 기업 최종 확인',
              '같은 브라우저의 학생 계정으로 제출 요청에 서명하세요. 기업 계정으로 다시 로그인해 제출자 확인 메뉴에서 최종 확인합니다. 요청은 5분, 1회만 유효합니다.',
              'verify' as Page,
              '검증 화면으로'
            ],
            [
              '05',
              '7일 만료와 취소 확인',
              '대학 발급 화면에서 7일 경과 예시를 만들어 만료를 확인하세요. 학생은 내 증명서의 상세 화면에서 본인 증명서를 취소할 수 있습니다. 같은 PDF 원본을 다시 검증하면 취소됨으로 표시됩니다.',
              'verify' as Page,
              '독립 검증 안내'
            ]
          ].map(([number, title, text, target, action]) => (
            <div className="guide-step" key={number}>
              <span>{number}</span>
              <section>
                <h2>{title}</h2>
                <p>{text}</p>
                <button className="text-button" onClick={() => onNavigate(target as Page)}>
                  {action}
                  <ArrowRight size={15} />
                </button>
              </section>
            </div>
          ))}
        </section>
        <aside>
          <section className="panel scope-panel">
            <span className="eyebrow">FINAL SCOPE</span>
            <h2>지금 구현된 기능</h2>
            {[
              '고정 계정 로그인 · 서버 권한 검사',
              '졸업증명서 생성·학교 서명',
              '실제 EVM 등록·취소',
              'JSON 원본 다운로드',
              '개별·일괄 문서 검증',
              '학생 키 연결 · 일회성 제출 확인',
              '7일 자동 만료 · 변조·취소 판정',
              '학교 API와 독립된 검증기'
            ].map((t) => (
              <p key={t}>
                <Check size={16} />
                {t}
              </p>
            ))}
            <div className="form-divider" />
            <h3>다음 개발 단계</h3>
            <ul>
              <li>실사용 계정·키 복구와 안전한 키 보관</li>
              <li>QR 제출</li>
              <li>DB 암호화·공개 테스트넷 배포</li>
            </ul>
          </section>
          <div className="guide-note">
            <FlaskIcon />
            <p>
              모든 계정과 학적은 시연용입니다. 비밀번호를 공개한 고정 계정을 사용하며, 학생 키
              확인은 실명 본인 인증과 다릅니다.
            </p>
          </div>
        </aside>
      </div>
    </>
  );
}
function FlaskIcon() {
  return <CircleHelp size={19} />;
}
