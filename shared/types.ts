import type { ChainConfig, Credential } from './protocol';
import type { VerificationFlow } from './holder';

export type School = {
  id: string;
  name: string;
  englishName: string;
  shortName: string;
  signer: string;
  accountIndex: number;
};
export type Student = {
  id: string;
  schoolId: string;
  name: string;
  department: string;
  degree: string;
  graduationDate: string;
  eligible: boolean;
  holderAddress?: string;
};
export type CredentialEntry = {
  credential: Credential;
  studentId: string;
  schoolId: string;
  txHash: string;
  blockNumber: number;
  revoked: boolean;
  demoExpired?: boolean;
  revokeTxHash?: string;
  revokeReason?: string;
  revokedAt?: string;
};
export type Activity = {
  id: string;
  type: 'issue' | 'revoke';
  studentName: string;
  schoolName: string;
  at: string;
  txHash: string;
  blockNumber: number;
};
export type Bootstrap = {
  user?: SessionUser;
  schools: School[];
  students: Student[];
  credentials: CredentialEntry[];
  activity: Activity[];
  verificationLog?: string;
  verificationFlows?: VerificationFlow[];
  chain: ChainConfig;
  blockNumber: number;
  startedAt: string;
};

export type SessionUser = {
  id: string;
  name: string;
  role: 'university' | 'student' | 'company';
  schoolId?: string;
  studentId?: string;
};

export type AuthUser = SessionUser & { demoAccounts?: SessionUser[] };
export type DemoSelection = { accountId: string } | { role: SessionUser['role'] };
