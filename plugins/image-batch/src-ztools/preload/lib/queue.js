'use strict';
/**
 * queue.js — bounded parallel worker pool for batch runs.
 *
 * runBatch(items, worker, { concurrency, onProgress, isCancelled })
 *   worker(item, index) -> result object (must not throw; errors are caught
 *   and returned as { error } so one bad file never aborts the batch).
 * Returns an array of per-item results in input order.
 *
 * Worker 抛出的错误经 localizeError() 翻成中文再返回：结果弹窗直接
 * 显示 error 字段，绝不能让 Sharp / 系统的英文原文漏到界面上。
 */
const { localizeError } = require('./errors');

async function runBatch(items, worker, opts = {}) {
  const concurrency = Math.max(1, Math.min(16, Number(opts.concurrency) || 4));
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const isCancelled = typeof opts.isCancelled === 'function' ? opts.isCancelled : () => false;
  const results = new Array(items.length);
  let next = 0;
  let done = 0;

  async function pump() {
    while (next < items.length) {
      if (isCancelled()) break;
      const index = next++;
      const item = items[index];
      try {
        results[index] = await worker(item, index);
      } catch (e) {
        results[index] = { error: localizeError(e), item };
      }
      done += 1;
      if (onProgress) { try { onProgress(done, items.length, results[index]); } catch { /* ignore */ } }
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(concurrency, items.length); i++) workers.push(pump());
  await Promise.all(workers);
  return results;
}

module.exports = { runBatch };
