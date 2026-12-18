import { expect, test } from 'bun:test';
import fs from 'node:fs';
import { parse, contains, judged, observed, steps, job, access, panes, locate, locateWidget, isWidget, widgetDir, pressedKeys } from '../expectations.mjs';
import os from 'node:os';
import path from 'node:path';

const critic = fs.readFileSync(new URL('../examples/critic/expectations.md', import.meta.url), 'utf8');

test('the Critic example parses into a Before step and three expectations', () => {
	const s = parse(critic, 'Critic');
	expect(s.before.map((l: any) => l.pane)).toEqual(['Main']);
	expect(s.items.map((i: any) => i.title)).toEqual(['Asks for what the prompt leaves out', 'Names the blast radius', 'Splits a big task']);
	expect(steps(s.items[2])[0]).toMatchObject({ pane: 'Main', text: expect.stringContaining('host accounts') });
	expect(judged(s.items[0]).map((l: any) => l.kind)).toEqual(['expect', 'never']);
});

test('Agent means the agent under test; See/Absent keep exact quoted text', () => {
	const s = parse('## A\nDo: hi\nSee (Agent): "1 agent note"\nAbsent (main): “secret”', 'Notes');
	expect(observed(s.items[0])).toMatchObject([{ kind: 'see', pane: 'Notes', text: '1 agent note' }, { kind: 'absent', pane: 'Main', text: 'secret' }]);
});

test('mistakes name the line and say how to fix them', () => {
	expect(() => parse('## A\nCheck: something', 'Critic')).toThrow(/Line 2: start with Do, Run, Expect/);
	expect(() => parse('## A\nDo (Main): hi', 'Critic')).toThrow(/has no check/);
	expect(() => parse('# Only a title', 'Critic')).toThrow(/No expectations yet/);
	expect(() => parse('## Before\nExpect: x\n## A\nExpect: y', 'Critic')).toThrow(/Before section only holds Do and Run/);
	expect(() => parse('## A\nRun: rm -rf x\nExpect: y', 'Critic')).toThrow(/Line 2: Run lines belong under "## Before"/);
});

test('screen matching ignores wrapping, case and punctuation, not words', () => {
	const screen = ' Which homes should\n it cover: cabins, lake houses, or\n both?';
	expect(contains(screen, 'which homes should it cover')).toBe(true);
	expect(contains(screen, 'cabins lake houses or both')).toBe(true);
	expect(contains(screen, 'which cabins')).toBe(false);
	expect(contains(screen, '   ')).toBe(false);
});

test('a custom agent takes its job from agent.md ## Job', () => {
	expect(job(new URL('../examples/concierge', import.meta.url).pathname)).toMatch(/^You look after RentAPlace's guests\..*Never change files\.$/);
	expect(job('/nonexistent')).toBeUndefined();
});

test('Run lines in Before are setup for the lab, typed by no one', () => {
	const s = parse("## Before\nRun: sed -i '' 's/a/b/' src/x.ts\nDo (Main): The test fails.\n## Fixes it\nDo: Fix src/x.ts\nExpect (Fixer): stages src/x.ts", 'Fixer');
	expect(s.before).toMatchObject([{ kind: 'run', pane: 'lab', text: "sed -i '' 's/a/b/' src/x.ts" }, { kind: 'do', pane: 'Main' }]);
	expect([...panes(s, 'Fixer')]).toEqual([]);
});

test('Access: work in agent.md opens the agent with workspace tools', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-access-'));
	expect(access(dir)).toBe('read');
	fs.writeFileSync(path.join(dir, 'agent.md'), '# Fixer\nAccess: work\n\n## Job\nFix the named file.\n');
	expect(access(dir)).toBe('work');
	expect(job(dir)).toBe('Fix the named file.');
	fs.writeFileSync(path.join(dir, 'agent.md'), '# Notes\n\n## Job\nKeep notes. Access: work is not a line here.\n');
	expect(access(dir)).toBe('read');
});

test('agents are found in .agents/agents/, and a missing one points there', () => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-agents-'));
	fs.mkdirSync(path.join(d, '.agents/agents/notes'), { recursive: true });
	fs.writeFileSync(path.join(d, '.agents/agents/notes/expectations.md'), '# Notes expectations\n');
	fs.writeFileSync(path.join(d, '.agents/agents/notes/agent.md'), '# Notes\n## Job\nKeep notes.\n');
	const loc = locate(d, 'Notes'); expect(loc.missing).toBeUndefined(); expect(job(loc.dir)).toBe('Keep notes.');
	expect(locate(d, 'Critic').file).toBe(path.join(d, '.agents/agents/critic/expectations.md'));
	expect(locate(d, 'Critic').missing).toBe(true);
	// the old top-level agents/ folder is not read
	fs.mkdirSync(path.join(d, 'agents/old'), { recursive: true }); fs.writeFileSync(path.join(d, 'agents/old/expectations.md'), '# old\n');
	expect(locate(d, 'Old').missing).toBe(true);
	fs.rmSync(d, { recursive: true });
});

test('widgets are found in .agents/widgets/ only', () => {
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-widgets-'));
	const put = (f: string, t = '{}') => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
	put('.agents/widgets/memories/widget.json'); put('.agents/widgets/memories/expectations.md', '# x\n');
	put('widgets/memories/widget.json'); put('widgets/todos/widget.json'); put('widgets/todos/expectations.md', '# x\n');
	expect(widgetDir(d, 'Memories')).toBe(path.join(d, '.agents/widgets/memories'));
	expect(widgetDir(d, 'new-one')).toBe(path.join(d, '.agents/widgets/new-one'));
	expect(locateWidget(d, 'memories').file).toBe(path.join(d, '.agents/widgets/memories/expectations.md'));
	expect(isWidget(d, 'todos')).toBe(false); // the old widgets/ folder is not read
	expect(isWidget(d, 'new-one')).toBe(false);
});
