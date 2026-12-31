export function isDeepside2SameOriginRequest(request: Request): boolean {
  const originHeader = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!originHeader || !host) return false;
  try {
    const origin = new URL(originHeader);
    const forwardedProtocol = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const protocol = forwardedProtocol || new URL(request.url).protocol.replace(/:$/, '');
    return origin.origin === originHeader && origin.host.toLowerCase() === host.toLowerCase()
      && origin.protocol === `${protocol}:` && !origin.username && !origin.password;
  } catch {
    return false;
  }
}
