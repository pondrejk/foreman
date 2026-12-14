// @vitest-environment jsdom

/**
 * The bulk-selection oracle checks the public results of useBulkSelect after
 * each action. Row checkboxes, page completion, result-set completion, the
 * count, and the bulk query describe the same set of selectable rows.
 *
 * selectAll(true); selectOne(false, 1) // → row 1 is excluded and its page is partial
 * selectOne(true, 1) // → the exclusion clears and the result set is complete
 * selectNone() // → no rows remain selected
 *
 * An exclusion on a different page leaves the current page complete. The
 * current page and the complete result set are distinct observations.
 *
 * For every page with selectable rows, page completion means all those rows
 * are selected. For every nonempty selectable result set, result-set
 * completion means every selectable row is selected. These behaviors follow
 * from the SelectAllCheckbox controls and the Foreman Oracles session
 * decision on December 14, 2026.
 *
 * For every supported selection sequence, the row indicators and count
 * agree with the selected IDs. A bulk query for a nonempty selection includes
 * those IDs or combines the active search with the deselected IDs. The
 * inclusion, exclusion, search, and filter tests in TableHooks.test.js
 * describe the public query format.
 *
 * The model holds the selected IDs directly. The driver visits two pages,
 * records the hook after each action, and decodes query clauses into the
 * affected IDs and scope. Fixed histories cover prior page selection, an
 * exclusion on the other page, and clearing the last selection.
 *
 * The fixture uses unique numeric IDs and a stable search and filter. Search
 * replacement, initial selections, custom IDs, default selection, and
 * Select page from a partial Select all have their own contracts. Empty and wholly unselectable pages have no stated
 * page-completion rule.
 */

import { act, renderHook } from '@testing-library/react/pure';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { useBulkSelect } from '../webpack/assets/javascripts/react_app/components/PF4/TableIndexPage/Table/TableHooks.js';

type Row = { id: number; selectable: boolean };
type History = {
  first: boolean[];
  second: boolean[];
  search: string;
  filter: string;
  selectFirstPage: boolean;
  deselectSecondPage: boolean;
  restore: boolean;
};

const always = [true];
const withDisabled = [true, false];
const page = fc.array(fc.boolean(), { minLength: 1, maxLength: 4 });

const examples = {
  single: {
    first: always,
    second: [],
    search: '',
    filter: '',
    selectFirstPage: true,
    deselectSecondPage: false,
    restore: false,
  },
  acrossPages: {
    first: withDisabled,
    second: always,
    search: 'name ~ alpha',
    filter: 'status = ok',
    selectFirstPage: true,
    deselectSecondPage: true,
    restore: true,
  },
};

const histories = {
  arbitrary: fc.record({
    first: page,
    second: fc.array(fc.boolean(), { maxLength: 4 }),
    search: fc.constantFrom('', 'name ~ alpha'),
    filter: fc.constantFrom('', 'status = ok'),
    selectFirstPage: fc.boolean(),
    deselectSecondPage: fc.boolean(),
    restore: fc.boolean(),
  }),
  fixedSeeds: [20261214],
  runs: 25,
  fixed: [
    {
      name: 'single result excluded after selecting the page',
      history: examples.single,
    },
    { name: 'exclude a row on the other page', history: examples.acrossPages },
  ],
};

type Action =
  | { kind: 'page'; index: number }
  | { kind: 'row'; id: number; checked: boolean }
  | { kind: 'selectPage' }
  | { kind: 'selectAll' }
  | { kind: 'clear' };

