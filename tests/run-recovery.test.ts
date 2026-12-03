import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryTtlMs, RunRecovery } from '../server/run-recovery.js';
import type { Credential } from '../shared/types.js';

test('the SSO challenge is bound to its originating session, pending run and five-minute deadline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const recovery = new RunRecovery(), abort = new AbortController();
  let stops = 0;
  recovery.pause('run', 'old', 'window', () => { stops++; abort.abort(); });
  const token = recovery.offer('run', 'old', 'window')!;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(recovery.offer('run', 'old', 'other'), undefined);
  assert.throws(() => recovery.bind(token, { id: 'other' } as Credential, 'challenge'));
  recovery.bind(token, { id: 'old' } as Credential, 'challenge');
  assert.equal(recovery.match(token, 'old', 'different'), undefined);
  assert.equal(recovery.match(token, 'other', 'challenge'), undefined);
  assert.equal(recovery.match(token, 'old', 'challenge'), 'run');
  const stopped = assert.rejects(recovery.wait('run', abort.signal), { name: 'AbortError' });
  t.mock.timers.tick(recoveryTtlMs);
  await stopped;
  assert.equal(stops, 1);
  assert.equal(recovery.match(token, 'old', 'challenge'), undefined);
  assert.equal(recovery.offer('run', 'old', 'window'), undefined);
});
