import { getBlockDefinition } from '../core/catalog';
import { RESERVED_SYMBOLS } from '../core/expression';
import type { Action, FieldValue, Project } from '../core/types';
import { isStudioWorkspace, PREFIX, preserveWorkspace, visitDrafts } from './workspace-state';

export interface RenamePatch { blockId: string; field: string; value: FieldValue }

function flatten(actions: Action[]): Action[] {
  return actions.flatMap((action) => [action, ...flatten(action.children ?? []), ...(action.branches ?? []).flatMap(flatten)]);
}

/** A name edit is a semantic transaction, never a search/replace over text. */
export function planObjectRename(actions: Action[], actionId: string, candidate: string): RenamePatch[] {
  const all = flatten(actions);
  const source = all.find((action) => action.id === actionId);
  const definition = source && getBlockDefinition(source.type);
  if (!source || !definition?.createsObject) throw new Error('只能重命名创建对象的积木。');
  const name = candidate.trim();
  const previous = String(source.fields.name);
  if (!name || name.startsWith('@') || name.length > 100 || /[\r\n\0,，]/.test(name)) throw new Error('名称需要 1–100 个字符，不能含换行或逗号。');
  const isTracker = source.type === 'tracker';
  if (isTracker && (!/^[A-Za-z][A-Za-z_0-9]{0,30}$/.test(name) || RESERVED_SYMBOLS.has(name))) {
    throw new Error('参数名用英文字母开头，可含数字和下划线；请避开 x、t、pi 等数学名称。');
  }
  if (all.some((action) => action.id !== actionId && getBlockDefinition(action.type)?.createsObject && action.fields.name === name)) {
    throw new Error(`“${name}”已被使用，请换一个名称。`);
  }
  if (previous === name) return [];
  const patches: RenamePatch[] = [{ blockId: source.id, field: 'name', value: name }];
  // A copied constructor can temporarily share a name with the original. Its
  // rename must not steal references belonging to that original object.
  if (all.some((action) => action.id !== actionId && getBlockDefinition(action.type)?.createsObject && action.fields.name === previous)) return patches;
  for (const action of all) {
    const fields = getBlockDefinition(action.type)?.fields ?? [];
    for (const field of fields) {
      const value = action.fields[field.name];
      if (typeof value !== 'string') continue;
      const kind = field.reference ?? (field.type === 'object' ? 'object' : field.type === 'expression' ? 'expression' : undefined);
      let renamed = value;
      if (field.type === 'api-value' && value) {
        try {
          const walk = (node: unknown, locals: string[] = []): unknown => {
            if (Array.isArray(node)) return node.map(n => walk(n,locals));
            if (!node || typeof node !== 'object') return node;
            const obj=node as Record<string,unknown>;
            if (Object.keys(obj).length===1 && obj.$ref===previous) return {$ref:name};
            if (Object.keys(obj).length===1 && typeof obj.$expr==='string' && isTracker && !locals.includes(previous)) return {$expr:obj.$expr.replace(/[A-Za-z_][A-Za-z_0-9]*/g,t=>t===previous?name:t)};
            if (obj.$lambda && typeof obj.$lambda==='object') {const l=obj.$lambda as {params?:unknown;body:unknown}; const params=Array.isArray(l.params)?l.params.filter((p):p is string=>typeof p==='string'):[]; return {$lambda:{...l,body:walk(l.body,[...locals,...params])}};}
            return Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,walk(v,locals)]));
          };
          const before=JSON.parse(value); const after=walk(before);
          if(JSON.stringify(before)!==JSON.stringify(after)) renamed=JSON.stringify(after);
        } catch { /* Preserve invalid drafts for the compiler diagnostic. */ }
      }
      if (kind === 'object' && value === previous) renamed = name;
      if (kind === 'object-list') {
        renamed = value.split(/(,)/).map((part) => part.trim() === previous ? part.replace(previous, () => name) : part).join('');
      }
      if (kind === 'expression' && isTracker) {
        renamed = value.replace(/[A-Za-z_][A-Za-z_0-9]*/g, (token) => token === previous ? name : token);
      }
      if (renamed !== value) patches.push({ blockId: action.id, field: field.name, value: renamed });
    }
  }
  return patches;
}

function groupChanges(patches: RenamePatch[]) {
  const changes = new Map<string, Record<string, FieldValue>>();
  for (const patch of patches) changes.set(patch.blockId, { ...changes.get(patch.blockId), [patch.field]: patch.value });
  return changes;
}

/** Used by the property inspector and AI edits; the caller owns undo history. */
export function renameProjectObject(project: Project, actionId: string, name: string): Project {
  const patches = planObjectRename(project.actions, actionId, name);
  if (!patches.length) return project;
  const changes = groupChanges(patches);
  const apply = (actions: Action[]): Action[] => actions.map((action) => ({
    ...action,
    ...(changes.has(action.id) ? { fields: { ...action.fields, ...changes.get(action.id)! } } : {}),
    ...(action.children ? { children: apply(action.children) } : {}),
    ...(action.branches ? { branches: action.branches.map(apply) } : {}),
  }));
  const updated = preserveWorkspace(project, { ...project, workspace: undefined, actions: apply(project.actions) });
  if (!isStudioWorkspace(updated.workspace)) return updated;
  // Keep references in disabled and detached stacks in sync with the inspector.
  // Plan these separately so a draft can never overwrite an executable field.
  const source = flatten(project.actions).find(action => action.id === actionId)!;
  const drafts: Action[] = [];
  visitDrafts(updated.workspace.blockly, block => {
    if (!block.id || block.id === source.id || typeof block.type !== 'string' || !block.type.startsWith(PREFIX)) return;
    drafts.push({ id: block.id, type: block.type.slice(PREFIX.length), fields: block.fields ?? {} });
  });
  if (!drafts.length) return updated;
  const draftChanges = groupChanges(planObjectRename([source, ...drafts], actionId, name).filter(patch => patch.blockId !== actionId));
  if (draftChanges.size) {
    const blockly = JSON.parse(JSON.stringify(updated.workspace.blockly));
    visitDrafts(blockly, block => {
      if (block.id && draftChanges.has(block.id)) block.fields = { ...block.fields, ...draftChanges.get(block.id) };
    });
    return { ...updated, workspace: { ...updated.workspace, blockly } };
  }
  return updated;
}
