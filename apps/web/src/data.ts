import type { IngestResult, RunResults, Theme } from '@qa-studio/engine';

export interface Item {
  id: string;
  title: string | null;
  kind: string;
  artifacts: { type: string; theme: string; approvedAt: string | null }[];
}
export type Detail = { item: Item; ingest: IngestResult };
export type StepProps = Detail & {theme: Theme};
export interface Session {
  env: string;
  id: string;
  itemId: string;
  theme: Theme;
  createdAt: string;
  model: string | null;
  status: string;
}
export interface Run {
  id: string;
  env: string;
  itemIds: string[];
  theme: string;
  browsers: string[];
  status: string;
  createdAt: string;
  error: string | null;
  summary: (Pick<RunResults,'totals'|'tcTotals'|'durationMs'> & { bugsOn: string[] }) | null;
}
export type Report = Run & Pick<RunResults,'tests'|'tcs'>;
export type Test = Report['tests'][number];
export type Case = Report['tcs'][number];
export type Coverage = Awaited<ReturnType<typeof import('@qa-studio/engine').gate>>['coverage'];
export type Server = {site: string; sites: string[]; browsers: string[]; model: string; temperature: number; baseUrl: string};
export type Preferences = {
  theme: Theme; site: string; useLlm: boolean; model: string; temperature: number;
  headed: boolean; showDiscovery: boolean; browsers: string[]; reviewer: string;
};
export function defaults(server: Server): Preferences {
  return {theme: 'classic', site:server.site, useLlm: true, model: server.model, temperature: server.temperature,
    headed: false, showDiscovery: false, browsers: ['chromium'], reviewer: 'QA reviewer'};
}
export const active = (status?: string) => status === 'queued' || status === 'running';
export const date = (iso: string) => new Date(iso).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
export const elapsed = (ms: number) => ms < 1000 ? ms + ' ms' : ms < 60000 ? (ms/1000).toFixed(1) + ' s' : Math.floor(ms/60000) + 'm ' + Math.floor(ms%60000/1000) + 's';
export const runName = (r: Run) => r.itemIds.length === 1 ? r.itemIds[0]!.replaceAll('_',' ') : r.itemIds.length + ' items';
export const title = (item: Item) => item.title || item.id;
export const link = (id: string, theme: Theme, step = 'ingest') => '/items/' + id + '/' + theme + '/' + step;
export function stages(item: Item, theme: Theme) {
  const a = item.artifacts.filter(x => x.theme === theme);
  const has = (type: string) => a.some(x => x.type === type);
  const approved = a.some(x => x.type === 'contract' && x.approvedAt);
  return {discovered: has('evidence'), contract: has('contract'), approved, generated: approved && has('spec') && has('data')};
}
export function rate(t: {passed: number; tests: number}) {
  return t.tests ? Math.round(1000 * t.passed / t.tests) / 10 : null;
}
export function compare(a: Case[], b: Case[]) {
  const key = (t: Case) => JSON.stringify([t.itemId,t.theme,t.browser,t.tcId]);
  const before = new Map(a.map(t => [key(t),t]));
  const after = new Map(b.map(t => [key(t),t]));
  return Array.from(new Set([...before.keys(),...after.keys()])).flatMap(k => {
    const x = before.get(k), y = after.get(k);
    return x?.status === y?.status ? [] : [{key:k, row:(y ?? x)!, from:x?.status, to:y?.status}];
  });
}
