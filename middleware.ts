import { NextRequest, NextResponse } from 'next/server';
export function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const dedicated = req.nextUrl.hostname === 'pay.hearthaway.com' || process.env.PAY_ONLY === '1';
  if (
    dedicated &&
    !/^\/(p\/|pay\/|_next\/static\/|api\/pay\/(read|quote|order|verify|webhook)$|favicon.png$|brand\/(lato|manrope)\/)/.test(
      path,
    )
  )
    return new NextResponse(null, { status: 404 });
  const response = NextResponse.next();
  if (path.startsWith('/p/')) {
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.headers.set('X-Frame-Options', 'DENY');
  }
  return response;
}
