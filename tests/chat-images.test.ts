import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseHostScreenshotResult } from '../client/fastkore.js';
import { createApp } from '../server/app.js';
import { CodexClient } from '../server/codex.js';
import { RemoteCodexRunner } from '../server/codex-remote.js';
import { createCodexWorker } from '../server/codex-worker.js';
import { Store } from '../server/store.js';
import { Workspace } from '../server/workspace.js';
import { imageColorContext } from '../server/chat-images.js';
import { createCanvas } from '@napi-rs/canvas';

const redJpeg = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD50ooor8MP9Uz/2Q==', 'base64');
// A JPEG may contain application metadata. Pad the fixture to exercise both worker
// request limits and the App Server's echoed visual input above four megabytes.
const metadata = Buffer.alloc(60_004);
metadata.writeUInt16BE(0xffef, 0);
metadata.writeUInt16BE(60_002, 2);
const jpeg = Buffer.concat([redJpeg.subarray(0, 2), ...Array.from({ length: 52 }, () => metadata), redJpeg.subarray(2)]);
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJr8AAAAASUVORK5CYII=';

test('color evidence comes from actual RGBA pixels, keeps attachment order and distinguishes transparency from white', async () => {
  const c = createCanvas(6, 3), ctx = c.getContext('2d');
  ctx.fillStyle = '#408020'; ctx.fillRect(0, 0, 2, 3);
  ctx.fillStyle = '#fff'; ctx.fillRect(4, 0, 2, 3);
  const fixture = c.toDataURL('image/png');
  const signal = AbortSignal.timeout(3000);
  assert.equal(await imageColorContext([fixture], 'Сколько фигур?', signal), '');
  const evidence = await imageColorContext(['data:image/png;base64,AAAA', fixture], 'Какого цвета края?', signal);
  const [sample] = JSON.parse(evidence.split('\n')[1]);
  assert.equal(sample.image, 2);
  assert.deepEqual(sample.x, [1,3,5]);
  assert.deepEqual(sample.y, [0,1,2]);
  assert.deepEqual(sample.rgba, Array(3).fill(['#408020ff', '#00000000', '#ffffffff']));
});

test('capacity during a turn reaches the socket client without waiting through the provider backoff', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-vision-capacity-'));
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\bridge-capacity-' + randomUUID() : path.join(root, 'worker.sock');
  const cli = new CodexClient([fileURLToPath(new URL('./fake-cli.mjs', import.meta.url))], 'worker');
  const worker = createCodexWorker({
    inspect: (_path, signal) => cli.inspect(process.execPath, signal),
    run: (request, events, signal, steer) => cli.run({ ...request, cliPath: process.execPath, workspace: root }, events, signal, steer),
  });
  try {
    await worker.listen({ path: socket });
    const remote = new RemoteCodexRunner(socket);
    for (const prompt of ['CAPACITY_BACKOFF', 'CAPACITY_NOTIFICATION']) {
      await assert.rejects(remote.run({ workspace: '', cliPath: '', allowWrite: false, prompt, imageUrls: ['data:image/png;base64,' + png] },
        async () => {}, AbortSignal.timeout(8000)), { statusCode: 503, message: /перегружена/ });
    }
  } finally { await worker.close(); await rm(root, { force: true, recursive: true }); }
});

