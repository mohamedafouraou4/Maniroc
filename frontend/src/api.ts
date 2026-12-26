// Typed client for the Maniroc API. Every request carries the X-Maniroc header
// that the server requires on state-changing requests (CSRF guard).

export type Locale = 'fr';
export type Visibility = 'private' | 'team' | 'team_copy';

export interface User {
  id: number;
  email: string;
  display_name: string;
  role: 'admin' | 'tutor';
  locale: Locale;
}

export interface MathObject {
  id: string;
  type: 'math';
  latex: string;
  position: [number, number];
  scale: number;
  color: string;
}

/** LaTeX text with inline $...$ math, wrapped at `width` units. */
export interface TextObject {
  id: string;
  type: 'text';
  text: string;
  width: number;
  align: 'left' | 'center';
  position: [number, number];
  scale: number;
  color: string;
}

/** A TikZ picture (pgfplots allowed); `color` is the default ink. */
export interface FigureObject {
  id: string;
  type: 'figure';
  tikz: string;
  position: [number, number];
  scale: number;
  color: string;
}

/** An uploaded picture; at scale 1 its longest side is 4 units. */
export interface ImageObject {
  id: string;
  type: 'image';
  asset: string;
  /** The file's name, shown in the timeline. */
  name: string;
  position: [number, number];
  scale: number;
  /** Common to all objects; a picture does not use it. */
  color: string;
}

export type SlideObject = MathObject | TextObject | FigureObject | ImageObject;
export type ObjectKind = SlideObject['type'];

/** The LaTeX source of an object, whatever its kind ('' for a picture). */
export function objectSource(o: SlideObject): string {
  return o.type === 'math' ? o.latex : o.type === 'text' ? o.text : o.type === 'figure' ? o.tikz : '';
}

export interface FigurePreview {
  errors: LatexError[];
  svg: string | null;
  width_pt: number;
  height_pt: number;
}

export interface TimelineItem {
  id: string;
  effect: string;
  target: string;
  start: number;
  duration: number;
  easing: string;
  /** `into`: for a transform, the object this one becomes. */
  params: { color?: string | null; shift?: string; scale?: number | null; into?: string | null };
}

export interface AudioClip {
  id: string;
  asset: string;
  start: number;
  trim: number;
  duration: number;
  volume: number;
}

export interface Slide {
  id: string;
  title: string;
  notes: string;
  objects: SlideObject[];
  timeline: TimelineItem[];
  audio: AudioClip[];
  duration: 'auto' | number;
}

export type Aspect = '16:9' | '9:16';
export type Resolution = '720p' | '1080p';

export interface ProjectDocument {
  version: 1;
  settings: { aspect: Aspect; resolution: string; fps: number; background: string };
  slides: Slide[];
}

export interface Asset {
  id: string;
  project_id: string;
  name: string;
  kind: 'audio' | 'image';
  /** Seconds, 0 for a picture. */
  duration: number;
  /** Pixels, 0 for audio. */
  width: number;
  height: number;
  size: number;
  created_at: string;
  url: string;
}

export interface ImportIssue {
  code: string;
  line: number;
  detail: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  visibility: Visibility;
  owner_id: number;
  owner_name: string;
  is_owner: boolean;
  revision: number;
  updated_at: string;
  aspect: Aspect;
}

export interface Project extends ProjectSummary {
  document: ProjectDocument;
}

export type RenderStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface RenderJob {
  id: string;
  project_id: string;
  kind: 'slide' | 'export';
  slide_id: string;
  quality: string;
  progress: number;
  status: RenderStatus;
  error: string | null;
  video_url: string | null;
  queue_position: number | null;
}

export interface LatexError {
  code: string;
  position: number;
  detail: string;
}

export interface Invite {
  id: number;
  email: string | null;
  role: string;
  created_at: string;
  expires_at: string;
  used: boolean;
  token: string | null;
}

export interface AdminUser {
  id: number;
  email: string;
  display_name: string;
  role: 'admin' | 'tutor';
  is_active: boolean;
  created_at: string;
  /** The main admin: other admins cannot demote, deactivate or reset it. */
  is_main_admin: boolean;
}

export type Role = 'admin' | 'tutor';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public detail: unknown,
  ) {
    super(code);
  }
}

/** A PDF being turned into Maniroc LaTeX. */
export interface Conversion {
  id: string;
  status: 'running' | 'done' | 'failed';
  stage: 'reading' | 'checking' | 'correcting';
  error: string | null;
  latex: string | null;
  /** What still stops the import, when the corrections were not enough. */
  issues: ImportIssue[];
  /** How many figures do not compile. */
  figures: number;
  /** How many could not be tried. */
  unchecked: number;
}

/** What an admin sees of a conversion: never the PDF nor the LaTeX. */
export interface ConversionRecord {
  id: string;
  user_name: string;
  user_email: string;
  file_name: string;
  instructions: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  /** Why it failed, or 'not_importable': done, with errors left to correct. */
  error: string | null;
  /** The AI models that answered. */
  models: string[];
  tokens: number;
  created_at: string;
}

