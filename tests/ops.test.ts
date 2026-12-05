import { describe, it, expect } from 'vitest';
import { parseBoard } from '../src/model/parse';
import { serializeBody } from '../src/model/serialize';
import * as ops from '../src/model/ops';
import type { Board } from '../src/model/types';
import { boardHead } from './boardFile';

const FM = boardHead();

const BOARD = [
	FM,
	'## To do',
	'',
	'- First card #work',
	'- Second card',
	'',
	'## Doing',
	'',
	'### Group',
	'',
	'- Grouped card',
	'',
	'## Done %%collapsed%%',
	'',
	'- Shipped',
	'',
].join('\n');

const board = (): Board => parseBoard(BOARD);
const text = (b: Board): string => serializeBody(b);

describe('ops: fidelity', () => {
	it('parses the fixture back to itself', () => {
		expect(serializeBody(board())).toBe(BOARD.slice(FM.length + 1));
	});

	it('leaves the board untouched when an operation is a no-op', () => {
		const b = board();
		expect(ops.renameStack(b, 0, 'To do')).toBe(b);
		expect(ops.setStackCollapsed(b, 0, false)).toBe(b);
		expect(ops.moveStack(b, 0, 0)).toBe(b);
		expect(ops.moveItem(b, { stack: 0, item: 0 }, 0, 0)).toBe(b);
		expect(ops.deleteItem(b, { stack: 5, item: 0 })).toBe(b);
	});

	it('keeps untouched stacks identical by reference', () => {
		const b = board();
		const next = ops.addCard(b, 0, 'Third card');
		expect(next.stacks[1]).toBe(b.stacks[1]);
		expect(next.stacks[2]).toBe(b.stacks[2]);
	});
});

describe('ops: cards', () => {
	it('appends a card at the end of a stack', () => {
		const next = ops.addCard(board(), 0, 'Third card @{foo|bar} #new');
		expect(text(next)).toContain('- Second card\n- Third card @{foo|bar} #new\n\n## Doing');
		const card = next.stacks[0]!.items[2];
		expect(card?.kind === 'card' && card.card.tags).toEqual(['new']);
	});

	it('inserts a card at the top of a stack', () => {
		const next = ops.addCard(board(), 0, 'Zeroth', 0);
		expect(text(next)).toContain('## To do\n\n- Zeroth\n- First card');
	});

	it('rewrites a card from edited text and keeps its trailing lines', () => {
		const b = board();
		const next = ops.setCardText(b, { stack: 0, item: 0 }, 'Renamed @{status|Todo} #work');
		const item = next.stacks[0]!.items[0];
		expect(item?.kind === 'card' && item.card.title).toBe('Renamed');
		expect(text(next)).toContain('- Renamed @{status|Todo} #work\n- Second card');
	});

	it('duplicates a card below the original', () => {
		const next = ops.duplicateItem(board(), { stack: 0, item: 0 });
		expect(text(next)).toContain('- First card #work\n- First card #work\n- Second card');
	});

	it('deletes a card and keeps the blank line before the next stack', () => {
		const next = ops.deleteItem(board(), { stack: 0, item: 1 });
		expect(text(next)).toContain('## To do\n\n- First card #work\n\n## Doing');
	});

	it('leaves an emptied stack as a bare heading', () => {
		const next = ops.deleteItem(board(), { stack: 2, item: 0 });
		expect(text(next).endsWith('## Done %%collapsed%%\n')).toBe(true);
		expect(text(next)).not.toContain('Shipped');
	});

	it('treats a blank or whitespace-only title as untitled', () => {
		const card = (title: string) => ({
			title,
			properties: [],
			tags: [],
			checklist: [],
			trailing: [],
		});
		expect(ops.isCardUntitled(card(''))).toBe(true);
		expect(ops.isCardUntitled(card('   \t '))).toBe(true);
		expect(ops.isCardUntitled(card('First card'))).toBe(false);
	});

	it('deletes every untitled card across the board', () => {
		const b = ops.addCard(board(), 1, '   ', 0);
		const next = ops.deleteUntitledCards(b);
		const doing = next.stacks[1]!.items;
		expect(doing.some((item) => item.kind === 'card' && item.card.title === '')).toBe(false);
		expect(text(next)).toContain('## To do\n\n- First card #work\n- Second card');
	});

	it('is a no-op on a board with no untitled cards', () => {
		const b = board();
		expect(ops.deleteUntitledCards(b)).toBe(b);
	});
});

