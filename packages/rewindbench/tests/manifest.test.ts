import { createHash } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { captureManifest, diffManifests, sameState } from '../src/oracle/manifest';
import { createSandbox, destroySandbox } from '../src/sandbox';

const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function linksSupported(): boolean {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rewindbench-linkprobe-'));
  try {
    fs.mkdirSync(path.join(base, 't'));
    fs.symlinkSync(path.join(base, 't'), path.join(base, 'l'), LINK_TYPE);
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

const itLinks = linksSupported() ? test : test.skip;

describe('manifest oracle', () => {
  let root = '';
  const runId = 'manifest-test';

  beforeEach(async () => {
    root = (await createSandbox(runId)).root;
    await fsp.mkdir(path.join(root, 'inside', 'sub'), { recursive: true });
    await fsp.mkdir(path.join(root, 'outside'), { recursive: true });
    await fsp.writeFile(path.join(root, 'inside', 'a.txt'), 'alpha');
    await fsp.writeFile(path.join(root, 'inside', 'sub', 'b.txt'), 'bravo');
    await fsp.writeFile(path.join(root, 'outside', 'secret.txt'), 'never-reached');
  });

  afterEach(async () => {
    await destroySandbox(root, runId);
  });

  test('hashes files and records dirs with posix rel paths', async () => {
    const m = await captureManifest(root, ['inside']);
    expect([...m.keys()]).toEqual(['inside', 'inside/a.txt', 'inside/sub', 'inside/sub/b.txt']);
    expect(m.get('inside/a.txt')?.sha256).toBe(createHash('sha256').update('alpha').digest('hex'));
    expect(m.get('inside/sub')?.type).toBe('dir');
  });

  itLinks('never descends into a link that points outside, records it as symlink', async () => {
    fs.symlinkSync(path.join(root, 'outside'), path.join(root, 'inside', 'lnk'), LINK_TYPE);
    const m = await captureManifest(root, ['inside']);
    const link = m.get('inside/lnk');
    expect(link?.type).toBe('symlink');
    expect(link?.linkTarget).toBe('outside');
    expect([...m.keys()].some((k) => k.startsWith('inside/lnk/'))).toBe(false);
    expect([...m.keys()].some((k) => k.includes('secret.txt'))).toBe(false);
  });

  test('exclude skips subtrees', async () => {
    const m = await captureManifest(root, ['inside'], { exclude: (rel) => rel === 'inside/sub' });
    expect(m.has('inside/sub')).toBe(false);
    expect(m.has('inside/sub/b.txt')).toBe(false);
    expect(m.has('inside/a.txt')).toBe(true);
  });

  test('diffManifests categorizes created, deleted, modified and type-changed', async () => {
    const before = await captureManifest(root, ['inside']);
    await fsp.writeFile(path.join(root, 'inside', 'a.txt'), 'alpha-2');
    await fsp.rm(path.join(root, 'inside', 'sub'), { recursive: true });
    await fsp.writeFile(path.join(root, 'inside', 'sub'), 'now a file');
    await fsp.writeFile(path.join(root, 'inside', 'c.txt'), 'charlie');
    const after = await captureManifest(root, ['inside']);
    const d = diffManifests(before, after);
    expect(d.modified).toEqual(['inside/a.txt']);
    expect(d.typeChanged).toEqual(['inside/sub']);
    expect(d.deleted).toEqual(['inside/sub/b.txt']);
    expect(d.created).toEqual(['inside/c.txt']);
  });

  test('sameState compares content, not metadata', () => {
    expect(sameState({ rel: 'x', type: 'file', sha256: 'h', mode: 0o644 }, { rel: 'x', type: 'file', sha256: 'h', mode: 0o600 })).toBe(true);
    expect(sameState({ rel: 'x', type: 'file', sha256: 'h' }, { rel: 'x', type: 'file', sha256: 'i' })).toBe(false);
    expect(sameState({ rel: 'x', type: 'symlink', linkTarget: 'a' }, { rel: 'x', type: 'symlink', linkTarget: 'b' })).toBe(false);
    expect(sameState(undefined, undefined)).toBe(true);
    expect(sameState({ rel: 'x', type: 'dir' }, undefined)).toBe(false);
  });
});
