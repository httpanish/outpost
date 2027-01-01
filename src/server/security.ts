import type { IncomingHttpHeaders } from 'node:http';

/**
 * Any website open in the browser can try to call a local server. Returns why a request is
 * refused, or null. `same-site` is refused too, because other apps on localhost count as that.
 */
export function refusal(headers: IncomingHttpHeaders, port: number): string | null {
  const { host, origin } = headers;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return 'Unknown address.';
  if (origin !== undefined && origin !== `http://${host}`) return 'Requests from other sites are refused.';
  const site = headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    return `Outpost can't be opened from another page. Type http://${host} into the address bar.`;
  }
  return null;
}

export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export const CONTENT_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  // Only for the original PDF, which Outpost serves itself.
  "frame-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** For the original PDF: only Outpost may show it in a frame. */
export const PDF_POLICY = "frame-ancestors 'self'";

/** For figures from arXiv. An SVG opened by its own address is a page, so it may run and load nothing. */
export const FIGURE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";