test('a read-only chat sends uploaded JPEG, a Fastkore screenshot and a text attachment through the worker to Codex', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'bridge-chat-images-'));
  const projectFolder = path.join(root, 'project');
  await mkdir(projectFolder);
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\bridge-vision-' + randomUUID() : path.join(root, 'worker.sock');
  const client = new CodexClient([fileURLToPath(new URL('./fake-cli.mjs', import.meta.url))], 'worker');
  const worker = createCodexWorker({
    inspect: (_path, signal) => client.inspect(process.execPath, signal),
    run(request, onEvent, signal, steer) {
      assert.equal(request.allowWrite, false);
      assert.equal(request.workDirectoryId, undefined);
      return client.run({ ...request, cliPath: process.execPath, workspace: projectFolder }, onEvent, signal, steer);
    },
  });
  const workspace = new Workspace(new Store(path.join(root, 'data')), new RemoteCodexRunner(socket));
  const app = await createApp(workspace);
  try {
    await worker.listen({ path: socket });
    const boot = await app.inject({ method: 'POST', url: '/api/local-login', headers: { host: 'localhost', 'x-bridge-local': '1' } });
    assert.equal(boot.statusCode, 200, boot.body);
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', headers: { authorization: 'Bearer ' + boot.json().token },
      payload: { username: 'vision-admin', name: 'Vision admin', password: 'Test-password-2026-abc' } });
    assert.equal(setup.statusCode, 200, setup.body);
    const { token, user } = setup.json();
    const headers = { authorization: 'Bearer ' + token };
    const project = await workspace.addProject(projectFolder);
    const chat = await workspace.addChat(project.id, 'Изображения', undefined, user.id);
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const upload = async (name: string, file: Blob) => {
      const form = new FormData();
      form.append('file', file, name);
      const result = await fetch(origin + `/api/projects/${project.id}/attachments`, { method: 'POST', headers, body: form });
      assert.equal(result.status, 201, result.status === 201 ? undefined : await result.text());
      return (await result.json() as { id: string }).id;
    };
    const imageId = await upload('photo.JPG', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }));
    const requestId = randomUUID();
    const screenshot = parseHostScreenshotResult({ type: 'fastkore.screenshot.result', version: 1, request_id: requestId,
      ok: true, mime_type: 'image/png', data_base64: png, error: null }, requestId);
    assert.ok(screenshot && 'file' in screenshot);
    const screenshotId = await upload(screenshot.file.name, screenshot.file);
    const documentId = await upload('note.txt', new Blob(['Текстовый файл тоже прочитан']));
    const url = `/api/projects/${project.id}/chats/${chat.id}/messages`;
    const fileList = `/api/projects/${project.id}/chats/${chat.id}/files`;
    const stored = await app.inject({ method: 'POST', url: fileList, headers, payload: { fileId: imageId } });
    assert.equal(stored.statusCode, 200, stored.body);
    assert.equal((await app.inject({ url: fileList, headers })).json()[0].id, imageId);
    assert.deepEqual((await app.inject({ url: fileList + '/' + imageId, headers })).rawPayload, jpeg);
    const sent = await app.inject({ method: 'POST', url, headers, payload: { text: 'VERIFY_CHAT_IMAGE', attachmentIds: [imageId, screenshotId, documentId] } });
    assert.equal(sent.statusCode, 202, sent.body);
    const deadline = Date.now() + 8000;
    while (workspace.busy && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    const run = workspace.getRun(sent.json().id);
    assert.equal(run.status, 'complete', run.error);
    assert.deepEqual(JSON.parse(run.response!), {
      images: [
        { mime: 'data:image/jpeg', hash: createHash('sha256').update(jpeg).digest('hex') },
        { mime: 'data:image/png', hash: createHash('sha256').update(png, 'base64').digest('hex') },
      ], hasDocument: true,
    });
    assert.deepEqual(chat.messages[0].attachments.map(file => file.name), ['photo.JPG', screenshot.file.name, 'note.txt']);

    // The image upload remains available after a cancelled answer and a text-only retry.
    chat.messages[1].status = 'cancelled';
    await workspace.store.save();
    const listing = await app.inject({ url: `/api/projects/${project.id}/chats/${chat.id}/files`, headers });
    assert.equal(listing.statusCode, 200);
    assert.equal(listing.json().length, 3);
    const downloaded = await app.inject({ url: `/api/projects/${project.id}/chats/${chat.id}/messages/${chat.messages[0].id}/files/${imageId}`, headers });
    assert.equal(downloaded.statusCode, 200);
    assert.deepEqual(downloaded.rawPayload, jpeg);
    const followup = await app.inject({ method: 'POST', url, headers, payload: { text: 'VERIFY_CHAT_IMAGE что видишь?', attachmentIds: [] } });
    assert.equal(followup.statusCode, 202);
    const followupDeadline = Date.now() + 8000;
    while (workspace.busy && Date.now() < followupDeadline) await new Promise(resolve => setTimeout(resolve, 10));
    const followupRun = workspace.getRun(followup.json().id);
    assert.equal(followupRun.status, 'complete', followupRun.error);
    assert.equal(JSON.parse(followupRun.response!).images.length, 2);
    const removed = await app.inject({ method: 'DELETE', url: `/api/projects/${project.id}/chats/${chat.id}/files/${imageId}`, headers });
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal(chat.messages.some(message => message.attachments.some(file => file.id === imageId)), false);
    assert.equal(project.attachments.some(file => file.id === imageId), false);
    assert.equal((await app.inject({ url: `/api/projects/${project.id}/chats/${chat.id}/messages/${chat.messages[0].id}/files/${imageId}`, headers })).statusCode, 404);

    chat.model = 'gemini/test';
    const unsupported = await app.inject({ method: 'POST', url, headers, payload: { text: 'Фото', attachmentIds: [screenshotId] } });
    assert.equal(unsupported.statusCode, 422, unsupported.body);
    assert.match(unsupported.body, /выберите модель ChatGPT или GLM/);
  } finally {
    await app.close();
    await worker.close();
    await rm(root, { recursive: true, force: true });
  }
});
