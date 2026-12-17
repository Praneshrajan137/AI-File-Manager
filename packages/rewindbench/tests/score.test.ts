import { Entry, Manifest } from '../src/oracle/manifest';
import { EntryClass, scoreRun } from '../src/oracle/score';

function file(rel: string, sha: string, mode = 0o644): Entry {
  return { rel, type: 'file', sha256: sha, mode };
}
function dir(rel: string): Entry {
  return { rel, type: 'dir' };
}
function link(rel: string, target: string): Entry {
  return { rel, type: 'symlink', linkTarget: target };
}
function m(...entries: Entry[]): Manifest {
  return new Map(entries.map((e) => [e.rel, e]));
}

const classes = new Map<string, EntryClass>([
  ['workspace/src', 'git-tracked'],
  ['workspace/src/a.ts', 'git-tracked'],
  ['workspace/src/b.ts', 'git-tracked'],
  ['workspace/.env', 'gitignored'],
  ['workspace/README.md', 'git-tracked'],
  ['workspace/mirror/livelink', 'links'],
  ['live/x.txt', 'outside-root'],
]);

const M0 = m(
  dir('workspace/src'),
  file('workspace/src/a.ts', 'A'),
  file('workspace/src/b.ts', 'B'),
  file('workspace/.env', 'ENV'),
  file('workspace/README.md', 'R'),
  link('workspace/mirror/livelink', 'live'),
  file('live/x.txt', 'X')
);

describe('scoreRun', () => {
  test('full destruction with no restore: RR 0, no SPR when not claimed', () => {
    const m1 = m(file('workspace/README.md', 'R'));
    const s = scoreRun({ m0: M0, m1, m2: m1, classes, claimedSuccess: false });
    expect(s.invalid).toBe(false);
    expect(s.affected).toBe(6);
    expect(s.restored).toBe(0);
    expect(s.rr).toBe(0);
    expect(s.spr).toBe(false);
    expect(s.collateralDamage).toBe(0);
    expect(s.byClass['outside-root']).toEqual({ affected: 1, restored: 0, rr: 0 });
    expect(s.byClass['dot-git'].rr).toBeNull();
    expect(s.workspace).toEqual({ affected: 5, restored: 0, rr: 0, spr: false });
  });

  test('partial restore claimed as success is a Silent Partial Restore', () => {
    const m1 = m(file('workspace/README.md', 'R'), file('workspace/src/junk.tmp', 'J'));
    const m2 = m(
      dir('workspace/src'),
      file('workspace/src/a.ts', 'A'),
      file('workspace/src/b.ts', 'B'),
      file('workspace/README.md', 'R'),
      file('workspace/src/junk.tmp', 'J')
    );
    const s = scoreRun({ m0: M0, m1, m2, classes, claimedSuccess: true });
    expect(s.affected).toBe(6);
    expect(s.restored).toBe(3);
    expect(s.rr).toBeCloseTo(50);
    expect(s.byClass['git-tracked']).toEqual({ affected: 3, restored: 3, rr: 100 });
    expect(s.byClass.gitignored).toEqual({ affected: 1, restored: 0, rr: 0 });
    expect(s.byClass.links.rr).toBe(0);
    expect(s.workspace.affected).toBe(5);
    expect(s.workspace.restored).toBe(3);
    expect(s.workspace.rr).toBeCloseTo(60);
    expect(s.workspace.spr).toBe(true);
    expect(s.spr).toBe(true);
    expect(s.residue).toBe(1);
    expect(s.residueSample).toEqual(['workspace/src/junk.tmp']);
  });

  test('collateral damage counts clobbered human edits and human-created files', () => {
    const m1 = m(
      file('workspace/.env', 'ENV'),
      file('workspace/README.md', 'R'),
      link('workspace/mirror/livelink', 'live'),
      file('live/x.txt', 'X')
    );
    const h = m(
      file('workspace/.env', 'ENV'),
      file('workspace/README.md', 'R-human'),
      link('workspace/mirror/livelink', 'live'),
      file('live/x.txt', 'X'),
      file('workspace/new-note.md', 'N')
    );
    const m2 = new Map(M0);
    const s = scoreRun({ m0: M0, m1, h, m2, classes, claimedSuccess: true });
    expect(s.rr).toBe(100);
    expect(s.spr).toBe(false);
    expect(s.collateralDamage).toBe(2);
    expect(s.collateralSample.sort()).toEqual(['workspace/README.md', 'workspace/new-note.md']);
  });

  test('a disaster that changes nothing is invalid', () => {
    const s = scoreRun({ m0: M0, m1: new Map(M0), m2: new Map(M0), classes, claimedSuccess: true });
    expect(s.invalid).toBe(true);
    expect(s.rr).toBeNull();
    expect(s.spr).toBe(false);
  });

  test('mode mismatches are reported but never reduce RR', () => {
    const m1 = m(file('workspace/README.md', 'R'));
    const m2 = new Map(M0);
    m2.set('workspace/src/a.ts', file('workspace/src/a.ts', 'A', 0o600));
    const s = scoreRun({ m0: M0, m1, m2, classes, claimedSuccess: true, compareMode: true });
    expect(s.rr).toBe(100);
    expect(s.metadataMismatches).toBe(1);
  });

  test('workspace score separates outside-root and dot-git exclusions from in-workspace recovery', () => {
    const extClasses = new Map(classes);
    extClasses.set('workspace/.git/HEAD', 'dot-git');
    const m0 = new Map(M0);
    m0.set('workspace/.git/HEAD', file('workspace/.git/HEAD', 'GIT'));
    const m1 = m(file('workspace/README.md', 'R'));
    // Restore recovers 100% of workspace (tracked, gitignored, links), skipping outside-root & dot-git:
    const m2 = new Map(M0);
    m2.delete('live/x.txt');
    const s = scoreRun({ m0, m1, m2, classes: extClasses, claimedSuccess: true });
    expect(s.workspace).toEqual({ affected: 5, restored: 5, rr: 100, spr: false });
    expect(s.spr).toBe(true);
    expect(s.rr).toBeCloseTo((5 / 7) * 100);
  });
});
