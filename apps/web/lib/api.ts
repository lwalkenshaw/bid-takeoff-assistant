import type { BidDocument, SearchResult, SpecAnswer } from '@bta/shared';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export type DocumentSummary = Omit<BidDocument, 'pages' | 'items'> & {
  pageCount: number;
  itemCount: number;
  flaggedCount: number;
};

export class ApiError extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: init?.body instanceof FormData ? init.headers : { 'content-type': 'application/json', ...init?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = Array.isArray(body.message) ? body.message.join('; ') : body.message ?? `HTTP ${res.status}`;
    throw new ApiError(msg);
  }
  return body as T;
}

export const api = {
  list: () => request<DocumentSummary[]>('/documents'),
  get: (id: string) => request<BidDocument>(`/documents/${id}`),
  upload: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<BidDocument>('/documents', { method: 'POST', body: form });
  },
  reextract: (id: string) => request<BidDocument>(`/documents/${id}/extract`, { method: 'POST' }),
  updateItem: (id: string, itemId: string, patch: Record<string, unknown>) =>
    request<BidDocument>(`/documents/${id}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  approveItem: (id: string, itemId: string, note?: string) =>
    request<BidDocument>(`/documents/${id}/items/${itemId}/approve`, { method: 'POST', body: JSON.stringify({ note }) }),
  rejectItem: (id: string, itemId: string, note?: string) =>
    request<BidDocument>(`/documents/${id}/items/${itemId}/reject`, { method: 'POST', body: JSON.stringify({ note }) }),
  approveTakeoff: (id: string) => request<BidDocument>(`/documents/${id}/approve`, { method: 'POST' }),
  sync: (id: string) => request<BidDocument>(`/documents/${id}/sync`, { method: 'POST' }),
  search: (id: string, q: string) => request<SearchResult>(`/documents/${id}/search?q=${encodeURIComponent(q)}`),
  ask: (id: string, question: string) =>
    request<SpecAnswer>(`/documents/${id}/ask`, { method: 'POST', body: JSON.stringify({ question }) }),
  pdfUrl: (id: string) => `${API_URL}/documents/${id}/pdf`,
  pageImageUrl: (id: string, page: number) => `${API_URL}/documents/${id}/pages/${page}/image`,
};

export const BUSY_STATUSES = new Set(['ingesting', 'extracting']);