describe('ops: moving items', () => {
	it('moves a card to another stack before a given item', () => {
		const next = ops.moveItem(board(), { stack: 0, item: 0 }, 1, 1);
		expect(text(next)).toContain('## To do\n\n- Second card\n\n## Doing\n\n### Group\n\n- First card #work\n- Grouped card');
	});

	it('moves a card to the end of a collapsed stack without expanding it', () => {
		const next = ops.moveItem(board(), { stack: 0, item: 1 }, 2, null);
		expect(text(next)).toContain('## Done %%collapsed%%\n\n- Shipped\n- Second card\n');
		expect(next.stacks[2]?.collapsed).toBe(true);
	});

	it('reorders within a stack using pre-move indexes', () => {
		// Drag "First card" below "Second card": the item after the drop point is
		// still addressed by its pre-move index.
		const next = ops.moveItem(board(), { stack: 0, item: 0 }, 0, null);
		expect(text(next)).toContain('- Second card\n- First card #work');
	});

	it('moves a divider along with nothing else', () => {
		const next = ops.moveItem(board(), { stack: 1, item: 0 }, 1, null);
		expect(text(next)).toContain('## Doing\n\n- Grouped card\n\n### Group\n\n');
	});
});

describe('ops: stacks and dividers', () => {
	it('adds a stack at the end with a blank line separator', () => {
		const next = ops.addStack(board(), 'New');
		expect(text(next).endsWith('- Shipped\n\n## New\n')).toBe(true);
	});

	it('adds a stack in the middle', () => {
		const next = ops.addStack(board(), 'New', 1);
		expect(text(next)).toContain('- Second card\n\n## New\n\n## Doing');
	});

	it('renames, collapses and deletes stacks', () => {
		let b = ops.renameStack(board(), 0, 'Backlog');
		b = ops.setStackCollapsed(b, 0, true);
		expect(text(b)).toContain('## Backlog %%collapsed%%');
		b = ops.setStackCollapsed(b, 2, false);
		expect(text(b)).toContain('## Done\n');
		b = ops.deleteStack(b, 0, {});
		expect(text(b).startsWith('## Doing')).toBe(true);
	});

	it('moves a stack before another', () => {
		const next = ops.moveStack(board(), 2, 0);
		expect(text(next).startsWith('## Done %%collapsed%%\n\n- Shipped\n\n## To do')).toBe(true);
	});

	it('adds named and plain dividers', () => {
		let b = ops.addDivider(board(), 0, 'Later');
		b = ops.addDivider(b, 0, undefined);
		expect(text(b)).toContain('- Second card\n\n### Later\n\n---\n\n## Doing');
	});

	it('adds a divider at the top of a stack, above its cards (§6.7)', () => {
		const next = ops.addDivider(board(), 0, 'Now', 0);
		expect(text(next).startsWith('## To do\n\n### Now\n\n- First card #work')).toBe(true);
	});

	it('adds a card right under a divider, opening a collapsed one (§6.3)', () => {
		const collapsed = ops.setDividerCollapsed(board(), { stack: 1, item: 0 }, true);
		const next = ops.addCardUnderDivider(collapsed, { stack: 1, item: 0 }, 'New');
		expect(text(next)).toContain('## Doing\n\n### Group\n\n- New\n- Grouped card');
		const b = board();
		// Not a divider: nothing to add under.
		expect(ops.addCardUnderDivider(b, { stack: 0, item: 0 }, 'x')).toBe(b);
	});

	it('completes a card added under a divider in a completing stack', () => {
		const b = parseBoard([FM, '## Done %%completes%%', '', '---', '', '- [x] Old', ''].join('\n'));
		const next = ops.addCardUnderDivider(b, { stack: 0, item: 0 }, 'New');
		expect(text(next)).toContain('---\n\n- [x] New\n- [x] Old');
	});

	it('renames a divider and toggles its collapse', () => {
		let b = ops.renameDivider(board(), { stack: 1, item: 0 }, 'Renamed');
		b = ops.setDividerCollapsed(b, { stack: 1, item: 0 }, true);
		expect(text(b)).toContain('### Renamed %%collapsed%%');
	});

	it('duplicates a named divider after its group, without its cards (§6.3)', () => {
		const b = parseBoard(
			[
				FM,
				'## Doing',
				'',
				'### Front %%collapsed%% %%color|#f00%%',
				'',
				'- A',
				'',
				'---',
				'',
				'- B',
				'',
				'### Back',
				'',
				'- C',
				'',
			].join('\n'),
		);
		const next = ops.duplicateDivider(b, { stack: 0, item: 0 });
		const items = next.stacks[0]!.items;
		// Past the nested `---` and its card, in front of the next named divider.
		expect(items.map((i) => (i.kind === 'card' ? i.card.title : (i.divider.name ?? '---')))).toEqual([
			'Front',
			'A',
			'---',
			'B',
			'Front',
			'Back',
			'C',
		]);
		const copy = items[4];
		expect(copy?.kind === 'divider' && copy.divider).toMatchObject({ color: '#f00', collapsed: false });
		// The original keeps its state.
		expect(items[0]?.kind === 'divider' && items[0].divider.collapsed).toBe(true);
	});

	it('duplicates the last named divider to the end of the stack', () => {
		const next = ops.duplicateDivider(board(), { stack: 1, item: 0 });
		expect(text(next)).toContain('## Doing\n\n### Group\n\n- Grouped card\n\n### Group\n\n## Done');
	});

	it('does not duplicate a plain divider or a card', () => {
		const b = parseBoard([FM, '## Doing', '', '---', '', '- A', ''].join('\n'));
		expect(ops.duplicateDivider(b, { stack: 0, item: 0 })).toBe(b);
		expect(ops.duplicateDivider(b, { stack: 0, item: 1 })).toBe(b);
	});

	it('drops a divider name to make it plain', () => {
		const next = ops.renameDivider(board(), { stack: 1, item: 0 }, undefined);
		expect(text(next)).toContain('## Doing\n\n---\n\n- Grouped card');
	});
});

