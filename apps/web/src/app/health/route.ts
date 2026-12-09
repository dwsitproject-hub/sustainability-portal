import { hostname } from 'os';
import { NextResponse } from 'next/server';

// ALB health check for the frontend: 200 as soon as the Next.js server is up.
// Deliberately does not call the API, so a backend outage does not take frontends out of rotation.
// X-Served-By names the container that answered, so a test can count how the ALB splits requests.
export const dynamic = 'force-dynamic';

const servedBy = () => process.env.SERVED_BY || hostname();

export function GET() {
  return NextResponse.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store', 'X-Served-By': servedBy() } });
}

export function HEAD() {
  return new NextResponse(null, { status: 200, headers: { 'Cache-Control': 'no-store', 'X-Served-By': servedBy() } });
}
