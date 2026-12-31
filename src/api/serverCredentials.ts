import { ApiError, normalizeServerUrl } from '@/api/client';

export type ServerCredentials = string | { username: string; password: string };

export function hasServerCredentials(credentials: ServerCredentials): boolean {
  return typeof credentials === 'string'
    ? !!credentials.trim()
    : !!credentials.username.trim() && !!credentials.password;
}

function httpsServerUrl(serverUrl: string): URL {
  const address = normalizeServerUrl(serverUrl);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ApiError(0, 'Enter a valid Baby Buddy server URL.');
  }
  const addressWithoutScheme = address.replace(/^https?:\/\//i, '');
  if (
    url.username || url.password || url.search || url.hash ||
    /[\s\\]/.test(addressWithoutScheme) || addressWithoutScheme.includes('://')
  ) {
    throw new ApiError(0, 'Enter a valid Baby Buddy server URL.');
  }
  if (url.protocol !== 'https:') {
    throw new ApiError(0, 'Password sign-in requires HTTPS. You can connect with an API token instead.');
  }
  return url;
}

/** Django's standard login form renders a masked CSRF token in a hidden input. */
function readCsrfToken(html: string): string | undefined {
  const field = html.match(/<input\b[^>]*\sname=["']csrfmiddlewaretoken["'][^>]*>/i)?.[0];
  return field?.match(/\svalue=["']([a-z0-9]+)["']/i)?.[1];
}

/** Baby Buddy embeds its existing API key in the Add a device QR payload. */
function readApiKey(html: string): string | undefined {
  const payload = html.match(/BABYBUDDY-LOGIN:\s*\{[^<>\r\n]*/)?.[0];
  return payload?.replace(/&quot;|&#34;|&#x22;/gi, '"').match(/"api_key"\s*:\s*"([a-f0-9]{40})"/i)?.[1];
}

// Expo can combine Set-Cookie headers. Match the names of the Django cookies
// directly so a comma inside an Expires attribute is harmless.
function djangoCookie(response: Response, name: 'csrftoken' | 'sessionid'): string | undefined {
  const header = response.headers.get('set-cookie') ?? '';
  return header.match(new RegExp(`(?:^|,\\s*)(${name}=[^;,\\s]+)`))?.[1];
}

export async function resolveServerToken(serverUrl: string, credentials: ServerCredentials): Promise<string> {
  if (typeof credentials === 'string') return credentials.trim();
  if (!hasServerCredentials(credentials)) {
    throw new ApiError(0, 'Enter your Baby Buddy username and password.');
  }

  const url = httpsServerUrl(serverUrl);
  const base = url.href.replace(/\/+$/, '');
  const loginUrl = `${base}/login/`;
  const deviceUrl = new URL(`${base}/user/add-device/`);
  const body = new URLSearchParams({
    username: credentials.username.trim(),
    password: credentials.password,
    next: deviceUrl.pathname,
  });

  // Browsers manage HttpOnly cookies. On native, replay the two cookies from
  // this sign-in only, without retaining a Django session in the app's cookie jar.
  const web = typeof document !== 'undefined';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  const request = (target: string, init?: RequestInit) => fetch(target, {
    ...init,
    cache: 'no-store',
    credentials: web ? 'include' : 'omit',
    // A redirect must never forward the submitted password or the session cookie.
    redirect: 'manual',
    signal: controller.signal,
  });

  try {
    const form = await request(loginUrl);
    const csrf = form.ok ? readCsrfToken(await form.text()) : undefined;
    const csrfCookie = web ? undefined : djangoCookie(form, 'csrftoken');
    if (!csrf || (!web && !csrfCookie)) {
      throw new ApiError(form.status, "Couldn't open the Baby Buddy sign-in page. Check the URL or use an API token.");
    }
    body.set('csrfmiddlewaretoken', csrf);

    const login = await request(loginUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(csrfCookie ? { Cookie: csrfCookie, Referer: loginUrl } : {}),
      },
      body: body.toString(),
    });
    if (login.status === 200 || login.status === 401) {
      throw new ApiError(login.status, 'Invalid Baby Buddy username or password.');
    }
    if (login.status === 429) {
      throw new ApiError(login.status, 'Too many sign-in attempts. Try again later.');
    }

    const session = web ? undefined : djangoCookie(login, 'sessionid');
    const location = web ? undefined : login.headers.get('location');
    const signedIn = web
      ? login.type === 'opaqueredirect'
      : login.status === 302 && session && location && new URL(location, loginUrl).href === deviceUrl.href;
    if (!signedIn) {
      throw new ApiError(login.status, 'Baby Buddy rejected the sign-in request. Check the server URL or use an API token.');
    }

    const device = await request(deviceUrl.href, session ? { headers: { Cookie: session } } : undefined);
    const token = device.ok ? readApiKey(await device.text()) : undefined;
    if (!token) {
      throw new ApiError(device.status, "Couldn't read your Baby Buddy API token. Use an API token to connect.");
    }
    return token;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) throw new ApiError(0, 'Server took too long to respond.');
    throw new ApiError(0, web
      ? "Couldn't sign in from this browser. Check the server URL or use an API token."
      : "Couldn't reach server. Check the URL and your connection.");
  } finally {
    clearTimeout(timeout);
  }
}
