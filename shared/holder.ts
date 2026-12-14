import { z } from 'zod';

export const holderChallengeSchema = z
  .object({
    purpose: z.literal('EduProof presentation'),
    id: z.string().regex(/^[a-f0-9]{32}$/),
    nonce: z.string().regex(/^0x[\da-f]{64}$/),
    credentialId: z.string(),
    digest: z.string(),
    verifierId: z.string(),
    verifierName: z.string(),
    deploymentId: z.string(),
    expiresAt: z.string().datetime()
  })
  .strict();
export type HolderChallenge = z.infer<typeof holderChallengeSchema>;
export const verificationStages = [
  '기업 1차 문서 검증',
  '학생 제출 승인',
  '기업 최종 확인'
] as const;
export const verificationLogAbi = [
  'function deploymentId() view returns (bytes32)',
  'function lastStage(bytes32) view returns (uint8)',
  'function record(bytes32,uint8,bytes32)',
  'event VerificationRecorded(bytes32 indexed flowId,uint8 indexed stage,bytes32 commitment,uint64 recordedAt)'
];
export type VerificationReceipt = {
  txHash: string;
  blockNumber: number;
  at: string;
  commitment: string;
};
export type VerificationFlow = {
  id: string;
  studentId: string;
  studentName: string;
  companyId: string;
  companyName: string;
  digest: string;
  stages: VerificationReceipt[];
};
export type Presentation = {
  challenge: HolderChallenge;
  studentName: string;
  holderAddress: string;
  status: 'pending' | 'signed' | 'verified';
  verifiedAt?: string;
};
export function holderMessage(challenge: HolderChallenge) {
  return JSON.stringify(holderChallengeSchema.parse(challenge));
}
