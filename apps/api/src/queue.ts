import type { Response } from 'express';

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly details?: unknown) { super(message); }
}

export type Event = { type: string; [key: string]: unknown };
export class Job {
  readonly controller = new AbortController();
  readonly events: Event[] = [];
  readonly listeners = new Set<(event: Event, seq: number) => void>();
  committing = false;
  constructor(readonly id: string, readonly items: string[], readonly kind: 'session' | 'run') {}
  get signal() { return this.controller.signal; }
  emit = (event: Event) => {
    const entry = event.type === 'done' ? event : { at: new Date().toISOString(), ...event };
    const seq = this.events.push(entry);
    for (const listen of this.listeners) listen(entry, seq);
  };
}

type Task = {
  job: Job;
  execute: () => Promise<string>;
  finish: (status: string, error: string | null) => Promise<void>;
};

export class Queue {
  readonly jobs = new Map<string, Job>();
  private pending: Task[] = [];
  private active = false;
  private writes = new Set<string>();

  // Prevent changing inputs between the preflight gate and the reporter's final read.
  async write<T>(id: string, action: () => Promise<T>) {
    const key = id.toLowerCase();
    if (this.writes.has(key) || [...this.jobs.values()].some(j => j.items.some(item => item.toLowerCase() === key))) {
      throw new HttpError(409, 'This item is busy.');
    }
    this.writes.add(key);
    try { return await action(); } finally { this.writes.delete(key); }
  }

  async add(task: Task, prepare: () => Promise<void>) {
    const { job } = task;
    if (job.items.some(id => this.writes.has(id.toLowerCase()))) throw new HttpError(409, 'Item update in progress.');
    this.jobs.set(job.id, job);
    try { await prepare(); }
    catch (err) { this.jobs.delete(job.id); throw err; }
    job.emit({ type: 'status', status: 'queued' });
    this.pending.push(task);
    void this.next();
  }

  async stop(id: string) {
    const job = this.jobs.get(id);
    if (!job || job.kind !== 'session' || job.committing) throw new HttpError(409, 'Session is no longer stoppable.');
    job.controller.abort();
    const index = this.pending.findIndex(t => t.job === job);
    if (index >= 0) await this.complete(this.pending.splice(index, 1)[0]!, 'stopped', null);
  }

  private async complete(task: Task, status: string, error: string | null) {
    const { job } = task;
    job.committing = true;
    try { await task.finish(status, error); }
    catch (err) {
      console.error('Failed to persist job', job.id, err);
      status = 'error';
      error = 'Could not save job status.';
    }
    job.emit({ type: 'done', status, error });
    this.jobs.delete(job.id);
  }

  private async next() {
    if (this.active) return;
    this.active = true;
    while (this.pending.length) {
      const task = this.pending.shift()!;
      const { job } = task;
      job.emit({ type: 'status', status: 'running' });
      try {
        job.signal.throwIfAborted();
        const status = await task.execute();
        await this.complete(task, status, null);
      } catch (err) {
        await this.complete(task, job.signal.aborted ? 'stopped' : 'error', job.signal.aborted ? null : (err as Error).message);
      }
    }
    this.active = false;
  }
}

// Subscribe and replay synchronously so no event can fall between the two.
export function stream(res: Response, lastId: number, job: Job | undefined, history: Event[]) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (event: Event, seq: number) => {
    if (seq > lastId) res.write(`id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`);
    if (event.type === 'done') res.end();
  };
  (job?.events ?? history).forEach((event, i) => send(event, i + 1));
  if (!job) { if (!res.writableEnded) res.end(); return; }
  job.listeners.add(send);
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  res.on('close', () => {
    clearInterval(heartbeat);
    job.listeners.delete(send);
  });
}
