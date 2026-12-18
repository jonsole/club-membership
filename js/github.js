/*
 * Keep the three JSON files in a private GitHub repository.
 *
 * Talks to the GitHub REST API with a fine-grained personal access token
 * (Contents: read and write, on the one data repository). Each save is a
 * single commit holding every changed file, made through the Git Data API:
 * the branch is only moved if it is still where we last saw it, so if someone
 * else has saved in the meantime the save is refused (error.conflict) rather
 * than overwriting their work.
 *
 * DOM-free (fetch is injectable) so it runs in the browser as
 * window.ClubGitHub and in Node for the unit tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClubGitHub = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FILES = ['settings.json', 'members.json', 'payments.json'];
  const API = 'https://api.github.com';

  class GitHubError extends Error {
    constructor(message, status, conflict) {
      super(message);
      this.name = 'GitHubError';
      this.status = status;
      this.conflict = !!conflict;
    }
  }

  function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function fromBase64(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  /** "owner/repo", or a github.com URL for it, to { owner, repo }; null if it isn't one. */
  function parseRepo(text) {
    const m = String(text || '').trim().match(/^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
    return m ? { owner: m[1], repo: m[2] } : null;
  }

  class GitHubStore {
    /**
     * config: { owner, repo, token, branch?, dir? }. branch defaults to the
     * repository's default branch; dir is an optional folder inside the repo.
     * opts.fetch replaces the global fetch (for tests).
     */
    constructor(config, opts) {
      this.kind = 'github';
      this.config = Object.assign({}, config);
      this.name = `${config.owner}/${config.repo}`;
      this.fetch = (opts && opts.fetch) || ((...a) => globalThis.fetch(...a));
      this.head = null; // commit we last loaded or saved
      this.tree = null; // that commit's tree
      this.known = {}; // file name -> text as of that commit
      this.canWrite = null; // false when the token can only read; null until known
      this.retryDelay = opts && opts.retryDelay != null ? opts.retryDelay : 500; // ms, grows with each retry
      this.queue = Promise.resolve(); // saves run one at a time
    }

    path(name) {
      const dir = (this.config.dir || '').replace(/^\/+|\/+$/g, '');
      return dir ? `${dir}/${name}` : name;
    }

    async api(method, path, body) {
      let res;
      try {
        res = await this.fetch(API + path, {
          method,
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${this.config.token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        throw new GitHubError('Could not reach GitHub. Check your internet connection.', 0);
      }
      if (res.ok) return res.json();
      let detail = '';
      try { detail = (await res.json()).message || ''; } catch (e) { /* no body */ }
      if (res.status === 401) throw new GitHubError('GitHub did not accept the token. It may have expired or been revoked.', 401);
      if (res.status === 403) throw new GitHubError(`GitHub refused the request (${detail || 'forbidden'}). The token may lack Contents access to this repository, or you have hit a rate limit.`, 403);
      if (res.status === 404) throw new GitHubError('Repository, branch or file not found. Check the name, and that the token has access to this repository.', 404);
      if (res.status === 409 || res.status === 422) throw new GitHubError(detail || 'GitHub rejected the change.', res.status, true);
      throw new GitHubError(`GitHub error ${res.status}${detail ? ': ' + detail : ''}`, res.status);
    }

    get base() {
      return `/repos/${this.config.owner}/${this.config.repo}`;
    }

    async branch() {
      if (!this.config.branch) this.config.branch = (await this.api('GET', this.base)).default_branch;
      return this.config.branch;
    }

    async headCommit() {
      const branch = await this.branch();
      try {
        return (await this.api('GET', `${this.base}/git/ref/heads/${encodeURIComponent(branch)}`)).object.sha;
      } catch (e) {
        if (e.status === 404) throw new GitHubError(`Branch "${branch}" was not found. If the repository is new, add a README on GitHub first so it has a first commit.`, 404);
        throw e;
      }
    }

    /** Read the files at the branch's current commit. */
    async load() {
      const repo = await this.api('GET', this.base);
      if (!this.config.branch) this.config.branch = repo.default_branch;
      this.canWrite = repo.permissions && typeof repo.permissions.push === 'boolean' ? repo.permissions.push : null;
      const head = await this.headCommit();
      const commit = await this.api('GET', `${this.base}/git/commits/${head}`);
      const raw = {};
      const known = {};
      let found = 0;
      for (const f of FILES) {
        let text = null;
        try {
          const file = await this.api('GET', `${this.base}/contents/${this.path(f).split('/').map(encodeURIComponent).join('/')}?ref=${head}`);
          text = fromBase64(file.content);
        } catch (e) {
          if (e.status !== 404) throw e;
        }
        if (text == null) continue;
        try {
          raw[f.replace('.json', '')] = JSON.parse(text);
        } catch (e) {
          throw new GitHubError(`${f} in the repository is not valid JSON: ${e.message}`, 0);
        }
        known[f] = text;
        found++;
      }
      this.head = head;
      this.tree = commit.tree.sha;
      this.known = known;
      return { raw, found };
    }

    /** Commit the files that changed. Throws a GitHubError with .conflict set if the branch has moved on. Saves queue up and run one at a time. */
    save(files) {
      const run = this.queue.then(() => this.commitChanges(files));
      this.queue = run.catch(() => {});
      return run;
    }

    /** Carry on from whatever the branch holds now and write every file as it is here, replacing what is on GitHub. */
    async takeOver() {
      const head = await this.headCommit();
      const commit = await this.api('GET', `${this.base}/git/commits/${head}`);
      this.head = head;
      this.tree = commit.tree.sha;
      this.known = {};
    }

    /** True if the branch now holds commits that ours does not (someone else saved), not merely a lagging answer from GitHub. */
    async branchMoved() {
      let latest;
      try { latest = await this.headCommit(); } catch (e) { return false; }
      if (latest === this.head) return false;
      try {
        const cmp = await this.api('GET', `${this.base}/compare/${this.head}...${latest}`);
        return cmp.status === 'ahead' || cmp.status === 'diverged';
      } catch (e) {
        return true;
      }
    }

    async commitChanges(files) {
      if (!this.head) throw new GitHubError('Open the data from GitHub before saving.', 0);
      if (this.canWrite === false) throw new GitHubError('This token can only read the repository, so nothing can be saved.', 403);
      const changed = FILES.filter((f) => files[f] != null && files[f] !== this.known[f]);
      if (!changed.length) return;
      let tree;
      try {
        tree = await this.api('POST', `${this.base}/git/trees`, {
          base_tree: this.tree,
          tree: changed.map((f) => ({ path: this.path(f), mode: '100644', type: 'blob', content: files[f] })),
        });
      } catch (e) {
        if (e.status === 403) throw new GitHubError('This token can only read the repository, so nothing can be saved. Use a token with Contents: read and write.', 403);
        throw e;
      }
      const commit = await this.api('POST', `${this.base}/git/commits`, {
        message: `Update club data (${changed.map((f) => f.replace('.json', '')).join(', ')})`,
        tree: tree.sha,
        parents: [this.head],
      });
      // GitHub refuses a non-forced update that is not a fast-forward, which is how a branch that has moved on shows up.
      // Right after our own previous save it can also refuse while still catching up, so retry unless the branch really moved.
      for (let attempt = 1; ; attempt++) {
        try {
          await this.api('PATCH', `${this.base}/git/refs/heads/${encodeURIComponent(await this.branch())}`, { sha: commit.sha, force: false });
          break;
        } catch (e) {
          if (!e.conflict) throw e;
          if (await this.branchMoved()) throw new GitHubError('Someone else has saved changes to GitHub since you opened the data. Reload to get their changes.', 409, true);
          if (attempt >= 4) throw new GitHubError(`GitHub would not update the branch: ${e.message}`, e.status);
          await new Promise((r) => setTimeout(r, this.retryDelay * attempt));
        }
      }
      this.head = commit.sha;
      this.tree = commit.tree.sha;
      for (const f of changed) this.known[f] = files[f];
    }
  }

  return { FILES, GitHubStore, GitHubError, parseRepo, toBase64, fromBase64 };
});
