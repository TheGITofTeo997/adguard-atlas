import { parentPort, workerData } from 'node:worker_threads';
import { DetailError, readGeographyDetail } from './geography-detail-reader.js';

parentPort.on('message', ({filters, cancellation}) => {
  try {
    const result = readGeographyDetail(workerData.file, filters, {
      cancelled: () => Atomics.load(new Int32Array(cancellation),0) !== 0
    });
    parentPort.postMessage({result});
  } catch (error) {
    parentPort.postMessage({error: error instanceof DetailError ? error.code :
      (error instanceof TypeError ? 'invalid-detail-filter' : 'detail-unavailable')});
  }
});
