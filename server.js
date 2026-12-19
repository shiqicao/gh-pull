import { validateReviewerChange } from './reviewer-management.js';
import { publicAssets } from './public-assets.js';
import { createSavedViewsStore, rankSavedViews } from './saved-views.js';
import { isSea, getAsset } from 'node:sea';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { toGitHubQuery, repositoryScope } from './public/query.js';
import { createGitHub, ApiError, validateTitleUpdate, validateDraftUpdate, validateMerge, validateReviewDismissal, validateClose, validateComment } from './github.js';
import { cachedRequest } from './request-cache.js';
import { createUpdateCheck } from './extension-updates.js';

const assets = new Map(publicAssets.filter(([, type]) => type).map(([file, type]) =>
  [file === 'index.html' ? '/' : `/${file}`, [file, type]]));

const mutations = new Map([
  ['/api/pulls/comment', { method: 'addComment', validate: validateComment, maxBytes: 32768, unavailable: 'Commenting is unavailable.' }],
  ['/api/pulls/reviewers', { method: 'changeReviewer', validate: validateReviewerChange, unavailable: 'Reviewer management is unavailable.' }],
  ['/api/pulls/close', { method: 'closePull', validate: validateClose, unavailable: 'Closing PRs is unavailable.' }],
  ['/api/pulls/reopen', { method: 'reopenPull', validate: validateDraftUpdate, unavailable: 'Reopening PRs is unavailable.' }],
  ['/api/pulls/revoke', { method: 'dismissReview', validate: validateReviewDismissal, unavailable: 'Review revocation is unavailable.' }],
  ['/api/pulls/title', { method: 'updateTitle', validate: validateTitleUpdate, unavailable: 'Title editing is unavailable.' }],
  ['/api/pulls/draft', { method: 'convertToDraft', validate: validateDraftUpdate, unavailable: 'Status changes are unavailable.' }],
  ['/api/pulls/ready', { method: 'markReadyForReview', validate: validateDraftUpdate, unavailable: 'Status changes are unavailable.' }],
  ['/api/pulls/merge', { method: 'merge', validate: validateMerge, unavailable: 'Status changes are unavailable.' }],
]);

