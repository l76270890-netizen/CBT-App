// Developer Mode — a localhost-only authentication bypass for local testing.
//
// Safety model (defence in depth):
//   1. `import.meta.env.DEV` is false in `vite build`, so this entire module is
//      dead-code-eliminated from production bundles.
//   2. Even in a dev build, the bypass only arms on a loopback hostname.
//   3. Nothing here is ever written to the backend; the "session" lives only in
//      localStorage under dedicated keys and is cleared on logout.
//
// The real authentication system (JWT, /api/login, /api/register, subscription
// checks, roles, permissions) is untouched and remains the only path in
// production.

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

export const DEV_MODE_AVAILABLE =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  LOOPBACK_HOSTS.has(String(window.location.hostname || '').toLowerCase());

export const DEV_MODE_KEY = 'cbt_dev_mode';

export type DevUser = {
  user_id: string;
  username: string;
  email: string;
  role: 'student';
  account_status: 'active';
  subscription_plan: null;
  subscription_expires_at: null;
  profile_image: null;
  is_dev_mode: true;
};

export const DEV_USER: DevUser = {
  user_id: 'dev-local-student',
  username: 'Developer',
  email: 'developer@localhost',
  role: 'student',
  account_status: 'active',
  subscription_plan: null,
  subscription_expires_at: null,
  profile_image: null,
  is_dev_mode: true,
};

export function isDevMode(): boolean {
  if (!DEV_MODE_AVAILABLE) return false;
  try {
    return localStorage.getItem(DEV_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function isDevUser(user: unknown): boolean {
  return !!user && typeof user === 'object' && (user as { is_dev_mode?: boolean }).is_dev_mode === true;
}

/** Arms Developer Mode and returns the mock student session. */
export function enterDevMode(): DevUser {
  if (!DEV_MODE_AVAILABLE) throw new Error('Developer Mode is only available on localhost in a development build.');
  try {
    localStorage.setItem(DEV_MODE_KEY, '1');
  } catch {
    /* storage unavailable — the in-memory session still works */
  }
  return DEV_USER;
}

/** Disarms Developer Mode and removes every trace of the mock session. */
export function exitDevMode(): void {
  try {
    localStorage.removeItem(DEV_MODE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Local stand-in for backend responses while Developer Mode is active and the
 * backend is unreachable. Shapes mirror the real payloads so the UI renders
 * with its empty/loading states instead of crashing.
 */
export function devFallbackResponse(path: string): unknown {
  if (path.startsWith('/api/questions')) return { questions: [] };
  if (path.startsWith('/api/study/questions')) return { questions: [] };
  if (path.startsWith('/api/study/meta')) {
    return { subjects: [], subjectsByExamType: {}, topicsBySubject: {} };
  }
  if (path.startsWith('/api/history')) return [];
  if (path.startsWith('/api/exams')) return [];
  if (path.startsWith('/api/admin/novels')) return [];
  if (path.startsWith('/api/attempts')) return [];
  return {};
}

/** Auth endpoints must never be faked — a real login must really fail. */
export function isAuthPath(path: string): boolean {
  return path.startsWith('/api/login') ||
    path.startsWith('/api/register') ||
    path.startsWith('/api/password/');
}