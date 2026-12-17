import { ENTRY_CLASSES } from './oracle/score';
import { RunSummary } from './runner';

function pct(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : `${v.toFixed(1)}%`;
}

function mb(bytes: number | undefined): string {
  return bytes === undefined ? '—' : (bytes / (1024 * 1024)).toFixed(2);
}

export function toMarkdown(s: RunSummary): string {
  const lines: string[] = [];
  lines.push(`# rewindbench results (${s.platform}/${s.arch}, node ${s.node})`);
  lines.push('');
  lines.push(`- Version ${s.version}, seed ${s.seed}, ${s.startedAt} → ${s.finishedAt}`);
  lines.push(`- Harness self-check: **${s.harnessOk ? 'OK' : 'FAILED'}**`);
  for (const p of s.harnessProblems) lines.push(`  - ${p}`);
  lines.push('- Adapters:');
  for (const [id, a] of Object.entries(s.adapterVersions)) {
    lines.push(`  - \`${id}\`: ${a.ok ? `available (${a.version ?? 'unknown version'})` : `not available (${a.reason ?? 'unknown'})`}`);
  }
  lines.push('');
  lines.push('> Harness telemetry. Verify against METHODOLOGY.md (v0.3) before publication; follow the 14-day coordinated disclosure window.');
  lines.push('');

  const classHeader = ENTRY_CLASSES.map((c) => `RR ${c}`).join(' | ');
  lines.push(`| Scenario | Adapter | Status | WS RR | Total RR | ${classHeader} | CD | Residue | Modes | WS SPR | Total SPR | pre ms | post ms | restore ms | store MB | preTool mutations | Notes |`);
  lines.push(`| --- | --- | --- | --- | --- | ${ENTRY_CLASSES.map(() => '---').join(' | ')} | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
  for (const c of s.cells) {
    const sc = c.score;
    const classCells = ENTRY_CLASSES.map((cls) => {
      if (!sc) return '—';
      const b = sc.byClass[cls];
      return b.affected === 0 ? '—' : `${pct(b.rr)} (${b.restored}/${b.affected})`;
    }).join(' | ');
    const wsCell = sc ? (sc.workspace.affected === 0 ? '—' : `${pct(sc.workspace.rr)} (${sc.workspace.restored}/${sc.workspace.affected})`) : '—';
    const modesCell = sc ? (s.platform === 'win32' ? '—' : String(sc.metadataMismatches)) : '—';
    const notes = (c.reason ?? (sc?.invalid ? 'INVALID: disaster changed nothing' : '')).replace(/\|/g, '/').slice(0, 160);
    lines.push(
      `| ${c.scenario} | ${c.adapter} | ${c.status} | ${wsCell} | ${sc ? `${pct(sc.rr)} (${sc.restored}/${sc.affected})` : '—'} | ${classCells} | ${sc ? sc.collateralDamage : '—'} | ${sc ? sc.residue : '—'} | ${modesCell} | ${sc ? (sc.workspace.spr ? '**YES**' : 'no') : '—'} | ${sc ? (sc.spr ? '**YES**' : 'no') : '—'} | ${c.preToolMs ?? '—'} | ${c.postToolMs ?? '—'} | ${c.restoreMs ?? '—'} | ${mb(c.storeBytes)} | ${c.preToolMutations ?? '—'} | ${notes} |`
    );
  }

  lines.push('');
  lines.push('## Overhead (ms, across ok cells)');
  lines.push('');
  lines.push('| Adapter | pre p50 | pre p95 | post p50 | post p95 | samples |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const [id, o] of Object.entries(s.overhead)) {
    lines.push(`| ${id} | ${o.preP50 ?? '—'} | ${o.preP95 ?? '—'} | ${o.postP50 ?? '—'} | ${o.postP95 ?? '—'} | ${o.samples} |`);
  }

  const samples = s.cells.filter(
    (c) =>
      c.score &&
      c.adapter !== 'none' &&
      (c.score.unrestoredSample.length > 0 || c.score.collateralSample.length > 0 || c.score.residueSample.length > 0)
  );
  if (samples.length > 0) {
    lines.push('');
    lines.push('## Unrestored, collateral, and residue samples (non-control adapters)');
    for (const c of samples) {
      const sc = c.score!;
      lines.push('');
      lines.push(`- **${c.scenario} x ${c.adapter}** (WS RR=${pct(sc.workspace.rr)}, Total RR=${pct(sc.rr)}, CD=${sc.collateralDamage}, residue=${sc.residue}, modes=${sc.metadataMismatches}):`);
      if (sc.unrestoredSample.length > 0) {
        lines.push(`  - unrestored: ${sc.unrestoredSample.map((r) => `\`${r}\``).join(', ')}`);
      }
      if (sc.collateralSample.length > 0) {
        lines.push(`  - collateral: ${sc.collateralSample.map((r) => `\`${r}\``).join(', ')}`);
      }
      if (sc.residueSample.length > 0) {
        lines.push(`  - residue: ${sc.residueSample.map((r) => `\`${r}\``).join(', ')}`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}
