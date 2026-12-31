import { afterEach, describe, expect, it, vi } from 'vitest';

import { BabybuddyClient } from '@/api/client';
import { resolveServerToken } from '@/api/serverCredentials';

const SERVER = 'https://baby.example/babybuddy';
const LOGIN = `${SERVER}/login/`;
const DEVICE = `${SERVER}/user/add-device/`;
const TOKEN = 'ab0123456789cd0123456789ef0123456789ab01';
const CREDENTIALS = { username: ' caregiver ', password: ' pass & + word ' };
const LOGIN_HTML = '<input type="hidden" name="csrfmiddlewaretoken" value="maskedCsrfValue">';
const DEVICE_HTML = `<div data-content="BABYBUDDY-LOGIN:{&quot;url&quot;:&quot;${SERVER}/&quot;,&quot;api_key&quot;:&quot;${TOKEN}&quot;}"></div>`;

function nativeLoginForm() {
  return new Response(LOGIN_HTML, { headers: { 'Set-Cookie': 'csrftoken=csrfsecret; Path=/; HttpOnly' } });
}

describe('Baby Buddy server credentials', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the existing token without attempting a password sign-in', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    await expect(resolveServerToken('http://baby.lan:8000', ` ${TOKEN} `)).resolves.toBe(TOKEN);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('exchanges the password for the existing API key using an isolated native Django session', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(nativeLoginForm())
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: [
          ['Location', '/babybuddy/user/add-device/'],
          ['Set-Cookie', 'csrftoken=rotated; Expires=Wed, 01 Jan 2030 00:00:00 GMT; HttpOnly'],
          ['Set-Cookie', 'sessionid=shortlived; Path=/; HttpOnly'],
        ],
      }))
      .mockResolvedValueOnce(new Response(DEVICE_HTML));
    vi.stubGlobal('fetch', fetch);

    await expect(resolveServerToken('baby.example/babybuddy/', CREDENTIALS)).resolves.toBe(TOKEN);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([LOGIN, LOGIN, DEVICE]);
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' });
    }
    const post = fetch.mock.calls[1][1];
    expect(post).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: 'csrftoken=csrfsecret', Referer: LOGIN },
    });
    expect(Object.fromEntries(new URLSearchParams(post?.body as string))).toEqual({
      username: 'caregiver',
      password: CREDENTIALS.password,
      next: '/babybuddy/user/add-device/',
      csrfmiddlewaretoken: 'maskedCsrfValue',
    });
    expect(fetch.mock.calls[2][1]).toMatchObject({ headers: { Cookie: 'sessionid=shortlived' } });
    expect(fetch.mock.calls[2][1]?.body).toBeUndefined();
  });

  it('lets the browser manage cookies and uses the API token alone for API requests', async () => {
    vi.stubGlobal('document', {});
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(LOGIN_HTML))
      .mockResolvedValueOnce({ type: 'opaqueredirect', status: 0 } as Response)
      .mockResolvedValueOnce(new Response(DEVICE_HTML))
      .mockResolvedValueOnce(Response.json({ results: [] }));
    vi.stubGlobal('fetch', fetch);

    const token = await resolveServerToken(SERVER, CREDENTIALS);
    await new BabybuddyClient(SERVER, token).listChildren();

    for (const [, init] of fetch.mock.calls.slice(0, 3)) {
      expect(init?.credentials).toBe('include');
      expect(new Headers(init?.headers).get('Cookie')).toBeNull();
    }
    expect(fetch.mock.calls[3][1]).toMatchObject({ credentials: 'omit', headers: { Authorization: `Token ${TOKEN}` } });
  });

  it('rejects plain HTTP before submitting a password', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    await expect(resolveServerToken('http://baby.lan', CREDENTIALS)).rejects.toThrow('requires HTTPS');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports incorrect passwords without attempting to read an API token', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(nativeLoginForm())
      .mockResolvedValueOnce(new Response(LOGIN_HTML));
    vi.stubGlobal('fetch', fetch);

    await expect(resolveServerToken(SERVER, CREDENTIALS)).rejects.toThrow('Invalid Baby Buddy username or password');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('stops on an unexpected login redirect without forwarding the session or password', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(nativeLoginForm())
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: { Location: 'https://another.example/user/add-device/', 'Set-Cookie': 'sessionid=shortlived' },
      }));
    vi.stubGlobal('fetch', fetch);

    await expect(resolveServerToken(SERVER, CREDENTIALS)).rejects.toThrow('rejected the sign-in request');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
