/**
 * Parse TRUST_PROXY into the value Express expects for the "trust proxy" setting.
 * - unset / empty  -> undefined (setting untouched: current behaviour)
 * - "true"/"false" -> boolean
 * - "2"            -> number of trusted hops (WAF, ALB, FE proxy ...)
 * - anything else  -> string passed through (CSV of IPs/CIDRs or Express keywords)
 */
export function parseTrustProxy(raw: string | undefined): boolean | number | string | undefined {
  const value = (raw ?? '').trim();
  if (!value) return undefined;
  const lower = value.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  if (/^\d+$/.test(value)) return parseInt(value, 10);
  return value;
}
