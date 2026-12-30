export type BreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class CircuitOpenError extends Error {
  constructor(name: string) {
    super(`Circuit breaker is open for ${name}`);
    this.name = "CircuitOpenError";
  }
}

export class CircuitBreaker {
  private state: BreakerState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt = 0;

  constructor(
    private readonly name: string,
    private readonly failureThreshold: number,
    private readonly resetTimeoutMs: number,
  ) {}

  getState(): BreakerState {
    if (this.state === "OPEN" && Date.now() - this.openedAt >= this.resetTimeoutMs) {
      return "HALF_OPEN";
    }
    return this.state;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const current = this.getState();
    if (current === "OPEN") {
      throw new CircuitOpenError(this.name);
    }
    if (current === "HALF_OPEN") {
      this.state = "HALF_OPEN";
    }

    try {
      const result = await fn();
      this.consecutiveFailures = 0;
      this.state = "CLOSED";
      return result;
    } catch (err) {
      this.consecutiveFailures += 1;
      if (this.state === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
        this.state = "OPEN";
        this.openedAt = Date.now();
      }
      throw err;
    }
  }
}
