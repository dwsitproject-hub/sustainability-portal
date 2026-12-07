import { NextResponse } from 'next/server';

// ALB health check for the frontend: 200 as soon as the Next.js server is up.
// Deliberately does not call the API, so a backend outage does not take frontends out of rotation.
export const dynamic = 'force-dynamic';

export function GET() {
  return NextResponse.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
}

export function HEAD() {
  return new NextResponse(null, { status: 200, headers: { 'Cache-Control': 'no-store' } });
}
