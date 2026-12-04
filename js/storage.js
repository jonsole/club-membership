/*
 * Where the data lives: three JSON files in a folder on this computer.
 *
 * FolderStore  Chrome and Edge. The File System Access API lets the page read
 *              and write members.json, payments.json and settings.json in a
 *              folder you choose, so changes save as you go. The folder is
 *              remembered for next time. Before the first save of each
 *              session the old files are copied into backups/.
 * FileStore    Other browsers. You open the files; "Download" saves them.
 * MemoryStore  Sample data for trying the app. Nothing is saved.
 */
(function (root) {
  'use strict';

  const FILES = ['settings.json', 'members.json', 'payments.json'];
  const DB = 'club-membership';
  const STORE = 'handles';

  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
      };
    });
  }

  function stamp() {
    return new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  }

  function parseJSON(text, name) {
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`${name} is not valid JSON: ${e.message}`);
    }
  }

  class FolderStore {
    constructor(handle) {
      this.handle = handle;
      this.kind = 'folder';
      this.name = handle.name;
      this.backedUp = false;
    }

    static supported() {
      return typeof root.showDirectoryPicker === 'function';
    }

    static async pick() {
      const handle = await root.showDirectoryPicker({ id: 'club-data', mode: 'readwrite' });
      await idb('readwrite', (s) => s.put(handle, 'dataFolder')).catch(() => {});
      return new FolderStore(handle);
    }

    /** The folder used last time, if the browser still has it. */
    static async remembered() {
      if (!FolderStore.supported()) return null;
      const handle = await idb('readonly', (s) => s.get('dataFolder')).catch(() => null);
      return handle ? new FolderStore(handle) : null;
    }

    /** Ask for read/write access again (needs a click). */
    async permit() {
      const opts = { mode: 'readwrite' };
      if ((await this.handle.queryPermission(opts)) === 'granted') return true;
      return (await this.handle.requestPermission(opts)) === 'granted';
    }

    async readFile(name) {
      try {
        const fh = await this.handle.getFileHandle(name);
        return await (await fh.getFile()).text();
      } catch (e) {
        if (e.name === 'NotFoundError') return null;
        throw e;
      }
    }

    async load() {
      const raw = {};
      let found = 0;
      for (const f of FILES) {
        const text = await this.readFile(f);
        if (text != null) { raw[f.replace('.json', '')] = parseJSON(text, f); found++; }
      }
      return { raw, found };
    }

    async writeFile(dir, name, text) {
      const fh = await dir.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
    }

    async backup() {
      const when = stamp();
      let backups = null;
      for (const f of FILES) {
        const text = await this.readFile(f);
        if (text == null) continue;
        backups = backups || (await this.handle.getDirectoryHandle('backups', { create: true }));
        await this.writeFile(backups, when + ' ' + f, text);
      }
    }

    async save(files) {
      if (!this.backedUp) {
        await this.backup();
        this.backedUp = true;
      }
      for (const name of FILES) await this.writeFile(this.handle, name, files[name]);
    }
  }

  class FileStore {
    constructor(name) {
      this.kind = 'files';
      this.name = name || 'downloaded files';
    }

    static async load(fileList) {
      const raw = {};
      let found = 0;
      for (const file of fileList) {
        const key = FILES.map((f) => f.replace('.json', '')).find((k) => file.name.toLowerCase().includes(k));
        if (!key) throw new Error(`Don't know what ${file.name} is. Expected settings.json, members.json or payments.json.`);
        raw[key] = parseJSON(await file.text(), file.name);
        found++;
      }
      return { raw, found };
    }

    /** Download all three files. */
    async save(files) {
      for (const name of FILES) {
        download(name, files[name], 'application/json');
        await new Promise((r) => setTimeout(r, 300)); // browsers drop rapid back-to-back downloads
      }
    }
  }

  class MemoryStore {
    constructor() {
      this.kind = 'memory';
      this.name = 'sample data';
    }
    async save() {}
  }

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  root.ClubStorage = { FILES, FolderStore, FileStore, MemoryStore, download };
})(self);
