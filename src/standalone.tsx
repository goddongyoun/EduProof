import { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { Verification } from './Verification';
import type { ChainConfig } from '../shared/protocol';
import { browserChainConfig } from './lib';
import './styles.css';

async function readChainConfig(): Promise<ChainConfig> {
  const response = await fetch('/chain-config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('등록소 설정을 불러올 수 없습니다.');
  return browserChainConfig(await response.json());
}

function Standalone() {
  const [config, setConfig] = useState<ChainConfig>();
  const [error, setError] = useState(false);
  async function refreshConfig() {
    const latest = await readChainConfig();
    setConfig((previous) => (previous?.deploymentId === latest.deploymentId ? previous : latest));
    return latest;
  }
  useEffect(() => {
    void refreshConfig().catch(() => setError(true));
  }, []);
  return (
    <div className="standalone-page">
      <header className="standalone-header">
        <a href="/" className="brand">
          <span className="brand-mark">
            E<span />
          </span>
          EduProof
          <span className="brand-divider" />
          독립 검증기
        </a>
        <a href="/" className="text-button">
          <ArrowLeft size={16} />
          워크스페이스
        </a>
      </header>
      <main>
        <div className="page-title">
          <div>
            <span className="eyebrow">INDEPENDENT VERIFIER</span>
            <h1>원본만 있으면, 직접 검증.</h1>
            <p>학교 발급 서버에 접속하지 않고 전자서명과 블록체인 기록을 확인합니다.</p>
          </div>
          <span className="pill">
            <ShieldCheck size={15} />
            브라우저에서 직접 검증
          </span>
        </div>
        {config ? (
          <Verification config={config} currentConfig={refreshConfig} standalone />
        ) : (
          <div className="panel loading-panel">
            {error
              ? '등록소 설정을 불러올 수 없습니다. 먼저 npm run dev로 데모를 실행해 주세요.'
              : '검증 환경을 불러오는 중입니다.'}
          </div>
        )}
        <footer className="page-footer">
          <span>EduProof · Academic credentials, independently verified.</span>
          <span>가상 데이터 기반 최종발표 프로토타입</span>
        </footer>
      </main>
    </div>
  );
}
ReactDOM.createRoot(document.getElementById('root')!).render(<Standalone />);
