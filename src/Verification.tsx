import { useRef, useState } from 'react';
import { hexlify, randomBytes } from 'ethers';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  FileCheck2,
  FileText,
  FlaskConical,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
  Upload,
  X,
  XCircle,
  CircleHelp,
  Link2
} from 'lucide-react';
import {
  verifyCredential,
  isExpired,
  type ChainConfig,
  type Credential,
  type VerificationResult
} from '../shared/protocol';
import type { CredentialEntry } from '../shared/types';
import { hasPdfHeader, MAX_CERTIFICATE_BYTES, verifyCredentialPdf } from '../shared/credential-pdf';
import { api, date, fetchCredentialPdf, shortHash, time } from './lib';
import type { VerificationFlow } from '../shared/holder';

type LoadedFile =
  | { name: string; kind: 'pdf'; bytes: Uint8Array }
  | { name: string; kind: 'stored'; credential: Credential }
  | { name: string; kind: 'json'; data: unknown };
type NamedResult = {
  name: string;
  result: VerificationResult;
  flow?: VerificationFlow;
  requested?: boolean;
};

export function Verification({
  config,
  entries = [],
  initial,
  standalone = false,
  canRequestHolder = false,
  currentConfig,
  onRecorded
}: {
  config: ChainConfig;
  entries?: CredentialEntry[];
  initial?: Credential;
  standalone?: boolean;
  canRequestHolder?: boolean;
  currentConfig?: () => Promise<ChainConfig>;
  onRecorded?: () => Promise<void>;
}) {
  const [files, setFiles] = useState<LoadedFile[]>(
    initial
      ? [
          {
            name: `${initial.payload.subject.name} 졸업증명서.pdf`,
            kind: 'stored',
            credential: initial
          }
        ]
      : []
  );
  const [results, setResults] = useState<NamedResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sampleNote, setSampleNote] = useState('');
  const [dragging, setDragging] = useState(false);
  const [requestNote, setRequestNote] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const recordedIds = useRef(new WeakMap<LoadedFile, string>());

  async function readFiles(list: FileList | File[]) {
    setError('');
    setSampleNote('');
    setResults([]);
    setFiles([]);
    setRequestNote('');
    if (list.length > 10) {
      setError('한 번에 최대 10개 파일을 검증할 수 있습니다.');
      return;
    }
    setBusy(true);
    try {
      const loaded = await Promise.all(
        Array.from(list).map(async (file): Promise<LoadedFile> => {
          if (file.size > MAX_CERTIFICATE_BYTES)
            throw new Error(`${file.name}: 4MB 이하의 증명서 파일을 선택해 주세요.`);
          const name = file.name.toLowerCase();
          if (name.endsWith('.pdf') || file.type === 'application/pdf') {
            const bytes = new Uint8Array(await file.arrayBuffer());
            if (!hasPdfHeader(bytes))
              throw new Error(`${file.name}: 읽을 수 있는 PDF 파일이 아닙니다.`);
            return { name: file.name, kind: 'pdf', bytes };
          }
          if (!name.endsWith('.json') && file.type !== 'application/json')
            throw new Error(`${file.name}: PDF 또는 기존 JSON 원본을 선택해 주세요.`);
          let data: unknown;
          try {
            data = JSON.parse(await file.text());
          } catch {
            throw new Error(`${file.name}: 읽을 수 있는 JSON 파일이 아닙니다.`);
          }
          return { name: file.name, kind: 'json', data };
        })
      );
      setFiles(loaded);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function sample(kind: 'valid' | 'tampered' | 'revoked' | 'expired') {
    const entry = entries.find((e) =>
      kind === 'revoked'
        ? e.revoked
        : kind === 'expired'
          ? !e.revoked && isExpired(e.credential.payload)
          : !e.revoked && !isExpired(e.credential.payload)
    );
    if (!entry) return;
    const credential = entry.credential;
    const name = `${kind === 'tampered' ? '변조_' : kind === 'revoked' ? '취소_' : ''}${credential.payload.subject.name}_졸업증명서.pdf`;
    setFiles([]);
    setResults([]);
    setError('');
    setRequestNote('');
    setSampleNote('');
    if (kind === 'tampered') {
      setBusy(true);
      try {
        const original = new Uint8Array(await fetchCredentialPdf(credential));
        const bytes = new Uint8Array(original.length + 1);
        bytes.set(original);
        bytes[original.length] = 10;
        setFiles([{ name, kind: 'pdf', bytes }]);
      } catch (error) {
        setError((error as Error).message);
        return;
      } finally {
        setBusy(false);
      }
    } else {
      setFiles([{ name, kind: 'stored', credential }]);
    }
    setSampleNote(
      kind === 'tampered'
        ? '발급된 PDF에 바이트를 추가해 파일 서명이 달라진 예시입니다.'
        : kind === 'revoked'
          ? '블록체인에 취소 기록이 있는 증명서입니다.'
          : kind === 'expired'
            ? '발급 후 7일 유효기간이 지난 PDF 원본입니다.'
            : '학교의 전자서명과 블록체인 등록이 완료된 원본입니다.'
    );
  }
  async function run() {
    setBusy(true);
    setResults([]);
    setError('');
    try {
      const verificationConfig = currentConfig ? await currentConfig() : config;
      const checked: NamedResult[] = [];
      for (const file of files) {
        const pdf =
          file.kind === 'pdf'
            ? file.bytes
            : file.kind === 'stored'
              ? new Uint8Array(await fetchCredentialPdf(file.credential))
              : undefined;
        const result = pdf
          ? await verifyCredentialPdf(pdf, verificationConfig)
          : await verifyCredential(
              file.kind === 'json' ? file.data : undefined,
              verificationConfig
            );
        let flow: VerificationFlow | undefined;
        if (canRequestHolder && result.status === 'valid' && result.credential) {
          let id = recordedIds.current.get(file);
          if (!id) {
            id = hexlify(randomBytes(32));
            recordedIds.current.set(file, id);
          }
          try {
            flow = await api<VerificationFlow>(`/verification-flows?id=${id}`, {
              method: 'POST',
              ...(pdf
                ? { headers: { 'Content-Type': 'application/pdf' }, body: new Uint8Array(pdf) }
                : { body: JSON.stringify({ credential: result.credential }) })
            });
          } catch (error) {
            setError(
              `${file.name}: 체인에 검증을 기록하지 못했습니다. ${(error as Error).message}`
            );
          }
        }
        checked.push({ name: file.name, result, flow, requested: (flow?.stages.length ?? 0) > 1 });
      }
      setResults(checked);
      if (checked.some((item) => item.flow)) void onRecorded?.();
    } catch {
      setError('검증 중 오류가 발생했습니다. 다시 시도해 주세요.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="verify-layout">
      <div className="verify-main">
        <section className="panel upload-panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">VERIFY CREDENTIAL</span>
              <h2>증명서 원본을 확인하세요</h2>
              <p>졸업증명서 PDF로 발급 출처와 현재 상태를 확인합니다.</p>
            </div>
            <div className="icon-tile">
              <ShieldCheck size={23} />
            </div>
          </div>
          <input
            ref={input}
            className="sr-only"
            type="file"
            accept=".pdf,application/pdf,.json,application/json"
            multiple
            aria-label="증명서 파일 선택"
            onChange={(e) => {
              if (e.target.files) void readFiles(e.target.files);
              e.target.value = '';
            }}
            disabled={busy}
          />
          <button
            type="button"
            disabled={busy}
            className={`dropzone ${dragging ? 'dragging' : ''}`}
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (!busy) void readFiles(e.dataTransfer.files);
            }}
          >
            <span className="upload-icon">
              <Upload size={26} />
            </span>
            <strong>파일을 끌어 놓거나 클릭해서 선택</strong>
            <span>PDF 또는 기존 JSON 원본 · 파일당 최대 4MB · 최대 10개</span>
          </button>
          {files.length > 0 && (
            <div className="selected-files">
              {files.map((file, i) => (
                <div className="selected-file" key={`${file.name}-${i}`}>
                  <FileText size={20} />
                  <span>{file.name}</span>
                  <button
                    className="icon-button"
                    aria-label={`${file.name} 제거`}
                    disabled={busy}
                    onClick={() => {
                      setFiles(files.filter((_, j) => j !== i));
                      setResults([]);
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {sampleNote && (
            <p className="sample-note">
              <FlaskConical size={15} />
              {sampleNote}
            </p>
          )}
          {!standalone && (
            <div className="sample-row">
              <span>시연용 파일</span>
              <button
                disabled={
                  busy || !entries.some((e) => !e.revoked && !isExpired(e.credential.payload))
                }
                onClick={() => void sample('valid')}
              >
                정상 원본
              </button>
              <button
                disabled={
                  busy || !entries.some((e) => !e.revoked && !isExpired(e.credential.payload))
                }
                onClick={() => void sample('tampered')}
              >
                내용 변조
              </button>
              <button
                disabled={busy || !entries.some((e) => e.revoked)}
                onClick={() => void sample('revoked')}
              >
                취소된 원본
              </button>
              <button
                disabled={
                  busy || !entries.some((e) => !e.revoked && isExpired(e.credential.payload))
                }
                onClick={() => void sample('expired')}
              >
                만료된 원본
              </button>
            </div>
          )}
          {error && (
            <div className="error-inline" role="alert">
              <XCircle size={17} />
              {error}
            </div>
          )}
          <div className="upload-footer">
            <span>
              <LockKeyhole size={14} />{' '}
              {canRequestHolder
                ? '유효한 원본은 1차 검증 기록을 위해 서버에서 다시 확인합니다'
                : '파일은 이 브라우저에서 검사합니다'}
            </span>
            <button
              className="button primary"
              onClick={() => void run()}
              disabled={!files.length || busy}
            >
              {busy ? (
                <>
                  <LoaderCircle size={17} className="spin" />
                  검증 중
                </>
              ) : (
                <>
                  <ShieldCheck size={17} />
                  {files.length > 1 ? `${files.length}개 일괄 검증` : '검증하기'}
                </>
              )}
            </button>
          </div>
        </section>
        <div aria-live="polite" aria-busy={busy}>
          {results.length > 1 && (
            <div className="batch-summary">
              <strong>총 {results.length}건</strong>
              <span className="text-green">
                유효 {results.filter((r) => r.result.status === 'valid').length}
              </span>
              <span className="text-red">
                실패 {results.filter((r) => r.result.status === 'invalid').length}
              </span>
              <span>
                확인 불가 {results.filter((r) => r.result.status === 'unavailable').length}
              </span>
            </div>
          )}
          {results.map((item, i) => (
            <div key={`${i}-${item.result.checkedAt}`}>
              <Result {...item} />
              {item.flow && (
                <div className="holder-callout">
                  <p>1차 문서 검증 기록 · 블록 #{item.flow.stages[0].blockNumber}</p>
                  <button
                    className="button primary"
                    disabled={busy || item.requested}
                    onClick={async () => {
                      setBusy(true);
                      setError('');
                      setRequestNote('');
                      try {
                        await api('/presentations', {
                          method: 'POST',
                          body: JSON.stringify({
                            credential: item.result.credential,
                            flowId: item.flow?.id
                          })
                        });
                        setResults((previous) =>
                          previous.map((row) => (row === item ? { ...row, requested: true } : row))
                        );
                        setRequestNote(
                          '요청을 만들었습니다. 학생 계정에서 서명한 뒤, 기업의 제출자 확인 메뉴에서 최종 확인하세요.'
                        );
                      } catch (e) {
                        setError((e as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {item.requested ? '제출자 확인 요청 완료' : '이 증명서의 제출자 확인 요청'}
                  </button>
                </div>
              )}
            </div>
          ))}
          {requestNote && (
            <p className="success-inline" role="status">
              {requestNote}
            </p>
          )}
          {!results.length && !busy && (
            <section className="verify-empty">
              <div className="empty-orbit">
                <FileCheck2 size={28} />
              </div>
              <h3>검증 결과가 여기에 표시됩니다</h3>
              <p>발급기관, 전자서명, 등록 해시, 취소 상태를 차례로 확인해요.</p>
            </section>
          )}
          {busy && (
            <section className="verify-empty">
              <LoaderCircle className="spin" size={30} />
              <h3>서명과 블록체인 기록을 대조하고 있어요</h3>
              <p>조회가 끝날 때까지 잠시 기다려 주세요.</p>
            </section>
          )}
        </div>
      </div>
      <aside className="verify-aside">
        <section className="panel explanation">
          <span className="eyebrow">HOW IT WORKS</span>
          <h3>
            검증의 기준은
            <br />
            공유된 기록입니다.
          </h3>
          <div className="verification-steps">
            {[
              ['01', '학교의 전자서명', '승인된 발급기관이 서명했는지'],
              ['02', '원본과 등록 해시', '발급 이후 내용이 바뀌지 않았는지'],
              ['03', '현재 취소 상태', '지금도 유효한 증명서인지']
            ].map(([n, title, detail]) => (
              <div key={n}>
                <span>{n}</span>
                <section>
                  <strong>{title}</strong>
                  <p>{detail}</p>
                </section>
              </div>
            ))}
          </div>
          <div className="privacy-note">
            <LockKeyhole size={17} />
            <p>이름과 학적 정보는 원본에만 담습니다. 체인에는 검증용 해시를 기록합니다.</p>
          </div>
        </section>
        <section className="network-card">
          <div className="live-label">
            <span className="status-dot" />
            로컬 검증 네트워크
          </div>
          <dl>
            <dt>네트워크</dt>
            <dd>Hardhat · {config.chainId}</dd>
            <dt>등록소</dt>
            <dd className="mono" title={config.registry}>
              {shortHash(config.registry)}
            </dd>
          </dl>
          <p>
            조회 시점의 문서 결과입니다. 학생 키 소유는 로그인한 기업의 제출자 확인 메뉴에서 별도로
            검사합니다.
          </p>
        </section>
        {!standalone && (
          <a href="/verify.html" target="_blank" rel="noreferrer" className="standalone-link">
            <span>
              <Link2 size={17} />
              독립 검증기 열기
            </span>
            <ArrowUpRight size={18} />
          </a>
        )}
      </aside>
    </div>
  );
}

function Result({ name, result }: NamedResult) {
  const Icon =
    result.status === 'valid' ? CheckCircle2 : result.status === 'invalid' ? XCircle : CircleHelp;
  const subject = result.credential?.payload.subject;
  return (
    <section className={`panel result-panel ${result.status}`}>
      <div className="result-heading">
        <Icon size={30} />
        <div>
          <span className="eyebrow">DOCUMENT VERIFICATION</span>
          <h2>{result.title}</h2>
          <p>{name}</p>
        </div>
        <span
          className={`badge ${result.status === 'valid' ? 'valid' : result.status === 'invalid' ? 'revoked' : 'neutral'}`}
        >
          {result.status === 'valid'
            ? '유효'
            : result.status === 'invalid'
              ? '검증 실패'
              : '확인 불가'}
        </span>
      </div>
      {subject && (
        <div className="result-subject">
          <div>
            <span>발급기관</span>
            <strong>{result.credential!.payload.issuer.name}</strong>
          </div>
          <div>
            <span>성명</span>
            <strong>{subject.name}</strong>
          </div>
          <div>
            <span>학과 · 학위</span>
            <strong>
              {subject.department} · {subject.degree}
            </strong>
          </div>
          <div>
            <span>졸업일</span>
            <strong>{date(subject.graduationDate)}</strong>
          </div>
        </div>
      )}
      {result.credential && (
        <p className="expiry-note">
          만료 시각: {time(result.credential.payload.expiresAt)} · 발급 후 7일
          <br />
          문서 유효성 결과와 제출자 키 확인 결과는 별개입니다.
        </p>
      )}
      <div className="check-list">
        {result.checks.map((c) => (
          <div key={c.key} className={`check-row ${c.state}`}>
            <span className="check-icon">
              {c.state === 'pass' ? (
                <Check size={14} />
              ) : c.state === 'fail' ? (
                <X size={14} />
              ) : (
                <CircleHelp size={14} />
              )}
            </span>
            <strong>{c.label}</strong>
            <p>{c.detail}</p>
          </div>
        ))}
      </div>
      <div className="result-foot">
        <span>
          확인 시각 {time(result.checkedAt)}
          {result.blockNumber !== undefined ? ` · 블록 #${result.blockNumber}` : ''}
        </span>
        <span>제출자 키 확인: 미포함</span>
      </div>
      {result.digest && (
        <details className="raw-details">
          <summary>
            검증 데이터 보기
            <ChevronDown size={15} />
          </summary>
          <dl>
            <dt>원본 해시</dt>
            <dd className="mono">{result.digest}</dd>
            <dt>증명서 ID</dt>
            <dd className="mono">{result.credential!.payload.credentialId}</dd>
            <dt>서명 방식</dt>
            <dd>EIP-712 · JCS · Keccak-256</dd>
          </dl>
        </details>
      )}
    </section>
  );
}
