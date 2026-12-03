import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { createApp, AppOptions } from '../server/app.js';
import type { Store } from '../server/store.js';
import type { StoredFastkoreInstallation } from '../shared/types.js';
import { audience, csrfFor, FastkoreSso } from '../server/fastkore.js';
import type { FastkoreRole, ProjectRole, ProjectRoleSettings, User } from '../shared/types.js';

type App = Awaited<ReturnType<typeof createApp>>;
const code = () => randomBytes(32).toString('base64url');

// Existing databases may contain a second identity namespace created by an earlier release.
export async function seedLegacyInstallation(store: Store, options: AppOptions, name = 'ERP B') {
  const historical: StoredFastkoreInstallation[] = [];
  const sso = new FastkoreSso(store, options.ssoKey!, options.publicOrigin!);
  const { result } = sso.create(historical, name, 'https://erp.example.test/api/ai/validate-ticket');
  store.state.sso!.installations!.push(...historical);
  await store.save();
  return result;
}

export function erpBrowser(publicOrigin = 'https://agents.example.test', withDelegation = false) {
  const headers = { host: new URL(publicOrigin).host, 'x-forwarded-proto': 'https', origin: publicOrigin };
  const tickets = new Map<string, { id: string; name: string; challenge: string; roles?: FastkoreRole[] }>();
  const options: AppOptions = {
    publicOrigin, trustedProxies: ['127.0.0.1'], ssoKey: randomBytes(32),
    pairingClient: async (_url, payload) => ({ version: 1, paired: true, installation_id: payload.installation_id }),
    ticketValidator: async (_url, _key, payload) => {
      const ticket = tickets.get(payload.ticket);
      if (!ticket || ticket.challenge !== payload.login_challenge) return { valid: false };
      tickets.delete(payload.ticket);
      return { version: 1, valid: true, installation_id: payload.installation_id, audience,
        delegation: withDelegation ? { grant: 'fkug1.' + code(), expires_in: 3600, audiences: ['fastkore-mcp'] } : undefined,
        user: { id: ticket.id, display_name: ticket.name, roles: ticket.roles } };
    },
  };

  function request(app: App) {
    return (method: string, url: string, session = '', payload?: object | string, extraHeaders?: Record<string, string>) => app.inject({
      method, url, headers: { ...headers, ...extraHeaders, ...(session.startsWith('__Host-bridge_session=')
        ? { cookie: session, 'x-csrf-token': csrfFor(session.split('=')[1]) }
        : session ? { authorization: 'Bearer ' + session } : {}) },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  async function pair(app: App, admin: string, historicalId?: string) {
    const req = request(app);
    const installations = '/api/admin/fastkore/installations';
    let id = historicalId;
    if (!id) {
      const registration = await req('POST', installations, admin, { validateTicketUrl: 'https://erp.example.test/api/ai/validate-ticket', setup: 'pairing' });
      assert.equal(registration.statusCode, 201, registration.body);
      id = registration.json<{ id: string }>().id;
    }
    const linked = await req('POST', `${installations}/${id}/pair`, admin, { pairingCode: code() });
    assert.equal(linked.statusCode, 200, linked.body);

    return async (name: string, externalId = randomUUID(), roles?: FastkoreRole[], previous = '', recoveryId?: string) => {
      const start = await app.inject({ url: '/auth/fastkore/start' + (recoveryId ? '?recovery_id=' + recoveryId : ''), headers: { ...headers, cookie: previous } });
      const prep = String(start.headers['set-cookie']).split(';')[0];
      const challenge = start.body.match(/name="fastkore-login-challenge" content="([A-Za-z0-9_-]{43})"/)?.[1];
      assert.ok(challenge, start.body);
      const ticket = code();
      tickets.set(ticket, { id: externalId, name, challenge, roles });
      const exchanged = await app.inject({ method: 'POST', url: '/auth/fastkore/exchange',
        headers: { ...headers, cookie: [prep, previous].filter(Boolean).join('; '), 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ version: '1', installation_id: id, ticket, login_challenge: challenge }).toString(),
      });
      assert.equal(exchanged.statusCode, 303, exchanged.body);
      const responseCookies = exchanged.headers['set-cookie'];
      assert.ok(Array.isArray(responseCookies));
      const cookie = responseCookies.find(value => value.startsWith('__Host-bridge_session='))?.split(';')[0];
      assert.ok(cookie);
      const me = await req('GET', '/api/auth/me', cookie);
      assert.equal(me.statusCode, 200, me.body);
      return { user: me.json<{ user: User }>().user, cookie,
        projectRoles: (roles ?? []).map(role => ({ installationId: id, roleId: role.id })) };
    };
  }

  async function setProjectRoles(app: App, admin: string, projectId: string, roles: ProjectRole[]) {
    const req = request(app), url = '/api/projects/' + projectId + '/roles';
    const current = await req('GET', url, admin);
    assert.equal(current.statusCode, 200, current.body);
    return req('PUT', url, admin, { revision: current.json<ProjectRoleSettings>().revision, roles });
  }
  return { options, request, pair, setProjectRoles };
}
