/** Without OIDC_ISSUER single sign-on does not exist: the routes answer nothing and the login form is told so. */
import { describe, expect, it } from 'vitest';

describe('single sign-on switched off', () => {
  it('offers no provider and has no routes', async () => {
    for (const name of Object.keys(process.env)) if (name.startsWith('OIDC_')) delete process.env[name];
    const { app } = await import('../src/api/app.ts');
    const providers = await app.request('/api/auth/providers');
    expect(await providers.json()).toEqual({ oidc: false, oidc_only: false });
    expect((await app.request('/api/auth/oidc/start')).status).toBe(404);
    expect((await app.request('/api/auth/oidc/callback?code=x&state=y')).status).toBe(404);
  });
});
