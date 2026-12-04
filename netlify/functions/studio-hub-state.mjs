import { createHash, timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';

const key = 'state';
const emptyState = { surveys: [], homes: [], materials: [], quarters: {} };
const headers = { 'Cache-Control': 'no-store' };
const maxBytes = 1_800_000;

function authorized(request, password) {
  const cookie = (request.headers.get('cookie') || '').split(';')
    .map(part => part.trim()).find(part => part.startsWith('austin_studio_dashboard_auth='));
  const token = cookie?.slice('austin_studio_dashboard_auth='.length);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(token, 'hex'), createHash('sha256').update(password).digest());
}

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const text = value => typeof value === 'string';
const types = ['Design Experience', 'Move-in'];
const materials = ['Brick', 'Trim', 'Siding'];

function validState(state) {
  if (!object(state) || !object(state.quarters) ||
    !['surveys', 'homes', 'materials'].every(key => Array.isArray(state[key]))) return false;
  return state.surveys.every(row => object(row) && text(row.id) && text(row.consultant) && text(row.address) &&
      date(row.date) && types.includes(row.type) && (row.score == null ||
        Number.isSafeInteger(row.score) && row.score >= 0 && row.score <= 100000000)) &&
    state.homes.every(row => object(row) && ['id', 'address', 'community', 'plan', 'elevation'].every(key => text(row[key])) &&
      materials.every(key => row[key] == null || text(row[key]))) &&
    state.materials.every(row => object(row) && text(row.id) && text(row.name) && materials.includes(row.type)) &&
    Object.entries(state.quarters).every(([year, periods]) => /^\d{4}$/.test(year) && object(periods) &&
      Object.entries(periods).every(([type, quarters]) => [...types, 'Response Rate'].includes(type) &&
        Array.isArray(quarters) && quarters.length <= 4 && quarters.every(quarter =>
          object(quarter) && ((!quarter.start && !quarter.end) || (date(quarter.start) && date(quarter.end) && quarter.start <= quarter.end)))));
}

export async function handleStudioState(request, { password, openStore }) {
  const fail = (message, status) => new Response(message, { status, headers });
  if (!password) return fail('Dashboard authentication is not configured.', 503);
  if (!authorized(request, password)) return fail('Sign in to the Studio Hub to access these records.', 401);
  if (!['GET', 'PUT'].includes(request.method)) return fail('Method not allowed.', 405);

  let input;
  if (request.method === 'PUT') {
    if (request.headers.get('origin') !== new URL(request.url).origin ||
      !request.headers.get('content-type')?.startsWith('application/json')) return fail('Invalid request origin or format.', 403);
    if (Number(request.headers.get('content-length')) > maxBytes) return fail('The records exceed the storage limit.', 413);
    try {
      const body = await request.text();
      if (Buffer.byteLength(body) > maxBytes) return fail('The records exceed the storage limit.', 413);
      input = JSON.parse(body);
    } catch {
      return fail('Invalid JSON.', 400);
    }
    if (!Number.isSafeInteger(input?.revision) || input.revision < 0 || !validState(input.state)) {
      return fail('Invalid Studio Hub records.', 400);
    }
  }

  try {
    const store = openStore();
    const current = await store.getWithMetadata(key, { type: 'json' });
    if (request.method === 'GET') {
      return Response.json(current?.data || { revision: 0, state: emptyState }, { headers });
    }
    const revision = current?.data?.revision ?? 0;
    const conflict = () => fail('The records changed in another session. Refresh and try again.', 409);
    if (input.revision !== revision || (current && !current.etag)) return conflict();
    const result = await store.setJSON(key, { revision: revision + 1, state: input.state },
      current ? { onlyIfMatch: current.etag } : { onlyIfNew: true });
    if (!result.modified) return conflict();
    return Response.json({ revision: revision + 1 }, { headers });
  } catch (error) {
    console.error('Studio Hub storage failed', error);
    return fail('Studio Hub storage is temporarily unavailable.', 503);
  }
}

export default request => handleStudioState(request, {
  password: process.env.PROTECTED_PAGE_PASSWORD,
  openStore: () => getStore({ name: 'austin-studio-hub', consistency: 'strong' })
});
