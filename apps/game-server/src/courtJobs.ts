import type { CourtServices } from "./courtRoom.ts";

/**
 * GAME_SPEC 7 scheduled court work, on the server clock:
 * - the daily favour settlement (1%/day decay, missed-edict penalty, exile below the threshold) for characters who
 *   are offline — online characters are settled whenever their court state is read;
 * - the weekly ranking for ranks 1–2 (once per server week, job key in CourtJobRun);
 * - the exam titles (จอหงวน / ปั้งเหยี่ยน / ทั่นฮวา) once a window's last answer is in;
 * - memorial verdicts once the vote is over.
 *
 * Every job is idempotent by itself (job keys, "status = open" row locks, lastSettledDay), so two game servers
 * running it at once, or a tick that overlaps the previous one, change nothing twice.
 *
 * TODO(GAME_SPEC 2 / phase 10): move these jobs to the `worker` service; until then each game-server process runs
 * them (the job keys keep that safe).
 */
export interface CourtSchedulerOptions {
  now?: () => number;
  /** How often to look for due work (default 60 s). */
  intervalMs?: number;
  /** Characters whose court state changed: online sessions are refreshed. */
  onChanged?: (characterIds: string[]) => void;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export interface CourtRunReport {
  settled: number;
  ranking: number | null;
  examTitles: number | null;
  memorials: number;
}

export class CourtScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  private sweptDay = "";
  private rankedWeek = "";
  private titledPeriod = "";

  constructor(
    private readonly services: CourtServices,
    private readonly opts: CourtSchedulerOptions = {},
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs ?? 60_000);
    this.timer.unref();
    void this.tick();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => {});
  }

  /** One pass, skipped while the previous one still runs; errors are logged. */
  tick(): Promise<unknown> {
    if (this.running) return this.running;
    this.running = this.runDue(this.now())
      .catch((err) => this.opts.log?.("court jobs failed", { err: String(err) }))
      .finally(() => (this.running = null));
    return this.running;
  }

  /** Everything due at `now`. Public for tests. */
  async runDue(now: number): Promise<CourtRunReport> {
    const { court, exams, memorials } = this.services;
    const changed = new Set<string>();
    const report: CourtRunReport = { settled: 0, ranking: null, examTitles: null, memorials: 0 };

    const day = court.day(now);
    if (day !== this.sweptDay) {
      // Batches of up to 5000; settling moves lastSettledDay to today, so each batch is new characters.
      for (let batch = 0; batch < 100; batch++) {
        const ids = await court.unsettled(now);
        if (ids.length === 0) break;
        for (const id of ids) {
          const r = await court.settleCharacter(id, now);
          if (r.changed) {
            report.settled++;
            changed.add(id);
          }
        }
      }
      this.sweptDay = day;
    }

    const week = court.week(now);
    if (week !== this.rankedWeek) {
      const r = await court.weeklyRanking(now);
      if (r.ran) report.ranking = r.changes.length;
      for (const c of r.changes) changed.add(c.characterId);
      this.rankedWeek = week;
    }

    const closed = exams.lastClosed(now);
    if (closed && closed.periodId !== this.titledPeriod) {
      const r = await exams.rankPeriod(closed.periodId, closed.closesAt, now);
      if (r.ran) {
        report.examTitles = r.titles.length;
        for (const t of r.titles) changed.add(t.characterId);
      }
      // Remember the period once it ran here or elsewhere (the job key), not while its last answers are pending.
      if (
        r.ran ||
        (await court.store.prisma.courtJobRun.findUnique({ where: { key: exams.jobKey(closed.periodId) } }))
      )
        this.titledPeriod = closed.periodId;
    }

    for (const id of await memorials.due(now)) {
      const r = await memorials.resolve(id, now);
      if (!r) continue;
      report.memorials++;
      changed.add(r.accuserId);
      changed.add(r.targetId);
    }

    if (changed.size) this.opts.onChanged?.([...changed]);
    return report;
  }
}