function plan(history: History) {
  const rows = (flags: boolean[], offset: number) =>
    flags.map((selectable, index) => ({ id: offset + index + 1, selectable }));
  const pages = [
    rows(history.first, 0),
    rows(history.second, history.first.length),
  ];
  const selectable = pages
    .flat()
    .filter(row => row.selectable)
    .map(row => row.id);
  const index = history.deselectSecondPage ? 1 : 0;
  const target = pages[index].find(row => row.selectable);
  const actions: Action[] = [{ kind: 'page', index: 0 }];
  const firstRow = pages[0].find(isSelectable);
  if (firstRow) {
    actions.push(
      { kind: 'row', checked: true, id: firstRow.id },
      { kind: 'page', index: 1 },
      { kind: 'page', index: 0 },
      { kind: 'row', checked: false, id: firstRow.id }
    );
  }
  if (history.selectFirstPage) actions.push({ kind: 'selectPage' });
  actions.push({ kind: 'selectAll' });
  if (target) {
    actions.push(
      { kind: 'page', index },
      { kind: 'row', checked: false, id: target.id }
    );
    actions.push({ kind: 'page', index: 1 - index }, { kind: 'page', index });
    if (history.restore)
      actions.push({ kind: 'row', checked: true, id: target.id });
  }
  actions.push({ kind: 'clear' });
  return { pages, selectable, actions };
}

function model(history: History) {
  const { pages, selectable, actions } = plan(history);
  let currentPage = pages[0];
  let selected = new Set<number>();
  let all = false;

  return actions.map(action => {
    switch (action.kind) {
      case 'page':
        currentPage = pages[action.index];
        break;
      case 'selectPage':
        currentPage
          .filter(row => row.selectable)
          .forEach(row => selected.add(row.id));
        break;
      case 'selectAll':
        all = true;
        selected = new Set(selectable);
        break;
      case 'row':
        if (action.checked) selected.add(action.id);
        else selected.delete(action.id);
        break;
      case 'clear':
        all = false;
        selected.clear();
        break;
    }

    const available = currentPage.filter(row => row.selectable);
    return {
      page: available.length
        ? available.every(row => selected.has(row.id))
        : null,
      complete: selectable.length
        ? selectable.every(id => selected.has(id))
        : null,
      selection: {
        count: selected.size,
        rows: currentPage.map(row => selected.has(row.id)),
        query: selected.size
          ? {
              operation: all ? 'exclude' : 'include',
              ids: all
                ? selectable.filter(id => !selected.has(id))
                : [...selected].sort((a, b) => a - b),
              scope: all
                ? [history.search, history.filter].filter(Boolean).sort()
                : [],
            }
          : null,
      },
    };
  });
}

// Foreman's query tests specify the membership operators. Parse them at
// the boundary so the check can compare IDs independently of clause order.
function decodeQuery(query: string) {
  const clauses = query ? query.split(' and ') : [];
  const membership = clauses.find(clause => /^id !?\^ /.test(clause));
  const match = membership?.match(/^id (!?\^) \((\d+(?:,\d+)*)\)$/);
  if (membership && !match) return { malformed: query };
  return {
    operation: match?.[1] === '^' ? 'include' : 'exclude',
    ids: match
      ? match[2]
          .split(',')
          .map(Number)
          .sort((a, b) => a - b)
      : [],
    scope: clauses.filter(clause => clause !== membership).sort(),
  };
}

const isSelectable = (row: Row) => row.selectable;

function drive(
  history: History,
  observe: (checkpoint: string, value: unknown) => void
) {
  const { pages, selectable, actions } = plan(history);
  const metadata = {
    total: pages.flat().length,
    selectable: selectable.length,
  };
  let currentPage = pages[0];

  try {
    const hook = renderHook(
      ({ results }: { results: Row[] }) =>
        useBulkSelect({
          results,
          metadata,
          isSelectable,
          initialSearchQuery: history.search,
          filtersQuery: history.filter,
        }),
      { initialProps: { results: currentPage } }
    );

    try {
      actions.forEach((action, index) => {
        try {
          if (action.kind === 'page') {
            currentPage = pages[action.index];
            hook.rerender({ results: currentPage });
          } else {
            act(() => {
              const state = hook.result.current;
              switch (action.kind) {
                case 'row':
                  state.selectOne(
                    action.checked,
                    action.id,
                    currentPage.find(row => row.id === action.id)
                  );
                  break;
                case 'selectPage':
                  state.selectPage();
                  break;
                case 'selectAll':
                  state.selectAll(true);
                  break;
                case 'clear':
                  state.selectNone();
                  break;
              }
            });
          }
          const state = hook.result.current;
          observe(String(index), {
            page: currentPage.some(isSelectable)
              ? state.areAllRowsOnPageSelected()
              : null,
            complete: selectable.length ? state.areAllRowsSelected() : null,
            selection: {
              count: state.selectedCount,
              rows: currentPage.map(row => state.isSelected(row.id)),
              query:
                state.selectedCount > 0
                  ? decodeQuery(state.fetchBulkParams())
                  : null,
            },
          });
        } catch (error) {
          observe(String(index), { error: String(error) });
        }
      });
    } finally {
      hook.unmount();
    }
  } catch (error) {
    observe('mount or cleanup', { error: String(error) });
  }
}

