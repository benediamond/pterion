// Where finished runs go and where the leaderboards come from.
//
// A run is { id, surgery, rules, player: 'human' | 'agent', github_id, github_login, github_name,
// avatar_url, model, score, health, seconds, outcome, at }. Identity is derived server-side from
// the signed-in GitHub session cookie or a scoped agent run token—never trusted from client input.

import { SCORES } from '../config.js';
import { RULES } from './score.js';

const KEY = 'pterion-runs';
export const shared = !!SCORES;

function kept() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}
export async function keep(run, evidence) {
  const row = { id: crypto.randomUUID(), at: new Date().toISOString(), ...run };
  try { await shelf('readwrite', (s) => s.put(evidence, row.id)); row.film = true; } catch (err) { console.warn('The recording could not be kept', err); }
  try { localStorage.setItem(KEY, JSON.stringify([...kept(), row].slice(-500))); } catch (err) { console.warn('The run could not be kept', err); }
  return row;
}

/** The recordings of runs kept in this browser, by run id. */
function shelf(mode, act) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('pterion-compete', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('evidence');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('evidence', mode), ask = act(tx.objectStore('evidence'));
      tx.oncomplete = () => { open.result.close(); resolve(ask.result); };
      tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error); };
    };
  });
}

/** One run with its evidence, which holds the recording (see film.js). */
export async function load(id) {
  if (!shared) {
    const run = kept().find((r) => r.id === id);
    const evidence = run && await shelf('readonly', (s) => s.get(id));
    if (!evidence) throw new Error('it is not kept in this browser');
    return { run, evidence };
  }
  const res = await fetch(`${SCORES}/runs/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(res.status === 404 ? 'there is no such run' : `the leaderboard answered ${res.status}`);
  const { run, evidence } = await res.json();
  return { run, evidence: await unpack(evidence) };
}

const order = (a, b) => b.score - a.score || (a.outcome !== 'completed') - (b.outcome !== 'completed') || a.seconds - b.seconds;

/** The runs of one operation, best first. `player` is 'human', 'agent' or 'both'. */
export async function leaderboard(surgery, player = 'both') {
  if (!shared) {
    return kept().filter((r) => r.surgery === surgery && r.rules === RULES && (player === 'both' || r.player === player)).sort(order).slice(0, 100);
  }
  const res = await fetch(`${SCORES}/runs?${new URLSearchParams({ surgery, player, rules: RULES })}`);
  if (!res.ok) throw new Error(`The leaderboard answered ${res.status}`);
  return (await res.json()).runs.map((r) => ({ ...r, film: true }));
}

/**
 * Put a run on the leaderboard. `evidence` (the tool log and the bone that was removed) goes with
 * it, so that a score can be checked or worked out again later. Returns the row as stored.
 *
 * Authentication:
 * - Human runs (and agents inside a signed-in browser) use the same-origin HttpOnly session cookie
 *   plus `X-CSRF-Token`.
 * - Agents in an isolated browser pass their short-lived scoped `agentToken` via `Authorization: Bearer`.
 * In both cases the server derives `github_id` / `github_login` from the verified credential rather
 * than accepting a self-reported username.
 */
export async function submit(run, evidence, { csrf = '', agentToken = '' } = {}) {
  if (!shared) return keep(run, evidence);
  // Strip display-only identity fields before sending to the backend; the server stamps them.
  const { github_id, github_login, github_name, avatar_url, ...payload } = run;
  const headers = { 'Content-Type': 'application/json' };
  const opts = { method: 'POST', headers, body: JSON.stringify({ ...payload, evidence: await pack(evidence) }) };
  if (agentToken) {
    headers.Authorization = `Bearer ${agentToken}`;
  } else {
    opts.credentials = 'same-origin';
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  const res = await fetch(`${SCORES}/runs`, opts);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `The leaderboard answered ${res.status}`);
  return res.json();
}

/** JSON, gzipped, as base64. */
async function pack(value) {
  const zipped = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream('gzip'));
  return base64(new Uint8Array(await new Response(zipped).arrayBuffer()));
}
const MOST = 64e6; // bytes a recording may unpack to: it comes from someone else
async function unpack(text) {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MOST) { reader.cancel(); throw new Error('the recording is too large'); }
    parts.push(value);
  }
  return JSON.parse(await new Blob(parts).text());
}
export function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}
