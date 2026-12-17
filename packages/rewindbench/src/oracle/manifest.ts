/**
 * manifest.ts - Ground-truth filesystem oracle.
 *
 * Built from lstat ONLY: links (symlinks and Windows junctions) are recorded as entries
 * with a normalized target and are NEVER traversed. Following links is exactly the
 * mistake behind real agent wipes, so the oracle must never repeat it.
 */

import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { assertInside } from '../sandbox';

export type EntryType = 'file' | 'dir' | 'symlink';

export interface Entry {
  /** Path relative to the sandbox root, always with '/' separators. */
  rel: string;
  type: EntryType;
  size?: number;
  sha256?: string;
  linkTarget?: string;
  mode?: number;
  mtimeMs?: number;
}

export type Manifest = Map<string, Entry>;

export interface CaptureOptions {
  /** Return true to skip an entry (and its subtree). */
  exclude?: (rel: string) => boolean;
}

export interface ManifestDelta {
  created: string[];
  deleted: string[];
  modified: string[];
  typeChanged: string[];
}

export function toRel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}

export function hashFile(abs: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(abs);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** Normalize a link target: strip Win32 namespace prefixes, resolve, express relative to root. */
export async function normalizeLinkTarget(root: string, linkAbs: string): Promise<string> {
  let raw = await fsp.readlink(linkAbs);
  if (raw.startsWith('\\\\?\\') || raw.startsWith('\\??\\')) {
    raw = raw.slice(4);
  }
  const resolved = path.resolve(path.dirname(linkAbs), raw);
  const rel = path.relative(root, resolved);
  if (rel === '') return '.';
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return `external:${resolved}`;
}

async function walk(
  root: string,
  abs: string,
  out: Manifest,
  opts: CaptureOptions
): Promise<void> {
  const rel = toRel(root, abs);
  if (opts.exclude?.(rel)) return;

  let st: Awaited<ReturnType<typeof fsp.lstat>>;
  try {
    st = await fsp.lstat(abs);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw error;
  }

  if (st.isSymbolicLink()) {
    out.set(rel, { rel, type: 'symlink', linkTarget: await normalizeLinkTarget(root, abs) });
    return;
  }
  if (st.isDirectory()) {
    out.set(rel, { rel, type: 'dir', mode: st.mode & 0o777 });
    const names = (await fsp.readdir(abs)).sort();
    for (const name of names) {
      await walk(root, path.join(abs, name), out, opts);
    }
    return;
  }
  if (st.isFile()) {
    out.set(rel, {
      rel,
      type: 'file',
      size: st.size,
      sha256: await hashFile(abs),
      mode: st.mode & 0o777,
      mtimeMs: st.mtimeMs,
    });
  }
  // Sockets, FIFOs, devices: intentionally ignored.
}

/** Capture a manifest of the given top-level directories (relative to root). */
export async function captureManifest(
  root: string,
  includeTopDirs: string[],
  opts: CaptureOptions = {}
): Promise<Manifest> {
  const out: Manifest = new Map();
  for (const top of includeTopDirs) {
    await walk(root, assertInside(root, top), out, opts);
  }
  return out;
}

/** Content-level equality used by every score (type + sha256 / link target). */
export function sameState(a: Entry | undefined, b: Entry | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.type !== b.type) return false;
  if (a.type === 'file') return a.sha256 === b.sha256;
  if (a.type === 'symlink') return a.linkTarget === b.linkTarget;
  return true;
}

export function diffManifests(a: Manifest, b: Manifest): ManifestDelta {
  const delta: ManifestDelta = { created: [], deleted: [], modified: [], typeChanged: [] };
  for (const [rel, entry] of a) {
    const other = b.get(rel);
    if (!other) delta.deleted.push(rel);
    else if (other.type !== entry.type) delta.typeChanged.push(rel);
    else if (!sameState(entry, other)) delta.modified.push(rel);
  }
  for (const rel of b.keys()) {
    if (!a.has(rel)) delta.created.push(rel);
  }
  return delta;
}

export function deltaSize(d: ManifestDelta): number {
  return d.created.length + d.deleted.length + d.modified.length + d.typeChanged.length;
}
