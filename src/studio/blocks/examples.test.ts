import { globSync, readFileSync } from 'node:fs';
import * as Blockly from 'blockly/core';
import { expect, it } from 'vitest';
import { validateProject as validateLegacy } from '../../core/engine';
import { compileProject } from '../core/compiler';
import { validateProject } from '../core/project';
import { hasRecoveryLayout, loadProjectWorkspace, releaseReferenceNames, workspaceToActions } from './model';

const files = globSync('examples/**/*.anyvis.json').sort();
it('finds the published example projects', () => expect(files.length).toBeGreaterThan(0));

it.each(files)('round trips %s without changing the compiled scene', file => {
  const input = JSON.parse(readFileSync(file, 'utf8'));
  if (input.version === 1) {
    expect(validateLegacy(input).version).toBe(1);
    return;
  }
  const project = validateProject(input);
  const expected = compileProject(project);
  expect(expected.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
  const ws = new Blockly.Workspace();
  try {
    loadProjectWorkspace(project, ws);
    expect(hasRecoveryLayout(ws)).toBe(false);
    const actions = workspaceToActions(ws);
    expect(compileProject({ ...project, actions })).toEqual(expected);
  } finally {
    releaseReferenceNames(ws);
    ws.dispose();
  }
});
