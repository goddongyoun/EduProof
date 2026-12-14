import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { AuthUser, DemoSelection, SessionUser } from '../shared/types';
import { schoolDefinitions, students, ServiceError } from './service';

export const DEMO_PASSWORD = 'Demo!2026';
export const demoAccounts: SessionUser[] = [
  {
    id: 'university',
    name: '덩사대학교 담당자',
    role: 'university',
    schoolId: schoolDefinitions[0].id
  },
  {
    id: 'university2',
    name: '한빛대학교 담당자',
    role: 'university',
    schoolId: schoolDefinitions[1].id
  },
  ...students.map((s): SessionUser => ({
    id: s.id,
    name: s.name,
    role: 'student',
    schoolId: s.schoolId,
    studentId: s.id
  })),
  { id: 'company', name: '새봄기업 채용팀', role: 'company' },
  { id: 'company2', name: '가온기업 채용팀', role: 'company' }
];
const firstDemoStudent = demoAccounts.find((account) => account.id === '2103156')!;
const defaultDemoAccounts = {
  university: 'university',
  student: firstDemoStudent.id,
  company: 'company'
};
const cookieName = 'eduproof_session';
const sessionMs = 8 * 60 * 60 * 1000;
type Session = {
  user: SessionUser;
  expires: number;
  demoSelection?: Record<SessionUser['role'], string>;
};

export function createAuth(now = Date.now) {
  const salt = randomBytes(16);
  const hash = scryptSync(DEMO_PASSWORD, salt, 32);
  const sessions = new Map<string, Session>();
  const attempts = new Map<string, { count: number; until: number }>();
  const token = (req: Request) =>
    (req.headers.cookie ?? '')
      .split(';')
      .map((v) => v.trim())
      .find((v) => v.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1);
  const clear = (req: Request, res: Response) => {
    const key = token(req);
    if (key) sessions.delete(key);
    res.clearCookie(cookieName, { httpOnly: true, sameSite: 'strict', path: '/' });
  };
  const describe = (session: Session): AuthUser =>
    session.demoSelection ? { ...session.user, demoAccounts } : session.user;
  const requireAdmin = (res: Response) => {
    const session = res.locals.session as Session;
    const selection = session.demoSelection;
    if (!selection) throw new ServiceError(403, '시연 관리자 권한이 필요합니다.');
    return { session, selection };
  };
  return {
    login(req: Request, res: Response, username: string, password: string) {
      for (const [key, value] of sessions) if (value.expires <= now()) sessions.delete(key);
      for (const [key, value] of attempts) if (value.until <= now()) attempts.delete(key);
      const ip = req.ip ?? 'local';
      const count = attempts.get(ip) ?? { count: 0, until: now() + 300000 };
      if (count.count >= 30)
        throw new ServiceError(429, '로그인 시도가 많습니다. 5분 뒤 다시 시도하세요.');
      const admin = username === 'admin';
      const user = admin ? firstDemoStudent : demoAccounts.find((u) => u.id === username);
      if (!timingSafeEqual(scryptSync(password, salt, 32), hash) || !user) {
        attempts.set(ip, { ...count, count: count.count + 1 });
        throw new ServiceError(401, '아이디 또는 비밀번호를 확인해 주세요.');
      }
      const previous = token(req);
      if (previous) sessions.delete(previous);
      const key = randomBytes(32).toString('hex');
      const session = {
        user,
        expires: now() + sessionMs,
        demoSelection: admin ? { ...defaultDemoAccounts } : undefined
      };
      sessions.set(key, session);
      res.cookie(cookieName, key, {
        httpOnly: true,
        sameSite: 'strict',
        secure: req.secure,
        path: '/',
        maxAge: sessionMs
      });
      return describe(session);
    },
    logout: clear,
    current(res: Response) {
      return describe(res.locals.session as Session);
    },
    requireAdmin,
    switchDemoAccount(res: Response, change: DemoSelection) {
      const { session, selection } = requireAdmin(res);
      const accountId = 'accountId' in change ? change.accountId : selection[change.role];
      const account = demoAccounts.find((candidate) => candidate.id === accountId);
      if (!account) throw new ServiceError(404, '시연 계정을 찾을 수 없습니다.');
      selection[account.role] = account.id;
      session.user = account;
      return describe(session);
    },
    resetDemoAccount(res: Response) {
      const { session } = requireAdmin(res);
      session.user = firstDemoStudent;
      session.demoSelection = { ...defaultDemoAccounts };
      return describe(session);
    },
    require(req: Request, res: Response, next: NextFunction) {
      const key = token(req);
      const session = key ? sessions.get(key) : undefined;
      if (!session || session.expires <= now()) {
        clear(req, res);
        next(new ServiceError(401, '로그인이 필요합니다. 다시 로그인해 주세요.'));
        return;
      }
      res.locals.user = session.user;
      res.locals.session = session;
      next();
    }
  };
}
