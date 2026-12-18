'use strict';
/*
 * A tiny in-memory stand-in for the parts of the GitHub REST API that
 * js/github.js uses, so tests never touch the network. Made-up data only.
 *
 *   const gh = fakeGitHub({ owner: 'club', repo: 'data', token: 'tok', files: { 'members.json': '{}' } });
 *   gh.fetch(url, init)            a fetch() replacement
 *   gh.handle(method, url, headers, body)   same thing as { status, json }, for Playwright's route.fulfill
 *   gh.commits / gh.head()         inspect what was committed
 */
function fakeGitHub(opts) {
  const { owner, repo, token } = opts;
  const branch = opts.branch || 'main';
  let counter = 0;
  const sha = () => (++counter).toString(16).padStart(40, '0');
  const commits = new Map(); // sha -> { sha, tree: sha, parent, message, files: Map }
  const trees = new Map(); // sha -> Map(path -> text)
  let headSha = null;

  function addCommit(files, parent, message) {
    const treeSha = sha();
    trees.set(treeSha, files);
    const c = { sha: sha(), tree: treeSha, parent, message, files };
    commits.set(c.sha, c);
    return c;
  }
  if (!opts.empty) headSha = addCommit(new Map(Object.entries(opts.files || {})), null, 'Initial commit').sha;

  let staleRefReads = 0;
  let refusePatches = 0;
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const base = `/repos/${owner}/${repo}`;

  function handle(method, rawUrl, headers, bodyText) {
    const url = new URL(rawUrl);
    const path = url.pathname;
    const auth = (headers && (headers.authorization || headers.Authorization)) || '';
    if (auth !== `Bearer ${token}`) return { status: 401, json: { message: 'Bad credentials' } };
    const body = bodyText ? JSON.parse(bodyText) : {};
    const notFound = { status: 404, json: { message: 'Not Found' } };

    if (method === 'GET' && path === base) return { status: 200, json: { default_branch: branch, permissions: { pull: true, push: !opts.readOnly } } };
    if (opts.readOnly && method !== 'GET') return { status: 403, json: { message: 'Resource not accessible by personal access token' } };
    if (method === 'GET' && path === `${base}/git/ref/heads/${branch}`) {
      if (staleRefReads > 0 && commits.get(headSha).parent) { staleRefReads--; return { status: 200, json: { object: { sha: commits.get(headSha).parent } } }; }
      return headSha ? { status: 200, json: { object: { sha: headSha } } } : { status: 404, json: { message: 'Not Found' } };
    }
    let m = path.match(new RegExp(`^${base}/git/commits/(\\w+)$`));
    if (method === 'GET' && m) {
      const c = commits.get(m[1]);
      return c ? { status: 200, json: { sha: c.sha, tree: { sha: c.tree } } } : notFound;
    }
    m = path.match(new RegExp(`^${base}/contents/(.+)$`));
    if (method === 'GET' && m) {
      const c = commits.get(url.searchParams.get('ref'));
      const text = c && c.files.get(decodeURIComponent(m[1]));
      if (text == null) return notFound;
      return { status: 200, json: { type: 'file', encoding: 'base64', size: text.length, sha: sha(), content: b64(text).replace(/(.{60})/g, '$1\n') } };
    }
    if (method === 'POST' && path === `${base}/git/trees`) {
      const files = new Map(trees.get(body.base_tree) || []);
      for (const e of body.tree) files.set(e.path, e.content);
      const treeSha = sha();
      trees.set(treeSha, files);
      return { status: 201, json: { sha: treeSha } };
    }
    if (method === 'POST' && path === `${base}/git/commits`) {
      const c = { sha: sha(), tree: body.tree, parent: body.parents[0], message: body.message, files: trees.get(body.tree) };
      commits.set(c.sha, c);
      return { status: 201, json: { sha: c.sha, tree: { sha: c.tree } } };
    }
    m = path.match(new RegExp(`^${base}/compare/(\\w+)\\.\\.\\.(\\w+)$`));
    if (method === 'GET' && m) {
      const ancestor = (a, b) => { for (let c = commits.get(b); c; c = commits.get(c.parent)) if (c.sha === a) return true; return false; };
      const status = m[1] === m[2] ? 'identical' : ancestor(m[1], m[2]) ? 'ahead' : ancestor(m[2], m[1]) ? 'behind' : 'diverged';
      return { status: 200, json: { status } };
    }
    if (method === 'PATCH' && path === `${base}/git/refs/heads/${branch}`) {
      if (refusePatches > 0) { refusePatches--; return { status: 422, json: { message: 'Update is not a fast forward' } }; }
      if (commits.get(body.sha).parent !== headSha) return { status: 422, json: { message: 'Update is not a fast forward' } };
      headSha = body.sha;
      return { status: 200, json: { object: { sha: headSha } } };
    }
    return notFound;
  }

  return {
    commits,
    handle,
    head: () => commits.get(headSha),
    /** The next branch lookups answer with the previous commit, as a lagging GitHub replica might. */
    staleRefs(n) { staleRefReads = n; },
    /** The next n branch updates are refused although the branch has not moved, as when GitHub is still catching up. */
    refuseUpdates(n) { refusePatches = n; },
    /** Someone else commits to the repo behind the app's back. */
    externalCommit(changes, message) {
      const files = new Map(commits.get(headSha).files);
      for (const k of Object.keys(changes)) files.set(k, changes[k]);
      headSha = addCommit(files, headSha, message || 'Edit elsewhere').sha;
    },
    async fetch(url, init) {
      init = init || {};
      const r = handle(init.method || 'GET', String(url), init.headers, init.body);
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.json };
    },
  };
}

module.exports = { fakeGitHub };
