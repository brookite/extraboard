// Board configuration <-> the `extraboard-settings` JSON code block.
// Spec: docs/specs/markdown-format.md §2. Pure; no `obsidian` imports.

import {
	BoardConfig,
	defaultBoardConfig,
	PropertyDef,
	PropertyType,
	SectionState,
	StringListOption,
	BadgeColor,
	ViewDef,
	ViewDisplay,
} from './types';
import { normalizeViews, parseViews, toFilter, toSortRules } from './views';
import { parseMinutesClock, formatMinutesClock } from './dates';
import { DEFAULT_DIGEST_TIME, type DigestConfig, type DigestDef } from './digest';
import {
	REMINDER_UNITS,
	isReminderId,
	nextReminderId,
	type ReminderDef,
	type ReminderOffset,
	type ReminderUnit,
} from './reminders';
import { fieldId } from './fieldValue';
import { isEmptyFilter, type FilterNode } from './filter';
import type { SortRule } from './sort';
import type { DateHighlightRule, HighlightUnit } from './dateHighlights';

/** Info string of the fenced block holding the configuration. */
export const SETTINGS_LANG = 'extraboard-settings';

const PROPERTY_TYPES: ReadonlySet<string> = new Set<PropertyType>([
	'color', 'string', 'string-list', 'integer', 'percent',
	'datetime', 'date-range', 'recurrence', 'date-list', 'checkbox',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asString(v: unknown): string | undefined {
	return typeof v === 'string' ? v : undefined;
}

function toBadgeColor(v: unknown): BadgeColor | undefined {
	if (!isRecord(v)) return undefined;
	const bg = asString(v.bg);
	const fg = asString(v.fg);
	if (bg === undefined && fg === undefined) return undefined;
	return { ...(bg !== undefined && { bg }), ...(fg !== undefined && { fg }) };
}

const HIGHLIGHT_UNITS: ReadonlySet<string> = new Set<HighlightUnit>([
	'hour', 'day', 'week', 'month',
]);

/**
 * One `dateHighlights` entry. A malformed rule is dropped rather than kept as
 * junk the matcher would have to guard against on every render; the editor is
 * where an incomplete rule is flagged and preserved (i18n-and-dates.md §3.3).
 */
function toHighlightRule(v: unknown): DateHighlightRule | null {
	if (!isRecord(v)) return null;
	const when = asString(v.when);
	const unit = asString(v.unit);
	const color = asString(v.color);
	if (when !== 'before' && when !== 'after') return null;
	if (unit === undefined || !HIGHLIGHT_UNITS.has(unit)) return null;
	if (color === undefined) return null;
	if (typeof v.amount !== 'number' || !Number.isInteger(v.amount) || v.amount < 0) return null;
	const property = asString(v.property);
	return {
		...(property !== undefined && property !== '' && { property }),
		when,
		amount: v.amount,
		unit: unit as HighlightUnit,
		color,
	};
}

function toPropertyDef(v: unknown): PropertyDef | null {
	if (!isRecord(v)) return null;
	const name = asString(v.name);
	const type = asString(v.type);
	if (!name || !type || !PROPERTY_TYPES.has(type)) return null;
	const def: PropertyDef = { name, type: type as PropertyType };
	if (typeof v.strict === 'boolean') def.strict = v.strict;
	if (Array.isArray(v.options)) {
		const options: StringListOption[] = [];
		for (const o of v.options) {
			if (!isRecord(o)) continue;
			const value = asString(o.value);
			if (value === undefined) continue;
			const bg = asString(o.bg);
			const fg = asString(o.fg);
			options.push({ value, ...(bg !== undefined && { bg }), ...(fg !== undefined && { fg }) });
		}
		def.options = options;
	}
	const time = asString(v.time);
	if (time === 'none' || time === 'optional' || time === 'required') def.time = time;
	if (typeof v.timespan === 'boolean') def.timespan = v.timespan;
	const accent = asString(v.accent);
	if (accent !== undefined && accent !== '') def.accent = accent;
	return def;
}

/** Non-empty, de-duplicated, trimmed names; `undefined` when there are none. */
function toNameList(v: unknown): string[] | undefined {
	if (!Array.isArray(v)) return undefined;
	const out: string[] = [];
	for (const entry of v) {
		const name = asString(entry)?.trim();
		if (name && !out.includes(name)) out.push(name);
	}
	return out.length ? out : undefined;
}

/** One digest kind (digest-and-reminders.md §3.1); `undefined` = off. */
function toDigestDef(v: unknown, weekly: boolean): DigestDef | undefined {
	if (!isRecord(v)) return undefined;
	const minutes = parseMinutesClock(asString(v.time) ?? '');
	const properties = toNameList(v.properties);
	const filter = toFilter(v.filter);
	const sorts = toSortRules(v.sorts);
	const weekStart = v.weekStart;
	return {
		time: minutes === null ? DEFAULT_DIGEST_TIME : formatMinutesClock(minutes),
		...(properties && { properties }),
		...(weekly &&
			typeof weekStart === 'number' &&
			Number.isInteger(weekStart) &&
			weekStart >= 0 &&
			weekStart <= 6 && { weekStart }),
		...(filter && { filter }),
		...(sorts && { sorts }),
	};
}

function toDigest(v: unknown): DigestConfig | undefined {
	if (!isRecord(v)) return undefined;
	const daily = toDigestDef(v.daily, false);
	const weekly = toDigestDef(v.weekly, true);
	if (!daily && !weekly) return undefined;
	return { ...(daily && { daily }), ...(weekly && { weekly }) };
}

function toOffset(v: unknown): ReminderOffset | null {
	if (!isRecord(v)) return null;
	const unit = asString(v.unit);
	if (!unit || !REMINDER_UNITS.includes(unit as ReminderUnit)) return null;
	if (typeof v.amount !== 'number' || !Number.isInteger(v.amount) || v.amount < 0) return null;
	return { dir: v.dir === 'before' ? 'before' : 'after', amount: v.amount, unit: unit as ReminderUnit };
}

/**
 * One reminder (§4.1). Without a property it cannot fire, so it is dropped, as
 * an unparseable property definition is; a bad offset costs only itself.
 */
function toReminder(v: unknown, id: string): ReminderDef | null {
	if (!isRecord(v)) return null;
	const property = asString(v.property)?.trim();
	if (!property) return null;
	const repeat = v.repeat === 'launch' ? 'launch' : 'once';
	const offsets = Array.isArray(v.offsets)
		? v.offsets.map(toOffset).filter((o): o is ReminderOffset => o !== null)
		: [];
	const filter = toFilter(v.filter);
	const endFilter = repeat === 'launch' ? toFilter(v.endFilter) : undefined;
	const sorts = toSortRules(v.sorts);
	return {
		id,
		comment: asString(v.comment)?.trim() ?? '',
		property,
		repeat,
		offsets,
		...(filter && { filter }),
		...(endFilter && { endFilter }),
		...(sorts && { sorts }),
	};
}

/** The reminder list; ids kept when well formed and unique, generated otherwise. */
function toReminders(v: unknown): ReminderDef[] | undefined {
	if (!Array.isArray(v)) return undefined;
	const out: ReminderDef[] = [];
	for (const entry of v) {
		const wanted = isRecord(entry) ? asString(entry.id)?.trim() : undefined;
		const id =
			wanted && isReminderId(wanted) && !out.some((r) => r.id === wanted) ? wanted : nextReminderId(out);
		const reminder = toReminder(entry, id);
		if (reminder) out.push(reminder);
	}
	return out.length ? out : undefined;
}

/** Read a decoded settings object into a BoardConfig, applying every default. */
export function toConfig(raw: unknown): BoardConfig {
	const config: BoardConfig = defaultBoardConfig();
	if (!isRecord(raw)) return config;

	if (typeof raw.version === 'number') config.version = raw.version;
	if (typeof raw.showCardCheckbox === 'boolean') config.showCardCheckbox = raw.showCardCheckbox;

	const dir = asString(raw.cardContentDir);
	if (dir !== undefined) config.cardContentDir = dir;

	const style = asString(raw.progressStyle);
	if (style === 'ring' || style === 'fraction' || style === 'percent') {
		config.progressStyle = style;
	}

	// Read only when present: absent is "follow the plugin setting", which is
	// different from an explicit `false` (kanban-view.md §6.7).
	if (typeof raw.addToTopCompleting === 'boolean') config.addToTopCompleting = raw.addToTopCompleting;
	if (typeof raw.addToTopOther === 'boolean') config.addToTopOther = raw.addToTopOther;
	if (typeof raw.strikeDoneCards === 'boolean') config.strikeDoneCards = raw.strikeDoneCards;

	// Read only when the key is present: an empty list is a board saying "no
	// highlights", which is different from following the plugin setting (§3.2).
	if ('dateHighlights' in raw) {
		config.dateHighlights = Array.isArray(raw.dateHighlights)
			? raw.dateHighlights.map(toHighlightRule).filter((r): r is DateHighlightRule => r !== null)
			: [];
	}

	if (Array.isArray(raw.properties)) {
		config.properties = raw.properties
			.map(toPropertyDef)
			.filter((d): d is PropertyDef => d !== null);
	}

	const digest = toDigest(raw.digest);
	if (digest) config.digest = digest;
	const reminders = toReminders(raw.reminders);
	if (reminders) config.reminders = reminders;

	config.views = normalizeViews(parseViews(raw.views));
	const active = asString(raw.activeView)?.trim();
	config.activeView = active && config.views.some((v) => v.id === active)
		? active
		: config.views[0]!.id;

	if (isRecord(raw.tagColors)) {
		for (const [tag, v] of Object.entries(raw.tagColors)) {
			const c = toBadgeColor(v);
			if (c) config.tagColors[tag] = c;
		}
	}

	return config;
}

/** Section state, empty-pruned; `undefined` when the section holds none. */
function sectionStateToPlain(state: SectionState): Record<string, unknown> | undefined {
	return state.collapsed ? { collapsed: true } : undefined;
}

/** A filter node as JSON: fields by id, empty operands left out (§5). */
function filterToPlain(node: FilterNode): Record<string, unknown> {
	if (node.kind === 'group') {
		return { op: node.op, children: node.children.map(filterToPlain) };
	}
	return {
		field: fieldId(node.field),
		op: node.op,
		...(node.value !== undefined && node.value !== '' && { value: node.value }),
		...(node.value2 !== undefined && node.value2 !== '' && { value2: node.value2 }),
	};
}

function sortsToPlain(sorts: readonly SortRule[]): Record<string, unknown>[] {
	return sorts.map((rule) => ({ field: fieldId(rule.field), dir: rule.dir }));
}

/**
 * One view, minimally. A list view writes `controls` only when it is not the
 * default, and its display state only when it holds any: an untouched list is
 * three keys (list-view.md §5).
 */
/** A view's card settings, empty-pruned; `undefined` when it holds none. */
function displayToPlain(display: ViewDisplay | undefined): Record<string, unknown> | undefined {
	if (!display) return undefined;
	const out: Record<string, unknown> = {};
	if (display.hiddenProperties?.length) out.hiddenProperties = display.hiddenProperties;
	if (display.hideTags) out.hideTags = true;
	if (display.hideCheckbox) out.hideCheckbox = true;
	if (display.hideProgress) out.hideProgress = true;
	if (display.hideColor) out.hideColor = true;
	return Object.keys(out).length ? out : undefined;
}

function viewToPlain(v: ViewDef): Record<string, unknown> {
	const display = displayToPlain(v.display);
	if (v.type === 'calendar') {
		return {
			id: v.id,
			name: v.name,
			type: v.type,
			...(display && { display }),
			dateProperties: v.dateProperties,
			// The pre-0.3.0 key, written alongside: a plugin that only knows it
			// drops a calendar without one, so leaving it out would delete the view
			// from a board opened by an older Obsidian (views.md §4.3).
			dateProperty: v.dateProperties[0] ?? '',
			mode: v.mode,
			...(v.weekNumbers && { weekNumbers: true }),
		};
	}
	if (v.type !== 'list') {
		return { id: v.id, name: v.name, type: v.type, ...(display && { display }) };
	}

	const out: Record<string, unknown> = {
		id: v.id,
		name: v.name,
		type: v.type,
		...(display && { display }),
	};
	if (v.controls !== 'dynamic') out.controls = v.controls;
	if (v.groupBy !== 'section') out.groupBy = v.groupBy;
	if (!isEmptyFilter(v.filter) && v.filter) out.filter = filterToPlain(v.filter);
	if (v.sorts?.length) out.sorts = sortsToPlain(v.sorts);
	const sections: Record<string, unknown> = {};
	for (const [name, state] of Object.entries(v.sections ?? {})) {
		const plain = sectionStateToPlain(state);
		if (plain) sections[name] = plain;
	}
	if (Object.keys(sections).length) out.sections = sections;
	if (v.groupStates) out.groupStates = v.groupStates;
	return out;
}

function digestDefToPlain(def: DigestDef): Record<string, unknown> {
	return {
		time: def.time,
		...(def.properties?.length && { properties: def.properties }),
		...(def.weekStart !== undefined && { weekStart: def.weekStart }),
		...(def.filter && !isEmptyFilter(def.filter) && { filter: filterToPlain(def.filter) }),
		...(def.sorts?.length && { sorts: sortsToPlain(def.sorts) }),
	};
}

function digestToPlain(digest: DigestConfig | undefined): Record<string, unknown> | undefined {
	if (!digest) return undefined;
	const out: Record<string, unknown> = {};
	if (digest.daily) out.daily = digestDefToPlain(digest.daily);
	if (digest.weekly) out.weekly = digestDefToPlain(digest.weekly);
	return Object.keys(out).length ? out : undefined;
}

function reminderToPlain(r: ReminderDef): Record<string, unknown> {
	return {
		id: r.id,
		...(r.comment && { comment: r.comment }),
		property: r.property,
		repeat: r.repeat,
		...(r.offsets.length && { offsets: r.offsets.map((o) => ({ ...o })) }),
		...(r.filter && !isEmptyFilter(r.filter) && { filter: filterToPlain(r.filter) }),
		...(r.repeat === 'launch' &&
			r.endFilter &&
			!isEmptyFilter(r.endFilter) && { endFilter: filterToPlain(r.endFilter) }),
		...(r.sorts?.length && { sorts: sortsToPlain(r.sorts) }),
	};
}

/** Minimal, empty-pruned plain object written into the settings block. */
export function configToPlain(config: BoardConfig): Record<string, unknown> {
	const out: Record<string, unknown> = { version: config.version };
	const views = normalizeViews(config.views);
	out.views = views.map(viewToPlain);
	// The first view is the default, so naming it would be noise.
	if (config.activeView && config.activeView !== views[0]?.id) out.activeView = config.activeView;
	if (config.showCardCheckbox) out.showCardCheckbox = true;
	if (config.cardContentDir) out.cardContentDir = config.cardContentDir;
	if (config.progressStyle) out.progressStyle = config.progressStyle;
	// Written whenever set, `false` included: it is an override, and omitting a
	// `false` would silently turn it back into "follow the plugin".
	if (config.addToTopCompleting !== undefined) out.addToTopCompleting = config.addToTopCompleting;
	if (config.addToTopOther !== undefined) out.addToTopOther = config.addToTopOther;
	if (config.strikeDoneCards !== undefined) out.strikeDoneCards = config.strikeDoneCards;
	// An empty array is written on purpose — it is how a board says "no
	// highlights" instead of "follow the plugin setting".
	if (config.dateHighlights) out.dateHighlights = config.dateHighlights;
	const digest = digestToPlain(config.digest);
	if (digest) out.digest = digest;
	if (config.reminders?.length) out.reminders = config.reminders.map(reminderToPlain);
	if (config.properties.length) out.properties = config.properties;
	if (Object.keys(config.tagColors).length) out.tagColors = config.tagColors;
	return out;
}

const FENCE_OPEN = new RegExp('^`{3}' + SETTINGS_LANG + '[ \\t]*$');
const FENCE_CLOSE = /^`{3}[ \t]*$/;

interface SettingsBlock {
	json: string;
	rest: string;
}

/**
 * The legacy block must start at the first nonblank line. Check that line
 * before looking for a closing fence.
 */
function splitLeadingSettings(body: string): SettingsBlock | null {
	let start = 0;
	while (start < body.length) {
		const open = start;
		const end = body.indexOf('\n', start);
		if (end === -1) return null;
		const line = body.slice(start, end);
		start = end + 1;
		if (line.trim() === '') continue;
		if (!FENCE_OPEN.test(line)) return null;

		const jsonStart = start;
		while (start < body.length) {
			const newline = body.indexOf('\n', start);
			const lineEnd = newline === -1 ? body.length : newline;
			if (FENCE_CLOSE.test(body.slice(start, lineEnd))) {
				const after = body.slice(lineEnd + 1);
				// A footer after an all-blank body is also the first block.
				const rest = open > 0 && after.trim() === '' ? body.slice(0, open - 1) : after;
				return { json: body.slice(jsonStart, start), rest };
			}
			start = lineEnd + 1;
		}
	}
	return null;
}

/** Find the final fenced block by walking back from its closing line. */
function splitTrailingSettings(body: string): SettingsBlock | null {
	const end = body.trimEnd().length;
	if (end < 3 || body.slice(end - 3, end) !== '```') return null;
	const close = body.lastIndexOf('\n', end - 3) + 1;
	if (body.slice(close, end) !== '```' || close < 2) return null;

	// Search only as far as the preceding fence. In generated files the
	// intervening text is a single JSON line, regardless of archive size.
	const separator = body.lastIndexOf('\n```', close - 2);
	if (separator === -1) return null;
	const openEnd = body.indexOf('\n', separator + 1);
	if (!FENCE_OPEN.test(body.slice(separator + 1, openEnd))) return null;
	return { json: body.slice(openEnd + 1, close), rest: body.slice(0, separator) };
}

export function splitSettingsBlock(body: string): SettingsBlock | null {
	// A legacy block takes precedence so archive text in old files stays intact.
	return splitLeadingSettings(body) ?? splitTrailingSettings(body);
}

/** Read the board configuration and remove its fence before parsing the body. */
export function parseBoardSettings(body: string): { config: BoardConfig; body: string } {
	const split = splitSettingsBlock(body);
	if (!split) return { config: defaultBoardConfig(), body };
	let raw: unknown;
	try {
		raw = JSON.parse(split.json);
	} catch {
		raw = undefined;
	}
	return { config: toConfig(raw), body: split.rest };
}

/** The settings block for a config, including its trailing newline. */
export function serializeSettingsBlock(config: BoardConfig): string {
	const json = JSON.stringify(configToPlain(config));
	return '```' + SETTINGS_LANG + '\n' + json + '\n```\n';
}

export function appendSettingsBlock(body: string, config: BoardConfig): string {
	// The added newline belongs to the fence. Keeping it separate preserves
	// exactly how many newlines the body already ends with.
	return (body ? body + '\n' : '') + serializeSettingsBlock(config);
}
