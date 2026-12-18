/** Rolling tick-duration window per room (GAME_SPEC 2.6 "งบเวลาต่อ tick"). */
export class TickMetrics {
  private readonly samples: Float64Array;
  private count = 0;
  private next = 0;

  constructor(
    readonly budgetMs: number,
    size = 1200,
  ) {
    this.samples = new Float64Array(size);
  }

  record(ms: number): void {
    this.samples[this.next] = ms;
    this.next = (this.next + 1) % this.samples.length;
    this.count = Math.min(this.count + 1, this.samples.length);
  }

  percentile(p: number): number {
    if (this.count === 0) return 0;
    const sorted = Array.from(this.samples.subarray(0, this.count)).sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx]!;
  }

  snapshot() {
    const p99 = this.percentile(99);
    return {
      samples: this.count,
      p50: this.percentile(50),
      p99,
      budgetMs: this.budgetMs,
      overBudget: p99 > this.budgetMs,
    };
  }
}
