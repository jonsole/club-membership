/*
 * Optional passphrase encryption for the data files.
 *
 * A file's text is encrypted with AES-256-GCM using a key derived from the
 * passphrase with PBKDF2-SHA256 (slow on purpose, to make guessing hard).
 * The result is a small JSON "envelope" that replaces the file's contents:
 *
 *   { "format": "club-membership", "version": 2,
 *     "encrypted": { "cipher": "AES-256-GCM", "kdf": "PBKDF2-SHA256",
 *                    "iterations": 600000, "salt": "...", "iv": "...", "data": "..." } }
 *
 * The file name is authenticated along with the data, so members.json cannot
 * be swapped for payments.json undetected. There is no way to recover data
 * without the passphrase.
 *
 * DOM-free (uses the standard Web Crypto API) so it runs in the browser as
 * window.ClubCrypto and in Node for the unit tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClubCrypto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ITERATIONS = 600000;
  const FORMAT = 'club-membership';
  const VERSION = 2;

  function webcrypto() {
    if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) return globalThis.crypto;
    if (typeof require === 'function') return require('node:crypto').webcrypto;
    throw new Error('This browser does not support encryption here. Try Chrome or Edge, or serve the page over https.');
  }

  class WrongPassphrase extends Error {
    constructor() {
      super('That passphrase did not unlock the data (or the file has been changed).');
      this.name = 'WrongPassphrase';
    }
  }

  function toB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function fromB64(text) {
    const bin = atob(text);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  /** True for a parsed file that holds an encrypted envelope. */
  function isEncrypted(parsed) {
    return !!(parsed && typeof parsed === 'object' && parsed.encrypted && parsed.encrypted.data);
  }

  async function deriveKey(passphrase, salt, iterations) {
    const c = webcrypto();
    const material = await c.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return c.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  /** Holds one derived key, so the slow step runs once per session rather than on every save. */
  class Cryptor {
    constructor(key, salt, iterations) {
      this.key = key;
      this.salt = salt; // Uint8Array
      this.iterations = iterations;
      this.memo = {}; // file name -> { plain, envelope }: unchanged files keep their ciphertext
    }

    /** A new key for a new passphrase (fresh random salt). */
    static async create(passphrase, iterations) {
      if (!passphrase) throw new Error('Enter a passphrase.');
      const salt = webcrypto().getRandomValues(new Uint8Array(16));
      const n = iterations || ITERATIONS;
      return new Cryptor(await deriveKey(passphrase, salt, n), salt, n);
    }

    /** The key for an existing encrypted file, from its envelope's salt and the passphrase. */
    static async forEnvelope(passphrase, envelope) {
      const e = envelope.encrypted;
      const salt = fromB64(e.salt);
      return new Cryptor(await deriveKey(passphrase, salt, e.iterations), salt, e.iterations);
    }

    /** Whether this key was made with the envelope's salt, so it can open it without the passphrase. */
    matches(envelope) {
      const e = envelope.encrypted;
      return !!e && e.salt === toB64(this.salt) && e.iterations === this.iterations;
    }

    /** Encrypt a file's text into an envelope. The same text again gives the same envelope. */
    async seal(name, plain) {
      const memo = this.memo[name];
      if (memo && memo.plain === plain) return memo.envelope;
      const c = webcrypto();
      const iv = c.getRandomValues(new Uint8Array(12));
      const data = await c.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name) },
        this.key, new TextEncoder().encode(plain));
      const envelope = {
        format: FORMAT, version: VERSION,
        encrypted: {
          cipher: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations: this.iterations,
          salt: toB64(this.salt), iv: toB64(iv), data: toB64(new Uint8Array(data)),
        },
      };
      this.memo[name] = { plain, envelope };
      return envelope;
    }

    /** Decrypt an envelope back to the file's text. Throws WrongPassphrase if it does not open. */
    async open(name, envelope) {
      const e = envelope.encrypted;
      let plain;
      try {
        const buf = await webcrypto().subtle.decrypt({ name: 'AES-GCM', iv: fromB64(e.iv), additionalData: new TextEncoder().encode(name) },
          this.key, fromB64(e.data));
        plain = new TextDecoder().decode(buf);
      } catch (err) {
        throw new WrongPassphrase();
      }
      this.memo[name] = { plain, envelope };
      return plain;
    }
  }

  return { ITERATIONS, Cryptor, WrongPassphrase, isEncrypted };
});
