import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Job, Queue } from '../src/queue.js';

test('sessions and runs share a FIFO, stop works while queued and running, failures release locks', async () => {
  const queue = new Queue();
  const log: string[] = [];
  const done = new Promise<void>((resolve, reject) => {
    async function schedule(id: string, kind: 'run' | 'session') {
      const job = new Job(id, ['demo'], kind);
      await queue.add({
        job,
        execute: async () => {
          log.push(id);
          if (id === 'a') await new Promise((_, stop) => job.signal.addEventListener('abort', () => stop(job.signal.reason)));
          if (id === 'c') throw new Error('test failure');
          return 'passed';
        },
        finish: async status => { log.push(id + status); if (id === 'd') resolve(); },
      }, async () => {});
    }
    (async () => {
      await schedule('a', 'session');
      await schedule('b', 'session');
      await schedule('c', 'run');
      await schedule('d', 'run');
      await assert.rejects(queue.write('demo', async () => {}), /busy/);
      await queue.stop('b');
      await queue.stop('a');
    })().catch(reject);
  });
  await done;
  await new Promise(r => setImmediate(r));
  assert.deepEqual(log, ['a','bstopped','astopped','c','cerror','d','dpassed']);
  assert.equal(queue.jobs.size, 0);
  await queue.write('demo', async () => {});
});
