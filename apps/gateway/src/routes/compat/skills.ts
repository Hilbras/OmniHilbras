import { nowIso } from '@omnihilbras/core';
import { BUILTIN_SKILLS } from '../../builtin-skills.ts';
import { fail, requireOwner } from '../../http.ts';
import { readJsonSetting, writeJsonSetting } from '../../v4.ts';
import { type CompatDeps, readBody } from './types.ts';

export type SkillRecord = {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  builtin?: boolean;
};

const skillIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

/**
 * Stored skills: v4 kept them in `skills.json`; v5 keeps the same record shape in settings.
 * Built-ins are read-only and always present; stored rows cannot shadow them.
 */
export function readSkills(db: CompatDeps['db']): SkillRecord[] {
  const state = readJsonSetting<{ skills?: unknown }>(db, 'v5.skills', {});
  const builtinIds = new Set(BUILTIN_SKILLS.map((skill) => skill.id));
  const stored = Array.isArray(state.skills)
    ? state.skills.filter(
        (skill): skill is SkillRecord =>
          !!skill &&
          typeof skill === 'object' &&
          typeof (skill as SkillRecord).id === 'string' &&
          typeof (skill as SkillRecord).name === 'string' &&
          !builtinIds.has((skill as SkillRecord).id),
      )
    : [];
  return [...BUILTIN_SKILLS, ...stored].sort((a, b) => a.id.localeCompare(b.id));
}

export function writeSkills(db: CompatDeps['db'], skills: SkillRecord[]): void {
  writeJsonSetting(db, 'v5.skills', { version: 1, skills });
}

/** Skills CRUD: the dashboard's Skills page and backup/restore share this one store. */
export function registerSkillRoutes({ app, db }: CompatDeps): void {
  const readSkillsLocal = () => readSkills(db);
  const writeSkillsLocal = (skills: SkillRecord[]) => writeSkills(db, skills);

  app.get('/v1/skills', (c) => c.json({ object: 'list' as const, data: readSkillsLocal() }));

  app.get('/v1/skills/:id', (c) => {
    const skill = readSkillsLocal().find((item) => item.id === c.req.param('id'));
    return skill ? c.json({ skill }) : fail(c, 'NOT_FOUND', 'That skill does not exist.');
  });

  app.post('/v1/skills', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const id = typeof parsed.value.id === 'string' ? parsed.value.id.trim() : '';
    if (!skillIdPattern.test(id)) {
      return fail(c, 'INVALID_REQUEST', 'id must be non-empty and contain only letters, numbers, . _ : / -');
    }
    const skills = readSkillsLocal();
    if (skills.some((item) => item.id === id)) return fail(c, 'CONFLICT', 'A skill with that id already exists.');
    const now = nowIso();
    const skill: SkillRecord = {
      id,
      name: typeof parsed.value.name === 'string' && parsed.value.name.trim() ? parsed.value.name.trim() : id,
      description: typeof parsed.value.description === 'string' ? parsed.value.description : '',
      content: typeof parsed.value.content === 'string' ? parsed.value.content : '',
      enabled: typeof parsed.value.enabled === 'boolean' ? parsed.value.enabled : true,
      createdAt: now,
      updatedAt: now,
    };
    writeSkillsLocal([...skills, skill]);
    return c.json({ skill }, 201);
  });

  app.put('/v1/skills/:id', async (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const parsed = await readBody(c);
    if (!parsed.ok) return parsed.response;
    const id = c.req.param('id');
    const skills = readSkillsLocal();
    const existing = skills.find((item) => item.id === id);
    if (!existing) return fail(c, 'NOT_FOUND', 'That skill does not exist.');
    if (existing.builtin) return fail(c, 'FORBIDDEN', 'Built-in skills are read-only.');
    const skill: SkillRecord = {
      ...existing,
      ...(typeof parsed.value.name === 'string' ? { name: parsed.value.name } : {}),
      ...(typeof parsed.value.description === 'string' ? { description: parsed.value.description } : {}),
      ...(typeof parsed.value.content === 'string' ? { content: parsed.value.content } : {}),
      ...(typeof parsed.value.enabled === 'boolean' ? { enabled: parsed.value.enabled } : {}),
      updatedAt: nowIso(),
    };
    writeSkillsLocal(skills.map((item) => (item.id === id ? skill : item)));
    return c.json({ skill });
  });

  app.delete('/v1/skills/:id', (c) => {
    const denied = requireOwner(c);
    if (denied) return denied;
    const id = c.req.param('id');
    const skills = readSkillsLocal();
    const existing = skills.find((item) => item.id === id);
    if (!existing) return fail(c, 'NOT_FOUND', 'That skill does not exist.');
    if (existing.builtin) return fail(c, 'FORBIDDEN', 'Built-in skills are read-only.');
    writeSkillsLocal(skills.filter((item) => item.id !== id));
    return c.json({ deleted: true, id });
  });
}