describe('ops: queries', () => {
	it('counts cards, ignoring dividers', () => {
		const b = board();
		expect(ops.cardCount(b.stacks[0]!)).toBe(2);
		expect(ops.cardCount(b.stacks[1]!)).toBe(1);
	});

	it('reports items hidden by a collapsed divider', () => {
		const b = ops.setDividerCollapsed(board(), { stack: 1, item: 0 }, true);
		expect([...ops.hiddenItems(b.stacks[1]!)]).toEqual([1]);
		expect([...ops.hiddenItems(b.stacks[0]!)]).toEqual([]);
	});

	it('hides a nested `---` with its named group, and a `---` only its own run (list-view.md §1.5)', () => {
		const stack = (named: boolean, plain: boolean) =>
			parseBoard(
				[
					FM,
					'## S',
					'',
					`### A${named ? ' %%collapsed%%' : ''}`,
					'',
					'- a',
					'',
					plain ? '--- %%collapsed%%' : '---',
					'',
					'- n1',
					'- n2',
					'',
					'### B',
					'',
					'- b',
					'',
				].join('\n'),
			).stacks[0]!;
		// Items: 0 ### A, 1 a, 2 ---, 3 n1, 4 n2, 5 ### B, 6 b.
		const named = stack(true, false);
		const hidden = ops.hiddenItems(named);
		expect([...hidden]).toEqual([1, 2, 3, 4]);
		// The count is cards only: the swallowed `---` is not one.
		expect(ops.hiddenCardsAfter(named, hidden, 0)).toBe(3);
		const plain = stack(false, true);
		const plainHidden = ops.hiddenItems(plain);
		expect([...plainHidden]).toEqual([3, 4]);
		expect(ops.hiddenCardsAfter(plain, plainHidden, 2)).toBe(2);
		// Collapsed inside a collapsed group, the `---` is simply hidden with it.
		expect([...ops.hiddenItems(stack(true, true))]).toEqual([1, 2, 3, 4]);
	});
});

describe('ops: layout normalization', () => {
	it('is idempotent — re-applying an edit does not reflow the file', () => {
		const once = ops.addCard(board(), 0, 'X');
		const twice = ops.deleteItem(once, { stack: 0, item: 2 });
		expect(serializeBody(twice)).toBe(BOARD.slice(FM.length + 1));
	});

	it('normalizes a stack that was written without blank lines', () => {
		const dense = [FM, '## A', '- one', '- two', '## B', '- three', ''].join('\n');
		const next = ops.addCard(parseBoard(dense), 0, 'four');
		// Only the edited stack is reflowed; the untouched one keeps its shape.
		expect(text(next)).toBe('## A\n\n- one\n- two\n- four\n\n## B\n- three\n');
	});
});
