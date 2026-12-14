import type { Bootstrap, CredentialEntry } from '../shared/types';
import type { Credential, ChainConfig } from '../shared/protocol';

export const shortHash = (value: string, size = 6) =>
  `${value.slice(0, size + 2)}…${value.slice(-size)}`;
export const date = (value: string) =>
  new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Seoul'
  }).format(new Date(value));
export const time = (value: string) =>
  new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Seoul'
  }).format(new Date(value));
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers }
  });
  const body = await response.json().catch(() => ({ error: '서버에 연결할 수 없습니다.' }));
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/'))
      window.dispatchEvent(new Event('eduproof-session-expired'));
    throw new ApiError(body.error ?? '요청을 처리하지 못했습니다.', response.status);
  }
  return body;
}
export function browserChainConfig(config: ChainConfig): ChainConfig {
  return { ...config, rpcUrl: new URL('/rpc', window.location.origin).href };
}
export async function loadBootstrap() {
  const data = await api<Bootstrap>('/bootstrap');
  return { ...data, chain: browserChainConfig(data.chain) };
}
export async function fetchCredentialPdf(credential: Credential): Promise<ArrayBuffer> {
  const response = await fetch(`/api/credentials/${credential.payload.credentialId}/download`);
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('eduproof-session-expired'));
    const body = await response.json().catch(() => ({}));
    throw new ApiError(body.error ?? '증명서 PDF를 불러오지 못했습니다.', response.status);
  }
  return response.arrayBuffer();
}
export async function downloadCredential(credential: Credential) {
  const blob = new Blob([await fetchCredentialPdf(credential)], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `EduProof_${credential.payload.subject.name}_${credential.payload.credentialId.slice(2, 10)}.pdf`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function entryName(entry: CredentialEntry) {
  return entry.credential.payload.subject.name;
}
