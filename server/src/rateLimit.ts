const WINDOW_MS = 10 * 60 * 1000;

export class InMemoryRateLimiter {
  private readonly attempts = new Map<string, number[]>();

  constructor(private readonly limit = 5) {}

  isBlocked(key: string) {
    const cutoff = Date.now() - WINDOW_MS;
    const recent = this.attempts.get(key)?.filter(timestamp => timestamp > cutoff) ?? [];
    return recent.length >= this.limit;
  }

  record(key: string) {
    const now = Date.now();
    for (const [id, times] of this.attempts) {
      if (times[times.length - 1] <= now - WINDOW_MS) this.attempts.delete(id);
    }
    const recent = this.attempts.get(key)?.filter(timestamp => timestamp > now - WINDOW_MS) ?? [];
    this.attempts.set(key, [...recent, now]);
  }
}
