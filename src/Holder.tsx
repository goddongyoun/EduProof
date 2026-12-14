import { useEffect, useState } from 'react';
import { Wallet } from 'ethers';
import type { Bootstrap } from '../shared/types';
import { holderMessage, type Presentation } from '../shared/holder';
import { api, shortHash, time } from './lib';

export function Holder({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const user = data.user!;
  const student = data.students.find((s) => s.id === user.studentId);
  const storageKey = `eduproof-holder:${data.chain.deploymentId}:${user.id}`;
  const [requests, setRequests] = useState<Presentation[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(Date.now());
  const getWallet = () => {
    const key = localStorage.getItem(storageKey);
    return key ? new Wallet(key) : undefined;
  };
  const load = async () => {
    try {
      setRequests(await api<Presentation[]>('/presentations'));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      setTick(Date.now());
      void load();
    }, 5000);
    return () => clearInterval(timer);
  }, [user.id]);
  async function act(work: () => Promise<void>) {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await work();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel holder-panel">
      <span className="eyebrow">ONE-TIME HOLDER CONFIRMATION</span>
      <h2>{user.role === 'student' ? '내 제출용 키와 제출 요청' : '제출자 키 확인'}</h2>
      <p>
        기업의 일회성 확인문을 증명서에 연결된 학생 키로 서명합니다. 요청은 5분 동안 유효합니다.
      </p>
      {user.role === 'student' && (
        <div className="holder-key">
          <strong>
            {student?.holderAddress ? '제출용 키 등록 완료' : '발급 전 제출용 키를 등록하세요'}
          </strong>
          {student?.holderAddress && <code>{student.holderAddress}</code>}
          {!student?.holderAddress && (
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  let wallet = getWallet();
                  if (!wallet) {
                    const generated = Wallet.createRandom();
                    localStorage.setItem(storageKey, generated.privateKey);
                    wallet = new Wallet(generated.privateKey);
                  }
                  const challenge = await api<{ message: string }>('/me/key-challenge', {
                    method: 'POST',
                    body: '{}'
                  });
                  await api('/me/holder-key', {
                    method: 'POST',
                    body: JSON.stringify({
                      address: wallet.address,
                      signature: await wallet.signMessage(challenge.message)
                    })
                  });
                  await refresh();
                  setNotice('키를 등록했습니다. 대학 담당자 계정에서 증명서를 발급할 수 있습니다.');
                })
              }
            >
              내 제출용 키 생성·등록
            </button>
          )}
          <p className="detail-note">
            개인키는 이 브라우저에 저장됩니다. 서명할 때 같은 주소와 브라우저를 사용하세요. 키
            삭제·분실 시 자동 복구는 지원하지 않습니다.
          </p>
        </div>
      )}
      <div className="section-heading">
        <h3>제출 요청 {requests.length}건</h3>
        <button className="text-button" onClick={() => void load()}>
          새로고침
        </button>
      </div>
      {!requests.length && (
        <p>
          {user.role === 'company'
            ? '증명서 검증에서 유효한 원본을 확인한 뒤 제출 확인을 요청하세요.'
            : '기업이 확인 요청을 만들면 여기에 표시됩니다.'}
        </p>
      )}
      {requests
        .slice()
        .reverse()
        .map((p) => {
          const expired = Date.parse(p.challenge.expiresAt) <= tick;
          return (
            <article className="holder-request" key={p.challenge.id}>
              <div>
                <strong>
                  {p.studentName} · {p.challenge.verifierName}
                </strong>
                <span className={`badge ${p.status === 'verified' ? 'valid' : 'neutral'}`}>
                  {p.status === 'verified'
                    ? '제출자 키 확인 완료'
                    : expired
                      ? '요청 만료'
                      : p.status === 'signed'
                        ? '학생 서명 도착'
                        : '학생 서명 대기'}
                </span>
              </div>
              <p>
                증명서 {shortHash(p.challenge.credentialId)} · 요청 만료{' '}
                {time(p.challenge.expiresAt)}
              </p>
              <p className="detail-note">
                {p.status === 'verified'
                  ? `${time(p.verifiedAt!)}에 문서와 학생 키를 확인한 기록입니다. 새 제출에는 새 요청이 필요합니다.`
                  : '요청 기업과 증명서를 확인한 뒤 진행하세요.'}
              </p>
              {user.role === 'student' && p.status === 'pending' && (
                <button
                  className="button primary"
                  disabled={busy || expired}
                  onClick={() =>
                    void act(async () => {
                      const wallet = getWallet();
                      if (!wallet || wallet.address.toLowerCase() !== p.holderAddress.toLowerCase())
                        throw new Error(
                          '증명서에 연결된 개인키가 이 브라우저에 없습니다. 키를 등록했던 브라우저에서 서명하세요.'
                        );
                      await api(`/presentations/${p.challenge.id}/respond`, {
                        method: 'POST',
                        body: JSON.stringify({
                          signature: await wallet.signMessage(holderMessage(p.challenge))
                        })
                      });
                      setNotice('학생 서명을 보냈습니다. 기업 계정에서 최종 확인하세요.');
                    })
                  }
                >
                  이 기업에 제출 승인·서명
                </button>
              )}
              {user.role === 'company' && p.status !== 'verified' && (
                <button
                  className="button primary"
                  disabled={busy || expired || p.status !== 'signed'}
                  onClick={() =>
                    void act(async () => {
                      await api(`/presentations/${p.challenge.id}/verify`, {
                        method: 'POST',
                        body: '{}'
                      });
                      setNotice(
                        '문서 유효성과 제출자 키를 확인했습니다. 이 일회성 요청은 사용 완료되었습니다.'
                      );
                    })
                  }
                >
                  문서·제출자 최종 확인
                </button>
              )}
            </article>
          );
        })}
      {notice && (
        <p className="success-inline" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="error-inline" role="alert">
          {error}
        </p>
      )}
      <p className="detail-note">
        키 소유 확인이며, 실명 본인 인증이나 학적 사실 자체의 진실성을 보장하는 기능은 아닙니다.
      </p>
    </section>
  );
}
