import type { Logger } from "pino";
import type { AvailabilityRepository } from "../repository/availability-repository.js";

export class ExpiryWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly repo: AvailabilityRepository,
    private readonly intervalMs: number,
    private readonly logger: Logger,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const count = await this.repo.expireDueHolds();
      if (count > 0) {
        this.logger.info({ expiredCount: count }, "Expired stale room holds");
      }
    } catch (err) {
      this.logger.warn({ err }, "Hold expiry poll failed");
    } finally {
      this.running = false;
    }
  }
}
