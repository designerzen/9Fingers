import { expect, it, vi } from 'vitest';
import { GPU_FAILURE } from '../src/engine/segmentation';
import type { WorkerReply, WorkerRequest } from '../src/engine/worker';
import { settings } from './helpers';

it('starts over in a new worker on the CPU when the GPU fails', async () => {
  const requests: { worker: number; cpuOnly: boolean }[] = [];
  let workers = 0;
  class FakeWorker extends EventTarget {
    readonly number = ++workers;
    terminate = vi.fn();
    postMessage(request: WorkerRequest) {
      if (request.type !== 'run') return;
      const { id, cpuOnly } = request;
      requests.push({ worker: this.number, cpuOnly });
      const data: WorkerReply = cpuOnly
        ? { type: 'done', id, output: {} as never }
        : { type: 'failed', id, name: GPU_FAILURE, message: 'lost' };
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })));
    }
  }
  vi.stubGlobal('Worker', FakeWorker);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { vectorize } = await import('../src/engine/client');
  const run = () => vectorize([], settings(16, 16), () => {}, new AbortController().signal);
  await expect(run()).resolves.toEqual({});
  await run();
  expect(requests).toEqual([
    { worker: 1, cpuOnly: false },
    { worker: 2, cpuOnly: true },
    { worker: 2, cpuOnly: true },
  ]);
});