export function createApp({ savedViews = createSavedViewsStore(), list = createGitHub(), updateTitle = list.updateTitle, convertToDraft = list.convertToDraft, markReadyForReview = list.markReadyForReview, merge = list.merge, dismissReview = list.dismissReview, closePull = list.closePull, reopenPull = list.reopenPull, changeReviewer = list.changeReviewer, addComment = list.addComment, config = { mode: 'local' }, localControl } = {}) {
  if (config.mode !== 'local' || (process.env.AUTH_MODE && process.env.AUTH_MODE !== 'local')) throw new Error('Hosted authentication is no longer supported. Run gh pull locally.');
  const build = localControl?.version;
  const checkUpdate = createUpdateCheck(build);
  const version = build ? { label: build, url: build.startsWith('v') ? `https://github.com/shiqicao/gh-pull/releases/tag/${encodeURIComponent(build)}` : null } : null;
  const localCache = new Map();
  const subscribers = new Map();
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const host = req.headers.host ?? '';
    const origin = `http://${host}`;
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return send(403, { error: 'Invalid request host.' });
    let url;
    try { url = new URL(req.url, origin); }
    catch { return send(400, { error: 'Invalid request URL.' }); }
    if (url.origin !== origin) return send(403, { error: 'Invalid request origin.' });
    if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') return send(403, { error: 'Same-origin requests only.' });
    if (localControl && url.pathname === '/api/cli') {
      if (req.headers.authorization !== `Bearer ${localControl.token}`) return send(403, { error: 'Invalid control token.' });
      if (!['GET', 'POST'].includes(req.method)) return send(405, { error: 'Method not allowed.' });
      send(200, { app: 'gh-pull', version: localControl.version });
      if (req.method === 'POST') res.once('finish', () => localControl.stop().catch(() => { process.exitCode = 1; }));
      return;
    }
    try {
      if (build && req.method === 'GET' && url.pathname === '/api/updates') return send(200, { update: await checkUpdate() });
      if (req.method === 'GET' && url.pathname === '/api/session') return send(200, { mode: 'local', authenticated: true, ...(version && { version }) });
      const activeList = list;
      const cache = localCache;
      if (['/api/saved-views', '/api/quick-comments'].includes(url.pathname)) {
        if (!['GET', 'POST'].includes(req.method)) return send(405, { error: 'Method not allowed.' });
        let input;
        if (req.method === 'POST') {
          if (req.headers.origin !== origin) return send(403, { error: 'Same-origin requests only.' });
          if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return send(415, { error: 'Expected application/json.' });
          const chunks = []; let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > (url.pathname === '/api/quick-comments' ? 32768 : 8192)) throw new ApiError('Request body is too large.', 413);
            chunks.push(chunk);
          }
          try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { throw new ApiError('Invalid JSON body.', 400); }
        }
        if (!activeList.viewer) throw new ApiError('Could not identify the GitHub account.', 503);
        const account = await activeList.viewer();
        if (input && input.account !== account) throw new ApiError('GitHub account changed. Reopen Views and try again.', 409);
        if (url.pathname === '/api/quick-comments') return send(200, { account, presets: req.method === 'GET' ? await savedViews.quickComments(account) : await savedViews.changeQuickComment(account, input) });
        return send(200, { account, views: req.method === 'GET' ? rankSavedViews(await savedViews.list(account)) : await savedViews.change(account, input) });
      }
      const mutation = mutations.get(url.pathname);
      if (req.method === 'PATCH' && mutation) {
        if (req.headers.origin !== origin) return send(403, { error: 'Same-origin requests only.' });
        if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return send(415, { error: 'Expected application/json.' });
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > (mutation.maxBytes ?? 8192)) throw new ApiError('Request body is too large.', 413);
          chunks.push(chunk);
        }
        let input;
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ApiError('Invalid JSON body.', 400); }
        input = mutation.validate(input);
        const actions = { merge, convertToDraft, markReadyForReview, updateTitle, dismissReview, closePull, reopenPull, changeReviewer, addComment };
        return await handleMutation(input, mutation, actions, cache, subscribers, send);
      }
      if (req.method !== 'GET') return send(405, { error: 'Method not allowed.' });
      if (url.pathname === '/api/events') {
        return handleEvents(res, cache, subscribers);
      }
      if (url.pathname === '/api/pulls/reviewers') {
        if (!activeList.reviewerSuggestions) throw new ApiError('Reviewer search is unavailable.', 503);
        return send(200, await activeList.reviewerSuggestions(url.searchParams.get('id'), url.searchParams.get('q') ?? ''));
      }
      if (url.pathname === '/api/repositories') {
        let scope;
        try { scope = repositoryScope(url.searchParams.get('q') ?? ''); }
        catch (error) { return send(400, { error: error.message }); }
        if (!activeList.repositories) return send(200, { repositories: [], limited: false });
        return send(200, await cachedRequest(cache, `repositories:${JSON.stringify(scope)}`,
          () => activeList.repositories(scope), { ttl: 5 * 60_000 }));
      }
      if (['/api/pulls/watch', '/api/pulls/readiness', '/api/pulls/status', '/api/pulls/review-counts'].includes(url.pathname)) {
        return await handleStatus(url, activeList, cache, send);
      }
      if (url.pathname === '/api/pulls') {
        return await handleList(url, activeList, cache, send);
      }
      return await serveAsset(url, res, send);
    } catch (error) {
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      send(error instanceof ApiError ? error.status : 500, { error: error instanceof ApiError ? error.message : 'Something went wrong. Please retry.' });
    }
  });
}

async function handleMutation(input, mutation, actions, cache, subscribers, send) {
  const mutate = actions[mutation.method];
  if (!mutate) throw new ApiError(mutation.unavailable, 503);
  const result = await mutate(input);
  cache.clear();
  for (const stream of subscribers.get(cache) ?? []) stream.write('event: invalidate\ndata: {}\n\n');
  return send(200, result);
}

function handleEvents(res, cache, subscribers) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
  res.write(': connected\n\n');
  const streams = subscribers.get(cache) ?? new Set();
  subscribers.set(cache, streams); streams.add(res);
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25_000);
  res.on('close', () => {
    clearInterval(heartbeat); streams.delete(res);
    if (!streams.size) subscribers.delete(cache);
  });
}

