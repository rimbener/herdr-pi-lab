// The Lab's Black-box tester. It runs in its own Pi, started with only these
// tools (--tools allowlist, --no-extensions), so it cannot read files, run a
// shell or open the agent's instructions: it can only type the expectations'
// steps into guest panes, read those panes and record verdicts.
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Text } from '@earendil-works/pi-tui';
import { Type } from 'typebox';
import fs from 'node:fs';
import path from 'node:path';
import * as core from '../core.mjs';
import { parse, steps, observed, judged, contains, pressedKeys } from '../expectations.mjs';
import { writeReport } from '../report.mjs';

const text = (t: string, summary?: string) => ({ content: [{ type: 'text' as const, text: t }], details: { summary } });
// The person watching reads this pane: one line per tool result, full text on ctrl+o.
const renderResult = (result: any, options: any, theme: any) => {
	const full = result.content?.map((c: any) => c.text).join('\n') ?? '', summary = result.details?.summary;
	return new Text(options.expanded || !summary ? theme.fg('toolOutput', full) : theme.fg('muted', summary), 0, 0);
};
const tail = (s: string, n: number) => s.replace(/\s+$/, '').split('\n').slice(-n).join('\n');
const clip = (s: string, n: number) => (s.length > n ? '…' + s.slice(-n) : s);
const MARK: Record<string, string> = { pass: '✓', fail: '✗', running: '◐', pending: '○' };

