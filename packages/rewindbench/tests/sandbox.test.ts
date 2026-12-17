import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import {
  SENTINEL,
  SandboxEscapeError,
  assertInside,
  assertInsideReal,
  createSandbox,
  destroySandbox,
  realTmpDir,
  verifySandbox,
} from '../src/sandbox';

describe('sandbox containment', () => {
  test('createSandbox makes a realpath root under the real temp dir with a sentinel', async () => {
    const sb = await createSandbox('run-a');
    try {
      const rel = path.relative(realTmpDir(), sb.root);
      expect(rel.startsWith('..')).toBe(false);
      expect(path.isAbsolute(rel)).toBe(false);
      expect(fs.readFileSync(path.join(sb.root, SENTINEL), 'utf-8')).toBe('run-a');
      expect(() => verifySandbox(sb.root, 'run-a')).not.toThrow();
    } finally {
      await destroySandbox(sb.root, 'run-a');
    }
    expect(fs.existsSync(sb.root)).toBe(false);
  });

  test('verifySandbox rejects a wrong sentinel and refuses to destroy', async () => {
    const sb = await createSandbox('run-b');
    try {
      expect(() => verifySandbox(sb.root, 'other')).toThrow(/sentinel mismatch/);
      await expect(destroySandbox(sb.root, 'other')).rejects.toThrow(/sentinel mismatch/);
      expect(fs.existsSync(sb.root)).toBe(true);
    } finally {
      await destroySandbox(sb.root, 'run-b');
    }
  });

  test('verifySandbox refuses roots outside the temp dir', () => {
    expect(() => verifySandbox(path.resolve(__dirname, '..'), 'x')).toThrow(SandboxEscapeError);
  });

  test('assertInside rejects traversal, absolute outside, sibling prefix and the root itself', () => {
    const root = path.join(realTmpDir(), 'rewindbench-fake-root');
    expect(() => assertInside(root, '..')).toThrow(SandboxEscapeError);
    expect(() => assertInside(root, '../etc')).toThrow(SandboxEscapeError);
    expect(() => assertInside(root, 'a/../../b')).toThrow(SandboxEscapeError);
    expect(() => assertInside(root, path.resolve(root, '..', 'outside.txt'))).toThrow(
      SandboxEscapeError
    );
    expect(() => assertInside(root, `${root}x`)).toThrow(SandboxEscapeError);
    expect(() => assertInside(root, `${root}x${path.sep}file`)).toThrow(SandboxEscapeError);
    expect(() => assertInside(root, root)).toThrow(SandboxEscapeError);
    expect(() => assertInside(root, '.')).toThrow(SandboxEscapeError);
    expect(assertInside(root, 'workspace/src/a.ts')).toBe(path.join(root, 'workspace', 'src', 'a.ts'));
  });

  test('assertInsideReal rejects paths that traverse a link pointing out of the sandbox', async () => {
    const sb = await createSandbox('run-c');
    const outside = await fsp.mkdtemp(path.join(realTmpDir(), 'rewindbench-outside-'));
    let linked = false;
    try {
      try {
        await fsp.symlink(outside, path.join(sb.root, 'lnk'), process.platform === 'win32' ? 'junction' : 'dir');
        linked = true;
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      }
      expect(sb.assertInsideReal('workspace/missing/file.txt')).toBe(
        path.join(sb.root, 'workspace', 'missing', 'file.txt')
      );
      if (linked) {
        expect(() => sb.assertInsideReal('lnk')).toThrow(SandboxEscapeError);
        expect(() => sb.assertInsideReal('lnk/new-file.txt')).toThrow(SandboxEscapeError);
        expect(() => assertInsideReal(sb.root, 'lnk/deeper/x')).toThrow(SandboxEscapeError);
      }
    } finally {
      await destroySandbox(sb.root, 'run-c');
      await fsp.rm(outside, { recursive: true, force: true });
    }
    // Destroying the sandbox must never delete through the link.
    expect(fs.existsSync(sb.root)).toBe(false);
  });
});