export interface ConversionInfo {
  enabled: boolean;
  /** Who receives the PDF. */
  service: string;
  daily_limit: number;
  remaining: number;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: { headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'X-Maniroc': '1', ...options.headers };
  const raw = body instanceof Blob;
  if (body !== undefined) headers['Content-Type'] = raw ? body.type || 'application/octet-stream' : 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      credentials: 'same-origin',
      signal: options.signal,
    });
  } catch {
    throw new ApiError(0, 'network', null);
  }
  if (res.status === 204) return undefined as T;
  let cut = false;
  const data = await res.json().catch(() => {
    cut = true;
    return null;
  });
  if (res.ok && cut) throw new ApiError(0, 'network', null); // the connection dropped mid-answer
  if (!res.ok) {
    const d = data?.detail;
    const code = typeof d === 'string' ? d : typeof d?.code === 'string' ? d.code : `http_${res.status}`;
    throw new ApiError(res.status, code, d);
  }
  return data as T;
}

export const api = {
  me: () => request<User>('GET', '/api/auth/me'),
  login: (email: string, password: string) => request<User>('POST', '/api/auth/login', { email, password }),
  logout: () => request<void>('POST', '/api/auth/logout'),
  updateMe: (patch: { display_name?: string }) => request<User>('PATCH', '/api/auth/me', patch),
  inviteInfo: (token: string) => request<{ email: string | null }>('GET', `/api/auth/invite/${encodeURIComponent(token)}`),
  register: (body: { token: string; email: string; display_name: string; password: string; locale: Locale }) =>
    request<User>('POST', '/api/auth/register', body),
  resetInfo: (token: string) => request<{ email: string }>('GET', `/api/auth/reset/${encodeURIComponent(token)}`),
  resetPassword: (token: string, password: string) => request<User>('POST', '/api/auth/reset', { token, password }),

  projects: (scope: 'mine' | 'team' | 'all' = 'all') => request<ProjectSummary[]>('GET', `/api/projects?scope=${scope}`),
  createProject: (title: string, aspect: Aspect) => request<Project>('POST', '/api/projects', { title, aspect }),
  importProject: (body: { latex: string; title?: string; aspect?: Aspect }) =>
    request<Project>('POST', '/api/projects/import', body),
  conversionInfo: () => request<ConversionInfo>('GET', '/api/conversions'),
  convertPdf: (file: File, aspect: Aspect, instructions: string, signal: AbortSignal) =>
    request<Conversion>('POST', `/api/conversions?aspect=${encodeURIComponent(aspect)}`, file, {
      headers: {
        'X-Instructions': encodeURIComponent(instructions),
        'X-File-Name': encodeURIComponent([...file.name].slice(0, 200).join('')),
      },
      signal,
    }),
  conversion: (id: string) => request<Conversion>('GET', `/api/conversions/${id}`),
  /** Stops the user's conversion, even one whose id has not come back yet. */
  cancelConversion: () => request<void>('DELETE', '/api/conversions'),
  project: (id: string) => request<Project>('GET', `/api/projects/${id}`),
  updateProject: (
    id: string,
    body: { revision: number; title?: string; visibility?: Visibility; document?: ProjectDocument },
  ) => request<Project>('PUT', `/api/projects/${id}`, body),
  deleteProject: (id: string) => request<void>('DELETE', `/api/projects/${id}`),

  render: (projectId: string, slideId: string, quality: 'draft' | 'final' = 'draft') =>
    request<RenderJob>('POST', `/api/projects/${projectId}/renders`, { slide_id: slideId, quality }),
  renderStatus: (jobId: string) => request<RenderJob>('GET', `/api/renders/${jobId}`),
  cancelRender: (jobId: string) => request<RenderJob>('POST', `/api/renders/${jobId}/cancel`),
  exportProject: (projectId: string, resolution: Resolution) =>
    request<RenderJob>('POST', `/api/projects/${projectId}/exports`, { resolution }),
  latestExport: (projectId: string) => request<RenderJob | null>('GET', `/api/projects/${projectId}/exports/latest`),

  assets: (projectId: string) => request<Asset[]>('GET', `/api/projects/${projectId}/assets`),
  uploadAsset: (projectId: string, file: Blob, name: string) =>
    request<Asset>('POST', `/api/projects/${projectId}/assets?name=${encodeURIComponent(name.slice(0, 120))}`, file),
  uploadImage: (projectId: string, file: Blob, name: string) =>
    request<Asset>('POST', `/api/projects/${projectId}/images?name=${encodeURIComponent([...name].slice(0, 120).join(''))}`, file),
  deleteAsset: (assetId: string) => request<void>('DELETE', `/api/assets/${assetId}`),

  figurePreview: (tikz: string, color: string) => request<FigurePreview>('POST', '/api/latex/figure', { tikz, color }),
  checkLatex: (latex: string, mode: ObjectKind = 'math') =>
    request<{ errors: LatexError[] }>('POST', '/api/latex/check', { latex, mode }),

  invites: () => request<Invite[]>('GET', '/api/admin/invites'),
  createInvite: (body: { email?: string; days: number; role: Role }) => request<Invite>('POST', '/api/admin/invites', body),
  revokeInvite: (id: number) => request<void>('DELETE', `/api/admin/invites/${id}`),
  users: () => request<AdminUser[]>('GET', '/api/admin/users'),
  updateUser: (id: number, patch: { is_active?: boolean; role?: Role }) => request<AdminUser>('PATCH', `/api/admin/users/${id}`, patch),
  conversions: (limit: number) =>
    request<{ items: ConversionRecord[]; more: boolean }>('GET', `/api/admin/conversions?limit=${limit}`),
  createResetLink: (id: number) =>
    request<{ token: string; expires_at: string }>('POST', `/api/admin/users/${id}/reset-link`),
};
