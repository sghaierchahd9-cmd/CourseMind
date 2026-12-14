
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT ?? 40);
const today = () => new Date().toISOString().slice(0, 10);

const usage = new Map<string, { day: string; n: number }>();

export function takeQuota(uid: string): { ok: boolean; left: number; limit: number } {
  const u = usage.get(uid);
  const entry = u && u.day === today() ? u : { day: today(), n: 0 };
  if (entry.n >= DAILY_LIMIT) return { ok: false, left: 0, limit: DAILY_LIMIT };
  entry.n++;
  usage.set(uid, entry);
  return { ok: true, left: DAILY_LIMIT - entry.n, limit: DAILY_LIMIT };
}

/** À rappeler si la requête échoue côté serveur : on ne facture pas un quota pour une erreur technique. */
export function refundQuota(uid: string) {
  const u = usage.get(uid);
  if (u && u.n > 0) u.n--;
}

const attempts = new Map<string, { n: number; reset: number }>();

/** 10 tentatives de connexion par IP et par 15 minutes. */
export function allowLoginAttempt(ip: string): boolean {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < now) {
    attempts.set(ip, { n: 1, reset: now + 15 * 60 * 1000 });
    return true;
  }
  a.n++;
  return a.n <= 10;
}

export class Semaphore {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.queue.push(resolve));
    else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next(); // la place est transmise directement à la suivante
      else this.active--;
    }
  }
}