type Checkpoint = ReturnType<typeof model>[number];
function check<Key extends keyof Checkpoint>(law: Key) {
  return (
    _history: History,
    trace: readonly { checkpoint: string; value: unknown }[],
    expected: Checkpoint[]
  ) => {
    const lifecycleError = trace.find(
      entry => entry.checkpoint === 'mount or cleanup'
    );
    if (lifecycleError) {
      return (
        differs(lifecycleError.checkpoint, law, lifecycleError.value, null) ??
        pass
      );
    }
    for (const [index, outcome] of expected.entries()) {
      const observed = trace[index]?.value as Partial<Checkpoint> | undefined;
      const verdict = differs(
        String(index),
        law,
        observed?.[law],
        outcome[law]
      );
      if (verdict) return verdict;
    }
    return pass;
  };
}

function calibration(law: keyof Checkpoint) {
  return [
    {
      name: 'detect a wrong first observation',
      law,
      history: { fixed: 'exclude a row on the other page' },
      corrupt: (trace: readonly { checkpoint: string; value: unknown }[]) =>
        trace.map((entry, index) =>
          index
            ? entry
            : {
                ...entry,
                value: { ...(entry.value as Checkpoint), [law]: 'invalid' },
              }
        ),
    },
  ];
}

oracleProperty({
  id: 'bulk-page-completion',
  owns: [
    'webpack/assets/javascripts/react_app/components/PF4/TableIndexPage/Table/TableHooks.js#useBulkSelect',
  ],
  law: {
    statement:
      'For every page with selectable rows, page completion means all its selectable rows are selected.',
    authority:
      'SelectAllCheckbox Select page control and Foreman Oracles session decision, 2026-12-14.',
    limits:
      'Stable scope and unique row IDs. Empty and wholly unselectable pages are unspecified.',
  },
  histories,
  model,
  driver: drive,
  check: check('page'),
  calibrations: calibration('page'),
});

oracleProperty({
  id: 'bulk-result-completion',
  owns: [
    'webpack/assets/javascripts/react_app/components/PF4/TableIndexPage/Table/TableHooks.js#useBulkSelect',
  ],
  law: {
    statement:
      'For every nonempty selectable result set, completion means every selectable row is selected.',
    authority:
      'SelectAllCheckbox Select all control and Foreman Oracles session decision, 2026-12-14.',
    limits: 'Stable scope and unique row IDs.',
  },
  histories,
  model,
  driver: drive,
  check: check('complete'),
  calibrations: calibration('complete'),
});

oracleProperty({
  id: 'bulk-query-membership',
  owns: [
    'webpack/assets/javascripts/react_app/components/PF4/TableIndexPage/Table/TableHooks.js#useBulkSelect',
  ],
  law: {
    statement:
      'For every supported selection sequence, row indicators, count, and the bulk query agree with the selected IDs.',
    authority:
      'TableHooks.test.js inclusion, exclusion, search, and filter tests, and Foreman Oracles session decision, 2026-12-14.',
    limits:
      'Stable scope, unique numeric IDs, and query output for nonempty selections.',
  },
  histories,
  model,
  driver: drive,
  check: check('selection'),
  calibrations: calibration('selection'),
});
