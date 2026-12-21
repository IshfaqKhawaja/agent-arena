/**
 * One way to call a skill, for every agent. Each tool has its own: Codex takes `$caveman` anywhere in
 * a prompt, Claude Code runs `/caveman` only when a prompt starts with it, and other agents have no
 * syntax at all, or do not have the skill installed. In the task the user writes a skill once, as
 * `/name` or `$name`, and every agent is given the same thing: the skill's file, to read and follow.
 *
 * Only names of skills installed on this machine are taken this way, so `/tmp/x` and `$HOME` stay
 * what they are.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface Skill {
  name: string;
  /** Its SKILL.md: any agent can read it and follow it. */
  file: string;
  /** What it is for, from its own description, shortened. */
  description: string;
}

function describe(head: string): string {
  const m = /^description:\s*(?:[>|][-+]?\s*\n)?([\s\S]*?)(?=\n[\w-]+:|\n---)/m.exec(head);
  const text = (m?.[1] ?? '').replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
  return text.length > 160 ? text.slice(0, 157).trimEnd() + '…' : text;
}

function skillsIn(dir: string, out: Map<string, Skill>): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    const file = path.join(dir, n, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    // The name the skill gives itself, else its folder's.
    const head = fs.readFileSync(file, 'utf8').slice(0, 3000);
    const named = /^name:\s*["']?([\w:.-]+)/m.exec(head)?.[1];
    const description = describe(head);
    for (const k of new Set([n, named].filter((x): x is string => !!x))) if (!out.has(k)) out.set(k, { name: k, file, description });
  }
}

/** The plugins Codex has turned on, as `[plugins."name@marketplace"] enabled = true` in its config. */
function codexPlugins(home: string): string[] {
  let text = '';
  try {
    text = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
  } catch {
    return [];
  }
  const out: string[] = [];
  const re = /^\[plugins\."([^"@]+)@([^"]+)"\]\s*\n(?:[^[\n].*\n)*?\s*enabled\s*=\s*true/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const base = path.join(home, '.codex', 'plugins', 'cache', m[2], m[1]);
    let versions: string[] = [];
    try {
      versions = fs.readdirSync(base).sort();
    } catch {
      continue;
    }
    if (versions.length) out.push(path.join(base, versions[versions.length - 1]));
  }
  return out;
}

/** The plugins Claude Code has installed, from its own list. */
function claudePlugins(home: string): string[] {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')) as { plugins?: Record<string, { installPath?: string }[]> };
    return Object.values(j.plugins ?? {}).flat().map((p) => p.installPath).filter((p): p is string => !!p);
  } catch {
    return [];
  }
}

/** Every skill on this machine that an agent of the project could use, by name. */
export function installedSkills(workspace: string, home = os.homedir()): Map<string, Skill> {
  const out = new Map<string, Skill>();
  for (const root of [workspace, home]) {
    for (const d of ['.claude', '.agents', '.codex']) skillsIn(path.join(root, d, 'skills'), out);
  }
  for (const p of [...claudePlugins(home), ...codexPlugins(home)]) skillsIn(path.join(p, 'skills'), out);
  return out;
}

/** `/name`, `$name` or `/plugin:name` at the start of a word. */
const CALL = /(^|[\s("'`])[/$]((?:[A-Za-z][\w-]*:)?[A-Za-z][\w-]*)(?=$|[\s.,;:!?)"'`])/g;

/** The skills a text calls for, in the order it names them. */
export function calledSkills(text: string, skills: Map<string, Skill>): Skill[] {
  const out: Skill[] = [];
  for (const m of text.matchAll(CALL)) {
    const s = skills.get(m[2]) ?? skills.get(m[2].split(':').pop()!);
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * A prompt with the skills the user called for. Every agent gets them the same way, whatever its
 * tool: the skill's own file, to read and follow. That does not depend on whether its tool has the
 * skill installed, or on how its tool would call one, so they all work by the same instructions.
 */
export function withSkills(prompt: string, called: Skill[]): string {
  if (!called.length) return prompt;
  const byName = new Map(called.map((s) => [s.name, s]));
  const text = prompt.replace(CALL, (all, lead: string, name: string) => {
    const s = byName.get(name) ?? byName.get(name.split(':').pop()!);
    return s ? `${lead}the \`${s.name}\` skill` : all;
  });
  const list = called.map((s) => `- \`${s.name}\`: ${s.file}`).join('\n');
  return `# Skills the user asked for\n\nUse ${called.length === 1 ? 'this skill' : 'these skills'} in this step: read ${called.length === 1 ? 'its file' : 'each file'} before you start (once per session is enough if you still have it), and follow it in everything you do and write. Every agent here works by the same file${called.length === 1 ? '' : 's'}.\n\n${list}\n\n${text}`;
}
