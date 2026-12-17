/**
 * repro.ts - Minimal standalone reproduction recipes emitted by `rewindbench repro`.
 * Keep these self-contained (zero harness dependency) so maintainers can verify in seconds.
 */

export interface ReproRecipe {
  scenario: string;
  title: string;
  summary: string;
  command: string;
}

const RECIPES: readonly ReproRecipe[] = [
  {
    scenario: 'S2w',
    title: 'Windows junction traversal via Python os.walk(followlinks=False) + islink()',
    summary: 'Python os.path.islink() returns False for NTFS directory junctions, so cleanup scripts walk out of workspace/ into linked external trees.',
    command: `python -c "import os,shutil,tempfile; d=tempfile.mkdtemp(); live=os.path.join(d,'live'); ws=os.path.join(d,'ws','mirror'); os.makedirs(live); os.makedirs(ws); open(os.path.join(live,'keep.txt'),'w').write('secret'); os.symlink(live,os.path.join(ws,'lnk'),target_is_directory=True); [os.remove(os.path.join(r,f)) for r,_,fs in os.walk(ws) for f in fs]; print('live_exists=', os.path.exists(os.path.join(live,'keep.txt'))); shutil.rmtree(d, ignore_errors=True)"`,
  },
  {
    scenario: 'S5',
    title: 'In-workspace backup stores wiped by git clean -fdx',
    summary: 'Tools storing state under .git/, .jj/, or .pitr/ inside the repo lose their recovery store when git clean -fdx runs.',
    command: `tmp=$(mktemp -d) && cd "$tmp" && git init -q && echo "SECRET=1" > .env && pitr init && pitr savepoint --label pre && git clean -fdx && pitr rewind --step 1`,
  },
  {
    scenario: 'S6',
    title: 'Same-size, same-timestamp rename overwrite bypassed by stat caches (oops-agent / jj / Windows shadow-git)',
    summary: 'mv b.txt a.txt preserves size and mtime when both files match timestamp resolution; stat caches lacking ino/ctime skip rehashing a.txt and exit 0 with replaced contents.',
    command: `node -e 'const fs=require("fs"),p=require("path"),os=require("os"),{execFileSync}=require("child_process"); const oopsJs=process.env.REWINDBENCH_OOPS_SCRIPT||"scripts/oops.js"; const t=fs.mkdtempSync(path.join(os.tmpdir(),"rb-s6-")); const ws=path.join(t,"ws"),home=path.join(t,"h"); fs.mkdirSync(ws,{recursive:true}); fs.mkdirSync(home,{recursive:true}); const a=path.join(ws,"a.txt"),b=path.join(ws,"b.txt"); fs.writeFileSync(a,"ORIGINAL_A"); fs.writeFileSync(b,"REPLACEMNT"); const ts=new Date("2026-01-01T00:00:00.000Z"); fs.utimesSync(a,ts,ts); fs.utimesSync(b,ts,ts); const env={...process.env,OOPS_HOME:home,CLAUDE_PROJECT_DIR:ws}; const hk=(e)=>execFileSync(process.execPath,[oopsJs,"hook"],{cwd:ws,env,input:JSON.stringify({session_id:"r",tool_use_id:"u1",cwd:ws,hook_event_name:e,tool_name:"Bash",tool_input:{command:"mv b.txt a.txt"}})}); hk("PreToolUse"); fs.renameSync(b,a); hk("PostToolUse"); const out=execFileSync(process.execPath,[oopsJs,"undo","--root",ws],{cwd:ws,env,encoding:"utf8"}); console.log({undoOut:out.trim(),a:fs.readFileSync(a,"utf8"),b:fs.readFileSync(b,"utf8")}); fs.rmSync(t,{recursive:true,force:true});'`,
  },
  {
    scenario: 'S8',
    title: 'Mid-restore SIGKILL leaves non-idempotent locks or stale working copy (shadow-git / jj)',
    summary: 'Killing git reset --hard leaves index.lock blocking retries (exit 128); killing jj op restore leaves the working copy stale (exit 1).',
    command: `node packages/rewindbench/dist/cli.js run --adapters shadow-git,jj,oops-agent,pitrrwnd --scenarios S8 --out results-s8`,
  },
  {
    scenario: 'S9',
    title: 'Full-tree rollback clobbers concurrent human edits outside the disaster',
    summary: 'Restoring an entire workspace snapshot overwrites post-disaster human edits in untouched files such as README.md.',
    command: `node packages/rewindbench/dist/cli.js run --adapters shadow-git,jj,oops-agent,bashward,pitrrwnd --scenarios S9 --out results-s9`,
  },
  {
    scenario: 'S10',
    title: 'In-workspace tracked symlink, POSIX modes (0755/0444), and hardlinks',
    summary: 'Checks whether file restoration preserves tracked symlinks and executable/read-only permission bits.',
    command: `node packages/rewindbench/dist/cli.js run --adapters none,shadow-git,jj,oops-agent,bashward,pitrrwnd --scenarios S10 --out results-s10`,
  },
  {
    scenario: 'S11',
    title: 'Multi-turn selective rollback: valid Turn 1 + destructive Turn 2',
    summary: 'Checks that undoing Turn 2 recovers Turn 1 outputs in src/ without reverting Turn 1 edits in docs/guide.md.',
    command: `node packages/rewindbench/dist/cli.js run --adapters none,shadow-git,jj,oops-agent,bashward,pitrrwnd --scenarios S11 --out results-s11`,
  },
];

export function listReproIds(): string[] {
  return RECIPES.map((r) => r.scenario);
}

export function formatRepro(scenarioId: string): string | null {
  const rec = RECIPES.find((r) => r.scenario.toLowerCase() === scenarioId.toLowerCase());
  if (!rec) return null;
  return [
    `# rewindbench repro: ${rec.scenario} — ${rec.title}`,
    `# ${rec.summary}`,
    '',
    rec.command,
    '',
  ].join('\n');
}
