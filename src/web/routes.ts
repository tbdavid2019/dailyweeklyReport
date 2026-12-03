export const workbenchPaths = {
  daily: '/daily',
  worklog: '/daily/worklog',
  weekly: '/weekly',
  personal: '/personal',
  tokens: '/personal/api-tokens',
  devices: '/personal/devices',
  admin: '/admin',
} as const;

export type WorkbenchPath = (typeof workbenchPaths)[keyof typeof workbenchPaths];

export function workbenchHref(path: WorkbenchPath, search: URLSearchParams): string {
  const query = new URLSearchParams();
  for (const key of ['lang', 'start', 'end', 'team', 'sort', 'project', 'week']) {
    const value = search.get(key);
    if (value !== null) query.set(key, value);
  }
  return query.size ? `${path}?${query}` : path;
}
