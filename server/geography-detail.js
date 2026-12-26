import { Worker } from 'node:worker_threads';

// Not connected to application routes yet. Defaults perform no IO or worker startup.
export function createGeographyDetail({ file, enabled = false, mode, available = () => false, now = Date.now,
  workerUrl = new URL('./geography-detail-worker.js',import.meta.url) } = {}) {
  let worker, pending, lastAttempt = -Infinity, closed = false;
  const refusal = error => Promise.resolve({error});
  const settle = result => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.signal?.removeEventListener('abort',pending.abort);
    const resolve = pending.resolve; pending = null; resolve(result);
  };
  return {
    read(filters, {signal} = {}) {
      if (closed || enabled !== true || mode !== 'continuous') return refusal('detail-disabled');
      if (pending) return refusal('detail-busy');
      try { if (!available()) return refusal('detail-pressure'); }
      catch { return refusal('detail-pressure'); }
      if (signal?.aborted) return refusal('detail-cancelled');
      if (now()-lastAttempt < 60000) return refusal('detail-rate-limit');
      lastAttempt = now();
      if (!worker) {
        worker = new Worker(workerUrl, {
          workerData:{file}, resourceLimits:{maxOldGenerationSizeMb:32}
        });
        worker.on('message',message=>settle(pending?.signal?.aborted ? {error:'detail-cancelled'} : message));
        worker.on('error',()=>{ if (pending) pending.failure = 'detail-unavailable'; });
        worker.on('exit',()=>{ worker = null; settle({error:pending?.failure ?? 'detail-unavailable'}); });
      }
      return new Promise(resolve => {
        const cancellation = new SharedArrayBuffer(4);
        const abort = () => Atomics.store(new Int32Array(cancellation),0,1);
        pending={resolve,signal,abort};
        signal?.addEventListener('abort',abort,{once:true});
        pending.timer=setTimeout(()=>{
          abort();
          pending.failure = signal?.aborted ? 'detail-cancelled' : 'detail-time-budget';
          // Terminate only this reader if cooperative checks cannot finish.
          void worker?.terminate();
        },1000);
        try { worker.postMessage({filters,cancellation}); }
        catch { settle({error:'invalid-detail-filter'}); }
      });
    },
    async close() {
      closed = true;
      if (worker) await worker.terminate();
      settle({error:'detail-closed'});
    }
  };
}
