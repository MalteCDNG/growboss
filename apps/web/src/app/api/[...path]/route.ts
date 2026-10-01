import { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Keep the browser on one origin, including streaming MQTT updates. */
async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const base = new URL(process.env.API_URL ?? 'http://localhost:3001');
  const upstream = new URL(`/${path.map(encodeURIComponent).join('/')}`, base);
  upstream.search = request.nextUrl.search;
  const headers = new Headers();
  for (const name of ['content-type', 'accept', 'last-event-id']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const response = await fetch(upstream, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
      cache: 'no-store',
      signal: request.signal,
    });
    const outputHeaders = new Headers({ 'cache-control': 'no-store' });
    for (const name of ['content-type', 'x-accel-buffering', 'retry-after']) {
      const value = response.headers.get(name);
      if (value) outputHeaders.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers: outputHeaders });
  } catch {
    return Response.json(
      {
        error: {
          code: 'API_UNAVAILABLE',
          message: 'Der Growboss-Controller ist derzeit nicht erreichbar.',
        },
      },
      { status: 502 },
    );
  }
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
