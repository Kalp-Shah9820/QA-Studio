import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentStep, TcAgentResult } from '@qa-studio/engine';
import { defaults } from './data';
import type { Coverage, Preferences, Server } from './data';

export class ApiError extends Error {
  constructor(message: string, readonly coverage?: Coverage) { super(message); }
}
export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await fetch('/api' + path, {
    method, cache: 'no-store',
    ...(body instanceof FormData ? { body } : body === undefined ? {} :
      { headers: { 'Content-Type':'application/json' }, body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    const details = Array.isArray(error.details)
      ? error.details.map((d: string | {message: string}) => typeof d === 'string' ? d : d.message).join('\n')
      : error.details;
    throw new ApiError([error.error || 'Cannot reach the QA Studio API. Check that it is running.', details].filter(Boolean).join('\n'), error.coverage);
  }
  return res.headers.get('content-type')?.includes('application/json') ? res.json() : await res.text() as T;
}
export const useGet = <T,>(path: string, enabled = true, poll?: number) => useQuery({
  queryKey:[path], queryFn: () => api<T>(path), enabled, refetchInterval: poll ?? false, retry: false,
});
export function useAction() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: (fn: () => Promise<void>) => fn(),
    onSuccess: () => cache.invalidateQueries(),
  });
}
export interface Entry {
  type: string; at?: string; url?: string; label?: string; name?: string; detail?: string; text?: string;
  model?: string | null; status?: string; message?: string; error?: string; reason?: string;
  ms?: number; promptTokens?: number; completionTokens?: number;
  record?: {tool: string; args: object; text: string; ms: number; ok: boolean};
  step?: AgentStep; result?: TcAgentResult; tcId?: string; title?: string; total?: number;
  done?: number; line?: string; browser?: string; itemId?: string; item?: string; durationMs?: number;
}

export function useStream(path: string) {
  const cache = useQueryClient();
  const [events,setEvents] = useState<Entry[]>([]);
  const [offline,setOffline] = useState(false);
  useEffect(() => {
    setEvents([]);
    setOffline(false);
    if (!path) return;
    const source = new EventSource('/api' + path + '/stream');
    source.onopen = () => setOffline(false);
    source.onerror = () => setOffline(true);
    let buffer: Entry[] = [];
    let frame = 0;
    source.onmessage = e => {
      const event: Entry = JSON.parse(e.data);
      buffer.push(event);
      if (!frame) frame = requestAnimationFrame(() => {
        const batch = buffer;
        buffer = [];
        frame = 0;
        setEvents(old => old.concat(batch));
      });
      if (event.type === 'done') {
        source.close();
        void cache.invalidateQueries();
      }
    };
    return () => { source.close(); cancelAnimationFrame(frame); };
  }, [path, cache]);
  return {events, offline, done: events.find(e => e.type === 'done')};
}

const Storage = createContext<{
  server: Server; prefs: Preferences; save: (p: Preferences) => void;
} | null>(null);
export const useStudio = () => useContext(Storage)!;
const key = 'qa-studio:preferences:1';
export function Studio({server, children}: {server: Server; children: ReactNode}) {
  const [prefs, setPrefs] = useState<Preferences>(() => {
    try {
      const saved = {...defaults(server), ...JSON.parse(localStorage.getItem(key) || '{}')};
      if (!server.sites.includes(saved.site)) saved.site = server.site;
      return saved;
    }
    catch { return defaults(server); }
  });
  function save(p: Preferences) {
    localStorage.setItem(key, JSON.stringify(p));
    setPrefs(p);
  }
  return <Storage.Provider value={{server, prefs, save}}>{children}</Storage.Provider>;
}
