import { NextResponse } from 'next/server';
import { COOKIE, verifySession } from './lib/session';

const PUBLIC = [
  /^\/login(\.html)?$/,
  /^\/api\/auth\//,
  /^\/api\/cron\//, // protected by CRON_SECRET inside the handler
  /^\/fonts\//,
  /^\/(favicon\.(ico|svg)|apple-touch-icon\.png|icon-[\w-]+\.png|manifest\.webmanifest|og-image\.png|logo\.svg|mark\.svg|mascot[\w-]*\.svg)$/,
];

export async function middleware(req) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((r) => r.test(pathname))) return NextResponse.next();
  if (await verifySession(req.cookies.get(COOKIE)?.value)) return NextResponse.next();
  if (pathname.startsWith('/api/')) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = '/login';
  url.search = '';
  return NextResponse.redirect(url);
}

export const config = { matcher: ['/((?!_next/static|_next/image).*)'] };
