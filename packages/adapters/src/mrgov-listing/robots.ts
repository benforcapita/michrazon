import type { AdapterContext } from '@michrazon/core';

const ROBOTS_URL = 'https://mr.gov.il/robots.txt';

/**
 * mr.gov.il has no robots.txt today (request redirects to the homepage) but
 * the system behaves as if one exists (LLD §4.2): every run fetches it, and
 * if a real robots file appears with a relevant Disallow the adapter stops.
 *
 * Returns { allowed, reason, unreachable? }. An HTML body or a redirected
 * homepage response counts as "no robots file" and is allowed; a real
 * robots.txt is parsed and honored (a `MichrazonBot` group wins over `*`).
 * Fails closed: if robots.txt cannot be fetched at all, the run stops.
 */
export async function checkRobots(
  ctx: AdapterContext,
  paths: readonly string[],
): Promise<{ allowed: boolean; reason: string; unreachable?: boolean }> {
  let res;
  try {
    res = await ctx.http.get(ROBOTS_URL, 'mrgov_listing');
  } catch (e) {
    // Fetch failure (blocked/down): we cannot tell whether crawling is
    // allowed, so stop and let the ingest recorder surface it.
    return {
      allowed: false,
      unreachable: true,
      reason: `robots.txt unreachable (${e instanceof Error ? e.message : String(e)})`,
    };
  }
  const finalUrl = new URL(res.url);
  if (finalUrl.pathname !== '/robots.txt') {
    return { allowed: true, reason: 'robots.txt redirects to site (absent)' };
  }
  const body = (await res.text()).slice(0, 64 * 1024);
  if (/^\s*</.test(body) || /<html[\s>]/i.test(body)) {
    return { allowed: true, reason: 'robots.txt served HTML (absent)' };
  }
  const disallowed = disallowedPaths(body);
  for (const p of paths) {
    if (disallowed.some((d) => d !== '/' && p.startsWith(d)) || disallowed.includes('/')) {
      return { allowed: false, reason: `robots.txt disallows ${p}` };
    }
  }
  return { allowed: true, reason: 'robots.txt allows listing paths' };
}

export const OUR_AGENT = 'michrazonbot';

/**
 * Disallow paths that apply to us: the group naming `MichrazonBot` if there
 * is one (RFC 9309: the most specific group wins), else the `*` group.
 */
export function disallowedPaths(robotsBody: string, agent: string = OUR_AGENT): string[] {
  const groups = robotsBody.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  let star: string[] | undefined;
  for (const group of groups) {
    const lines = group
      .split('\n')
      .map((l) => l.replace(/#.*$/, '').trim())
      .filter(Boolean);
    const agents = lines
      .filter((l) => /^user-agent\s*:/i.test(l))
      .map((l) => l.slice(l.indexOf(':') + 1).trim().toLowerCase());
    const disallows = lines
      .filter((l) => /^disallow\s*:/i.test(l))
      .map((l) => l.slice(l.indexOf(':') + 1).trim())
      .filter(Boolean);
    if (agents.includes(agent.toLowerCase())) return disallows;
    if (agents.includes('*') && star === undefined) star = disallows;
  }
  return star ?? [];
}
