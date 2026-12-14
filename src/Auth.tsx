import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AuthUser, DemoSelection } from '../shared/types';
import { api, ApiError } from './lib';

export type DemoAction = DemoSelection | 'reset';

export function Auth({
  children
}: {
  children: (
    user: AuthUser,
    logout: () => Promise<void>,
    demoAction: (action: DemoAction) => Promise<void>
  ) => ReactNode;
}) {
  const [user, setUser] = useState<AuthUser>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetCount, setResetCount] = useState(0);
  const checking = useRef(0);
  const changingDemo = useRef(false);
  async function check() {
    if (changingDemo.current) return;
    const request = ++checking.current;
    setError('');
    try {
      const current = await api<AuthUser>('/auth/me');
      if (request === checking.current) setUser(current);
    } catch (e) {
      if (request !== checking.current) return;
      setUser(undefined);
      if (!(e instanceof ApiError && e.status === 401)) setError('서버 연결을 확인해 주세요');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void check();
    const expired = () => {
      checking.current++;
      setUser(undefined);
      setError('세션이 만료되었습니다. 다시 로그인하세요.');
    };
    window.addEventListener('eduproof-session-expired', expired);
    window.addEventListener('eduproof-account-changed', check);
    window.addEventListener('focus', check);
    return () => {
      window.removeEventListener('eduproof-session-expired', expired);
      window.removeEventListener('eduproof-account-changed', check);
      window.removeEventListener('focus', check);
    };
  }, []);
  async function demoAction(action: DemoAction) {
    if (changingDemo.current) return;
    changingDemo.current = true;
    checking.current++;
    try {
      const reset = action === 'reset';
      const next = await api<AuthUser>(reset ? '/demo/reset' : '/demo/account', {
        method: 'POST',
        body: JSON.stringify(reset ? {} : action)
      });
      setUser(next);
      if (reset) setResetCount((count) => count + 1);
    } finally {
      changingDemo.current = false;
    }
  }
  if (loading)
    return (
      <div className="auth-page">
        <p>로그인 상태를 확인하고 있어요.</p>
      </div>
    );
  if (user)
    return (
      <div key={`${user.id}:${resetCount}`}>
        {children(
          user,
          async () => {
            try {
              await api('/auth/logout', { method: 'POST', body: '{}' });
              checking.current++;
              setUser(undefined);
              setPassword('');
            } catch {
              window.alert('로그아웃하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.');
            }
          },
          demoAction
        )}
      </div>
    );
  return (
    <div className="auth-page">
      <section className="auth-card panel">
        <span className="eyebrow">EDUPROOF · FINAL DEMO</span>
        <h1>학력증명 워크스페이스</h1>
        <p>계정에 연결된 대학·학생·기업 권한으로 로그인합니다.</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              setUser(
                await api<AuthUser>('/auth/login', {
                  method: 'POST',
                  body: JSON.stringify({ username, password })
                })
              );
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="field">
            아이디
            <input
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </label>
          <label className="field">
            비밀번호
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          {error && (
            <p role="alert" className="error-inline">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy}>
            {busy ? '로그인 중' : '로그인'}
          </button>
        </form>
        {error === '서버 연결을 확인해 주세요' && (
          <button className="button secondary" onClick={() => void check()}>
            다시 연결
          </button>
        )}
        <p className="detail-note">학교 프로젝트 시연용 서비스입니다.</p>
      </section>
    </div>
  );
}
