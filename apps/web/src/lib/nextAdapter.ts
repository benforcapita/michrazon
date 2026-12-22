import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { HandlerRequest, HandlerResult } from './http';
import type { WebDeps } from './handlers';
import { formBody } from './profileForm';

async function parseBody(req: NextRequest): Promise<Record<string, unknown> | undefined> {
  const ct = req.headers.get('content-type') ?? '';
  if (ct.includes('application/json')) {
    try {
      return (await req.json()) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  if (ct.includes('form')) {
    return formBody((await req.formData()).entries());
  }
  return undefined;
}

export async function toHandlerRequest(req: NextRequest): Promise<HandlerRequest> {
  const query: Record<string, string> = {};
  req.nextUrl.searchParams.forEach((v, k) => {
    query[k] = v;
  });
  return {
    method: req.method,
    body: await parseBody(req),
    query,
    clientKey: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown',
  };
}

// No cookies, ever (AC-12): responses carry only a content-type.
export function toResponse(result: HandlerResult): NextResponse {
  const headers: Record<string, string> = {};
  if (result.headers) Object.assign(headers, result.headers);
  if (result.contentType === 'html' || typeof result.body === 'string') {
    headers['content-type'] = 'text/html; charset=utf-8';
    return new NextResponse(String(result.body), { status: result.status, headers });
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}

/**
 * A page navigation (form submitted without our script). Mail providers' RFC
 * 8058 one-click POSTs are forms too, and must never be redirected.
 */
const isBrowserForm = (req: NextRequest, request: HandlerRequest): boolean =>
  (req.headers.get('content-type') ?? '').includes('form') &&
  (req.headers.get('accept') ?? '').includes('text/html') &&
  request.body?.['List-Unsubscribe'] === undefined;

export function route(
  handler: (req: HandlerRequest, deps: WebDeps) => Promise<HandlerResult>,
  getDeps: () => WebDeps,
) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const request = await toHandlerRequest(req);
    if (!isBrowserForm(req, request)) return toResponse(await handler(request, getDeps()));
    let page: string | undefined;
    try {
      page = (await handler(request, getDeps())).page;
    } catch (e) {
      console.error('form submission failed', e instanceof Error ? e.message : String(e));
    }
    return new NextResponse(null, { status: 303, headers: { location: page ?? '/done/problem' } });
  };
}
