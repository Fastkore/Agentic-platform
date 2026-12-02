import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveResume, takeResume } from '../client/fastkoreResume.js';
import type { FastkoreAuthentication } from '../shared/types.js';

test('Android SSO resumes once, only for the same ERP identity and platform user', t => {
  let raw = '';
  const storage = {
    setItem: (_: string, value: string) => { raw = value; },
    getItem: () => raw, removeItem: () => { raw = ''; },
  } as unknown as Storage;
  const auth = { installationId: 'erp', externalUserId: 'alice', csrfToken: 'secret' } as FastkoreAuthentication;
  const chat = { projectId: 'p', chatId: 'c', slot: 'c', text: 'Черновик', linked: false,
    otherDrafts: { second: 'Второй\nчерновик ', '': 'Новый чат' } };
  const save = () => saveResume(storage, auth, 'user', chat);
  save();
  assert.ok(!raw.includes('secret'));
  assert.deepEqual(takeResume(storage, { ...auth, csrfToken: 'new' }, 'user'), chat);
  assert.equal(takeResume(storage, auth, 'user'), undefined);
  for (const change of [{ installationId: 'other' }, { externalUserId: 'bob' }, { browserSettings: true }]) {
    save();
    assert.equal(takeResume(storage, { ...auth, ...change }, 'user'), undefined);
    assert.equal(raw, '');
  }
  save();
  assert.equal(takeResume(storage, auth, 'other'), undefined);
  save();
  const later = Date.now() + 300_000;
  t.mock.method(Date, 'now', () => later);
  assert.equal(takeResume(storage, auth, 'user'), undefined);
});