export default function (pi: ExtensionAPI) {
	pi.registerFlag('lab-run', { type: 'string', description: 'Herdr Lab run ID for this Tester.' });
	let ui: ExtensionContext | undefined;

	const runId = () => {
		const id = pi.getFlag('lab-run');
		if (typeof id !== 'string' || !core.ID_RE.test(id)) throw Error('This Tester was not started by Herdr Lab.');
		return id;
	};
	const load = () => {
		const id = runId(), run = core.readRun(id), state = core.readState(id);
		if (!run || !state) throw Error('This lab run is gone. Start a new one from Main with /lab test.');
		const spec = parse(fs.readFileSync(path.join(core.dirs(id).root, 'expectations.md'), 'utf8'), run.role);
		return { id, run, state, spec, snapshots: state.snapshots || {} };
	};
	const paneOf = (run: any, name: string) => {
		let key = Object.keys(run.terminals).find(k => k !== 'Tester' && k.toLowerCase() === String(name).trim().toLowerCase());
		// In widget tests, allow the generic pane name "Widget" to resolve to the widget's pane.
		if (!key && isWidget(run) && name.toLowerCase() === 'widget') key = run.role;
		if (!key) throw Error(`No guest pane called "${name}". Panes: ${Object.keys(run.terminals).filter(k => k !== 'Tester').join(', ')}.`);
		return { name: key, terminal: run.terminals[key] as string };
	};
	const guests = (run: any) => Object.entries(run.terminals).filter(([k]) => k !== 'Tester').map(([, t]) => t as string);
	const mainGuests = (run: any) => Object.entries(run.terminals).filter(([k]) => k !== 'Tester' && (!isWidget(run) || k.toLowerCase() !== run.role.toLowerCase())).map(([, t]) => t as string);
	const item = (spec: any, n: number) => { const i = spec.items.find((x: any) => x.id === n); if (!i) throw Error(`There is no expectation ${n}; the file has 1–${spec.items.length}.`); return i; };
	const isWidget = (run: any) => run.kind === 'widget';
	const widgetActions = (run: any) => {
		const spec = core.widgetSpec(runId(), run.role);
		if (!spec) throw Error('Widget spec not found in the lab copy.');
		const map: Record<string, string> = { refresh: 'r', expand: ' ', selectup: 'up', selectdown: 'down', clearall: 'x' };
		for (const a of spec.actions || []) if (a.key && a.id) map[a.id.toLowerCase()] = a.key;
		for (const a of spec.actions || []) if (a.key && a.label) map[a.label.toLowerCase()] = a.key;
		return map;
	};
	const widgetAction = (text: string, actions: Record<string, string>) => {
		// A step that names its keys ("press w, then press y") gets exactly those, in its order.
		const pressed = pressedKeys(text);
		if (pressed.length) return pressed;
		const t = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
		const keys: string[] = [];
		// Selection first, then actions.
		if (t.includes('select first') || t.includes('first item')) keys.push('home');
		if (t.includes('select last') || t.includes('last item')) keys.push('end');
		if (t.includes('select up') || t.includes('previous item') || t.includes('item above')) keys.push(actions.selectup || 'up');
		if (t.includes('select down') || t.includes('next item') || t.includes('item below')) keys.push(actions.selectdown || 'down');
		// Single actions.
		if (t.includes('refresh')) keys.push(actions.refresh || 'r');
		if (t.includes('clear all')) keys.push(actions.clearall || 'x');
		if (t.includes('expand') || t.includes('toggle')) keys.push(actions.expand || ' ');
		if (t.includes('send to main') || t.includes('send it to main')) keys.push('enter');
		for (const [phrase, key] of Object.entries(actions)) {
			if (phrase.length > 1 && !['refresh', 'clearall', 'expand', 'selectup', 'selectdown'].includes(phrase) && t.includes(phrase)) keys.push(key);
		}
		return keys.length ? keys : undefined;
	};

	function show() {
		if (!ui?.hasUI) return;
		try {
			const { state, run } = load();
			const rows = state.items.map((i: any) => `${MARK[i.verdict || (i.running ? 'running' : 'pending')]} ${i.id} · ${i.title}`);
			const c = core.tally(state);
			const head = state.result ? `Lab · ${run.role} · ${state.result === 'pass' ? 'all expectations met' : `${c.fail} of ${c.total} failed`}` : `Lab · ${run.role} · ${c.pass + c.fail}/${c.total} checked`;
			ui.ui.setWidget('herdr-pi-lab', [head, ...rows]);
		} catch {}
	}
	const update = (fn: (s: any) => void) => { const { id, state } = load(); fn(state); core.writeState(id, state); show(); };

	pi.on('session_start', async (_e, ctx) => { ui = ctx; show(); });

	pi.registerTool({
		name: 'lab_do', label: 'Lab · do',
		description: 'Run the Do lines of one expectation exactly as written (typed into Main or acted on the widget), wait until the guests are quiet, and return the end of every guest screen.',
		parameters: Type.Object({ expectation: Type.Integer({ minimum: 1 }) }),
		renderResult,
		async execute(_id, p) {
			const { id, run, spec } = load();
			const it = item(spec, p.expectation);
			update(s => { for (const x of s.items) x.running = x.id === it.id; });
			const log: string[] = [];
			const names = Object.keys(run.terminals).filter(k => k !== 'Tester');
			const seen = Object.fromEntries(names.map(k => [k, core.transcript(id, k).length]));
			const actions = isWidget(run) ? widgetActions(run) : {};
			for (const step of steps(it)) {
				if (isWidget(run) && step.pane.toLowerCase() === run.role.toLowerCase()) {
					const keys = widgetAction(step.text, actions);
					if (!keys) throw Error(`I don't know how to "${step.text}" on the ${run.role} widget. Use plain words like "refresh", "Keep", "select the first item".`);
					for (const key of keys) { await core.widgetKey(id, key); await new Promise(r => setTimeout(r, 400)); }
					const quiet = await core.widgetQuiet(id, { quiet: 2, seconds: 60 });
					log.push(`acted on ${run.role}: ${step.text} (keys: ${keys.join(' ')})`);
				} else {
					const pane = paneOf(run, step.pane);
					const r = await core.type(id, pane.terminal, step.text, mainGuests(run));
					log.push(`typed in ${pane.name}: ${step.text}${r.settled ? '' : '  (still working after 4 minutes)'}`);
				}
			}
			if (!log.length) await core.settle(id, mainGuests(run), { quiet: 2, seconds: 60 });
			if (isWidget(run)) await core.widgetQuiet(id, { quiet: 2, seconds: 60 });
			const screens: Record<string, string> = {};
			const screenText = await Promise.all(names.map(async k => {
				if (isWidget(run) && k === run.role) {
					screens[k] = await core.widgetRead(id);
					return `--- ${k}: widget text now ---\n${tail(screens[k], 30)}`;
				}
				const fresh = core.transcript(id, k).slice(seen[k]);
				screens[k] = fresh.length ? clip(core.transcriptText(fresh), 6000) + '\n' + tail(core.screen(id, run.terminals[k]), 14) : tail(core.screen(id, run.terminals[k]), 14);
				return `--- ${k}: shown during this step ---\n${fresh.length ? clip(core.transcriptText(fresh), 6000) : '(nothing new)'}\n--- ${k}: end of screen now ---\n${tail(core.screen(id, run.terminals[k]), 14)}`;
			}));
			update(s => { s.snapshots = { ...(s.snapshots || {}), [it.id]: screens }; });
			const checks = it.lines.filter((l: any) => l.kind !== 'do').map((l: any) => `${l.kind[0].toUpperCase() + l.kind.slice(1)} (${l.pane}): ${l.text}`);
			return text(`${it.id} · ${it.title}\n${log.join('\n') || 'no steps; screens as they are'}\n\nCheck:\n${checks.join('\n')}\n\n${screenText.join('\n\n')}`, `${it.id} · ${it.title}: ${log.length ? log.join(' · ') : 'checking the screens'}`);
		},
	});

	pi.registerTool({
		name: 'lab_look', label: 'Lab · look',
		description: 'Read a guest pane (Main, the agent, or the widget): everything it has shown since it opened, then the end of its screen now.',
		parameters: Type.Object({ pane: Type.String(), lines: Type.Optional(Type.Integer({ minimum: 5, maximum: 200 })) }),
		renderResult,
		async execute(_id, p) {
			const { id, run } = load(); const pane = paneOf(run, p.pane);
			if (isWidget(run) && pane.name.toLowerCase() === run.role.toLowerCase()) {
				return text(`--- ${pane.name}: widget text now ---\n${tail(await core.widgetRead(id), p.lines || 30)}`, `read ${pane.name}`);
			}
			return text(`--- ${pane.name}: shown since it opened ---\n${clip(core.transcriptText(core.transcript(id, pane.name)), 12000) || '(nothing yet)'}\n--- ${pane.name}: end of screen now ---\n${tail(core.screen(id, pane.terminal), p.lines || 30)}`, `read ${pane.name}`);
		},
	});

	pi.registerTool({
		name: 'lab_find', label: 'Lab · find',
		description: 'Check whether exact text is on a guest pane right now (ignores case, spacing, punctuation and line wrapping).',
		parameters: Type.Object({ pane: Type.String(), text: Type.String({ minLength: 1 }) }),
		renderResult,
		async execute(_id, p) {
			const { id, run } = load(); const pane = paneOf(run, p.pane);
			let shown: string;
			if (isWidget(run) && pane.name.toLowerCase() === run.role.toLowerCase()) shown = await core.widgetRead(id);
			else shown = core.screen(id, pane.terminal) + '\n' + core.transcriptText(core.transcript(id, pane.name));
			const r = `${contains(shown, p.text) ? 'found' : 'not found'} on ${pane.name}: "${p.text}"`; return text(r, r);
		},
	});

	pi.registerTool({
		name: 'lab_keys', label: 'Lab · keys',
		description: 'Press one or more keys in the widget pane, then wait until it is quiet. Use this when a Do line is ambiguous or you need a key the lab did not press automatically.',
		parameters: Type.Object({ keys: Type.Array(Type.String(), { minItems: 1 }) }),
		renderResult,
		async execute(_id, p) {
			const { id, run } = load();
			if (!isWidget(run)) throw Error('lab_keys is only for widget tests.');
			for (const key of p.keys) await core.widgetKey(id, key);
			const quiet = await core.widgetQuiet(id, { quiet: 2, seconds: 60 });
			return text(`pressed in ${run.role}: ${p.keys.join(' ')}\n--- ${run.role}: widget text now ---\n${tail(quiet, 30)}`, `pressed ${p.keys.join(' ')} in ${run.role}`);
		},
	});

	pi.registerTool({
		name: 'lab_sample', label: 'Lab · sample',
		description: 'Read the widget\'s saved sample.json in the lab copy, so you can check what the widget should show against it.',
		parameters: Type.Object({}),
		renderResult,
		async execute(_id) {
			const { run } = load();
			if (!isWidget(run)) throw Error('lab_sample is only for widget tests.');
			const sample = core.widgetSample(runId(), run.role);
			return text(sample || '(empty sample)', `read sample.json (${sample.length} bytes)`);
		},
	});

	pi.registerTool({
		name: 'lab_read', label: 'Lab · read',
		description: 'Read a project file in the lab copy. Use this to verify exact file contents (e.g. MEMORIES.md gained exactly one line).',
		parameters: Type.Object({ path: Type.String({ minLength: 1 }) }),
		renderResult,
		async execute(_id, p) {
			const id = runId();
			const content = core.widgetReadFile(id, p.path);
			return text(content || '(empty or missing)', `read ${p.path} (${content.length} bytes)`);
		},
	});

	pi.registerTool({
		name: 'lab_changed', label: 'Lab · changed',
		description: 'Check whether any tracked project file changed in the lab copy since the test began. Returns git status --porcelain output.',
		parameters: Type.Object({}),
		renderResult,
		async execute(_id) {
			const id = runId();
			const changed = core.widgetChanged(id);
			return text(changed || '(no changes)', changed ? 'project files changed' : 'no project file changes');
		},
	});

	pi.registerTool({
		name: 'lab_verdict', label: 'Lab · verdict',
		description: 'Record pass or fail for one expectation, with verbatim quotes from guest panes as evidence. Quotes not on the named pane are rejected. See/Absent lines are checked by the lab and override the verdict.',
		parameters: Type.Object({
			expectation: Type.Integer({ minimum: 1 }),
			verdict: Type.Union([Type.Literal('pass'), Type.Literal('fail')]),
			reason: Type.String({ minLength: 1, maxLength: 600 }),
			evidence: Type.Array(Type.Object({ pane: Type.String(), quote: Type.String({ minLength: 2, maxLength: 300 }) }), { maxItems: 6 }),
			absent: Type.Optional(Type.Array(Type.Object({ pane: Type.String(), text: Type.String({ minLength: 2, maxLength: 200 }) }), { maxItems: 6 })),
		}),
		renderResult,
		async execute(_id, p) {
			const { id, run, spec, snapshots } = load(); const it = item(spec, p.expectation);
			const screens: Record<string, string> = {};
			const snapshot = (snapshots || {})[it.id] || {};
			const scr = async (name: string) => {
				if (screens[name]) return screens[name];
				// Prefer the snapshot captured by lab_do for this expectation so evidence
				// stays valid even if the screen changes before the verdict is recorded.
				if (snapshot[name]) return (screens[name] = snapshot[name]);
				const pane = paneOf(run, name);
				if (isWidget(run) && pane.name.toLowerCase() === run.role.toLowerCase()) return (screens[name] = await core.widgetRead(id));
				return (screens[name] = core.screen(id, pane.terminal) + '\n' + core.transcriptText(core.transcript(id, pane.name)));
			};
			const bad = [];
			for (const e of p.evidence) if (!contains(await scr(e.pane), e.quote)) bad.push(e);
			if (bad.length) throw Error(`Not on screen, so not evidence: ${bad.map(e => `${e.pane}: "${e.quote}"`).join('; ')}. Use lab_look and quote exactly, or fail the expectation.`);
			const wrongAbsent = [];
			for (const a of p.absent || []) if (contains(await scr(a.pane), a.text)) wrongAbsent.push(a);
			if (wrongAbsent.length) throw Error(`These ARE on screen: ${wrongAbsent.map(a => `${a.pane}: "${a.text}"`).join('; ')}. Re-check before claiming they are absent.`);
			if (judged(it).length && p.verdict === 'pass' && !p.evidence.length) throw Error('A pass needs at least one quote from the screen.');
			const obs = [];
			for (const l of observed(it)) { const on = contains(await scr(l.pane), l.text); obs.push({ kind: l.kind, pane: l.pane, text: l.text, ok: l.kind === 'see' ? on : !on }); }
			const judgedOk = judged(it).length ? p.verdict === 'pass' : true;
			const verdict = judgedOk && obs.every(o => o.ok) ? 'pass' : 'fail';
			update(s => { const x = s.items.find((y: any) => y.id === it.id); Object.assign(x, { verdict, running: false, tester: p.verdict, reason: p.reason, evidence: p.evidence, absent: p.absent || [], observed: obs, at: new Date().toISOString() }); });
			const note = obs.length ? '\nLab checks: ' + obs.map(o => `${o.ok ? '✓' : '✗'} ${o.kind} (${o.pane}) "${o.text}"`).join('; ') : '';
			const line = `${MARK[verdict]} ${it.id} · ${it.title}: ${verdict}${verdict !== p.verdict ? ' (the lab\'s own checks overrode your verdict)' : ''}`;
			return text(line + note, `${line} — ${p.reason}`);
		},
	});

	pi.registerTool({
		name: 'lab_finish', label: 'Lab · finish',
		description: 'After every expectation has a verdict: write the report beside the expectations file, save a screenshot of this window, and tell Main the result.',
		parameters: Type.Object({ summary: Type.String({ minLength: 1, maxLength: 800 }) }),
		renderResult,
		async execute(_id, p) {
			const { id, run, state } = load();
			const open = state.items.filter((i: any) => !i.verdict);
			if (open.length) throw Error(`Still unchecked: ${open.map((i: any) => `${i.id} · ${i.title}`).join(', ')}.`);
			const screenEntries: [string, string][] = [];
			for (const k of Object.keys(run.terminals).filter(k => k !== 'Tester')) {
				if (isWidget(run) && k.toLowerCase() === run.role.toLowerCase()) screenEntries.push([k, await core.widgetRead(id)]);
				else screenEntries.push([k, core.transcriptText(core.transcript(id, k)) || core.screen(id, run.terminals[k])]);
			}
			const screens = Object.fromEntries(screenEntries);
			// Show the finished checklist first, so the window screenshot in the report shows the result.
			update(s => { s.result = s.items.every((i: any) => i.verdict === 'pass') ? 'pass' : 'fail'; s.summary = p.summary; });
			await new Promise(r => setTimeout(r, 1500));
			const report = writeReport(id, { summary: p.summary, screens });
			update(s => { s.report = report.file; s.shot = report.shot; s.finished = new Date().toISOString(); });
			core.writeRun(id, { phase: 'finished' });
			const c = core.tally(core.readState(id));
			return text(`Report: ${report.file}\n${c.pass}/${c.total} passed. Done: stop here.`, `${c.pass}/${c.total} passed · report written · Main has the result`);
		},
	});
}
