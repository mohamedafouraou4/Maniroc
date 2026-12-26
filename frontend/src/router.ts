// Hash routes, so the server only needs to serve index.html.

export type Route =
  | { name: 'login' }
  | { name: 'register'; token: string }
  | { name: 'reset'; token: string }
  | { name: 'projects' }
  | { name: 'editor'; id: string }
  | { name: 'admin' }
  | { name: 'guide' };

/** A mangled link (a stray %) is kept as it is: its page then says that it is not valid. */
function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function parseRoute(hash = location.hash): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decode);
  switch (parts[0]) {
    case 'login':
      return { name: 'login' };
    case 'register':
      return parts[1] ? { name: 'register', token: parts[1] } : { name: 'login' };
    case 'reset':
      return parts[1] ? { name: 'reset', token: parts[1] } : { name: 'login' };
    case 'projects':
      // The id goes into request paths: nothing but an id may pass.
      return /^\w+$/.test(parts[1] ?? '') ? { name: 'editor', id: parts[1] } : { name: 'projects' };
    case 'admin':
      return { name: 'admin' };
    case 'guide':
      return { name: 'guide' };
    default:
      return { name: 'projects' };
  }
}

export function go(path: string): void {
  location.hash = `#/${path.replace(/^\//, '')}`;
}