async function handleStatus(url, activeList, cache, send) {
  const ids = url.searchParams.getAll('id');
  if (!ids.length || ids.length > 50 || ids.some(id => !id.trim() || id.length > 200)) return send(400, { error: 'Provide 1–50 valid PR IDs.' });
  const kind = url.pathname.endsWith('/watch') ? 'watch' : url.pathname.endsWith('/review-counts') ? 'reviewCounts' : url.pathname.endsWith('/status') ? 'status' : 'mergeReadiness';
  if (!activeList[kind]) return send(200, { items: [] });
  const key = `${kind}:${JSON.stringify([...new Set(ids)].sort())}`;
  return send(200, await cachedRequest(cache, key, async () => {
    const result = await activeList[kind](ids);
    // A node refresh can reveal changes before search's cached page expires.
    // Reconcile query membership through a fresh search on the next list read.
    if (kind === 'status') for (const cachedKey of cache.keys()) {
      if (cachedKey.startsWith('list:')) cache.delete(cachedKey);
    }
    return result;
  }, { ttl: kind === 'reviewCounts' ? 60_000 : kind === 'status' ? 10_000 : 1000 }));
}

async function handleList(url, activeList, cache, send) {
  const scope = url.searchParams.get('scope') ?? 'authored';
  const state = url.searchParams.get('state') ?? 'open';
  const cursor = url.searchParams.get('cursor') || null;
  if (!['authored', 'involved', 'review'].includes(scope) || !['open', 'all', 'merged', 'closed'].includes(state) || (cursor?.length ?? 0) > 1000) {
    return send(400, { error: 'Invalid filter or cursor.' });
  }
  let query;
  if (url.searchParams.has('q')) {
    try { query = toGitHubQuery(url.searchParams.get('q')); }
    catch (error) { return send(400, { error: error.message }); }
  }
  const key = `list:${JSON.stringify(query === undefined ? [scope, state, cursor] : ['query', query, cursor])}`;
  const options = query === undefined ? { scope, state, cursor } : { query, cursor };
  if (activeList.dependencyParents) options.deferParents = true;
  const page = await cachedRequest(cache, key, () => activeList(options),
    { ttl: 25_000, force: url.searchParams.get('refresh') === '1' });
  if (!activeList.dependencyParents) return send(200, page);
  if (url.searchParams.has('parents')) {
    const resolved = await activeList.dependencyParents(page.items);
    return send(200, { viewer: page.viewer, items: resolved.map(({ id, baseBranch, dependencyParent, baseHasNoPull }) => ({ id, baseBranch, dependencyParent, baseHasNoPull })) });
  }
  return send(200, { ...page, deferredParents: page.items.some(p => ['OPEN', 'DRAFT'].includes(p.status) && !p.dependencyParent && p.baseBranch && p.baseBranch !== p.defaultBranch) });
}

async function serveAsset(url, res, send) {
  const asset = assets.get(url.pathname);
  if (!asset) return send(404, { error: 'Not found.' });
  let body = isSea() ? Buffer.from(getAsset(`public/${asset[0]}`)) : await readFile(new URL(`./public/${asset[0]}`, import.meta.url));
  if (url.pathname === '/') {
    // CodeMirror mounts nonce-authorized style sheets. Browsers also copy
    // token colors into style attributes while editing contenteditable text.
    // Allow those attributes only; scripts and style sheets stay restricted.
    const nonce = randomBytes(18).toString('base64');
    res.setHeader('Content-Security-Policy', res.getHeader('Content-Security-Policy').replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'; style-src-attr 'unsafe-inline'`));
    body = body.toString('utf8').replace('STYLE_NONCE', nonce);
  }
  if (asset[1].startsWith('font/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.writeHead(200, { 'Content-Type': asset[1].startsWith('font/') ? asset[1] : `${asset[1]}; charset=utf-8` });
  res.end(body);
}

if (!isSea() && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp();
  app.on('error', error => { console.error(`Could not start gh-pull: ${error.message}`); process.exitCode = 1; });
  app.listen(port, '127.0.0.1', () => console.log(`gh-pull → http://127.0.0.1:${app.address().port}`));
}
