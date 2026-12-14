/**
 * Search links preserve the caller's search text. List URLs preserve pagination,
 * search, and sort across serialization and update. This oracle checks the
 * decoded link, the list parameters, and the URL passed to navigation.
 *
 * urlWithSearch('hosts', 'name=a+b') // → link with search value 'name=a+b'
 * stringifyParams({ page: 2, perPage: 25 }) // → query for page 2 of size 25
 * stringifyParams({ sort: { by: 'name' } }) // → query with no order field
 * changeQuery({ page: 3 }, navigateTo) // → page 3 with the other fields intact
 *
 * A literal plus is search text and a plus on the wire can mean a space.
 * The URL parser supplies the browser's view of those values.
 *
 * For every supported base path and plain-text search, reading the link
 * returns that search. urlHelpers.js describes the argument as "the search
 * query", and HostsIndex/BulkActions/helpers.js passes the query directly.
 * For every valid list query, serializing and reading it returns its fields.
 * urlHelpers.test.js covers stringification and reading the list parameters.
 * For an incomplete sort, the query omits the order field, per the
 * December 14, 2026 decision in the Foreman Oracles session.
 * For every valid query update, the navigation URL reflects the supplied
 * changes and preserves untouched fields, as in the changeQuery test.
 *
 * The model uses input values for the link and round trip, omitting
 * incomplete sorts. It merges the
 * original query and requested changes for navigation. Checks compare
 * decoded values so encoding choices and parameter order can vary.
 *
 * Limits include non-text UTF-16 sequences and paths with pre-existing
 * query strings. Invalid and repeated pagination values have no agreed
 * normalization rule. Navigation can use the callback or the default visit.
 */

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import fc from 'fast-check';
import { vi } from 'vitest';
import { visit } from '../webpack/assets/javascripts/react_app/common/helpers.js';
import {
  changeQuery,
  getParams,
  stringifyParams,
  urlWithSearch,
} from '../webpack/assets/javascripts/react_app/common/urlHelpers.js';

vi.mock('../webpack/assets/javascripts/react_app/common/helpers.js', () => ({
  visit: vi.fn(),
}));

const origin = 'https://foreman.example';
const search = fc.string({ unit: 'binary', maxLength: 48 });
const positiveInteger = fc.integer({ min: 1, max: 2_147_483_647 });

function atLocation<T>(href: string, read: () => T): T {
  vi.stubGlobal('window', { location: { href } });
  try {
    return read();
  } finally {
    vi.unstubAllGlobals();
  }
}

// A thrown exception is observable when the contract owes a result.
function readResult<T>(read: () => T): T | { error: string } {
  try {
    return read();
  } catch (error) {
    return { error: String(error) };
  }
}

function compare(id: string) {
  return (
    _plan: unknown,
    observations: readonly { value: unknown }[],
    expected: unknown
  ) => differs('result', id, observations[0]?.value, expected) ?? pass;
}

// A calibration replaces a successful observation with a wrong answer.
function wrongResult(id: string, fixed: string) {
  return [
    {
      name: 'reject a missing result',
      law: id,
      history: { fixed },
      corrupt: () => [{ checkpoint: 'result', value: null }],
    },
  ];
}

oracleProperty({
  id: 'search-link',
  owns: [
    'webpack/assets/javascripts/react_app/common/urlHelpers.js#urlWithSearch',
  ],
  law: {
    statement:
      'For every supported base path and plain-text search, the decoded link preserves the search text.',
    authority:
      'urlHelpers.js describes searchQuery as the search query. BulkActions/helpers.js passes it directly.',
    limits: 'Relative list paths and well-formed Unicode search text.',
  },
  histories: {
    arbitrary: fc.record({
      base: fc.constantFrom('hosts', 'new/hosts', 'config_reports'),
      query: search,
    }),
    fixedSeeds: [20261214],
    runs: 100,
    fixed: [
      { name: 'literal plus', history: { base: 'hosts', query: 'a+b' } },
      { name: 'literal ampersand', history: { base: 'hosts', query: '"a&b"' } },
      { name: 'literal hash', history: { base: 'hosts', query: 'a#b' } },
      {
        name: 'literal percent escape',
        history: { base: 'hosts', query: 'a%20b' },
      },
      { name: 'empty', history: { base: 'hosts', query: '' } },
      { name: 'equals', history: { base: 'hosts', query: 'name=test' } },
    ],
  },
  model: ({ query }) => [query],
  driver: ({ base, query }, observe) => {
    observe(
      'result',
      readResult(() => {
        const url = new URL(urlWithSearch(base, query), origin);
        return url.searchParams.getAll('search');
      })
    );
  },
  check: compare('search-link'),
  calibrations: wrongResult('search-link', 'equals'),
});

oracleProperty({
  id: 'list-query-round-trip',
  owns: [
    'webpack/assets/javascripts/react_app/common/urlHelpers.js#stringifyParams',
    'webpack/assets/javascripts/react_app/common/urlHelpers.js#getParams',
  ],
  law: {
    statement:
      'For every valid list query, serializing and reading it preserves search, page, and page size. The query includes a sort only when both field and direction are supplied.',
    authority:
      'urlHelpers.test.js covers writing and reading list parameters. Foreman Oracles session decision, 2026-12-14: incomplete sorts are omitted.',
    limits:
      'Positive integer pagination and supported sort fields and directions.',
  },
  work: { ratio: 1 },
  histories: {
    arbitrary: fc.record({
      page: positiveInteger,
      perPage: positiveInteger,
      searchQuery: search,
      sort: fc.oneof(
        fc.record({}),
        fc.record({ by: fc.constantFrom('name', 'created_at') }),
        fc.record({ order: fc.constantFrom('ASC', 'DESC') }),
        fc.record({
          by: fc.constantFrom('name', 'created_at'),
          order: fc.constantFrom('ASC', 'DESC'),
        })
      ),
    }),
    fixedSeeds: [20261214],
    runs: 100,
    fixed: [
      {
        name: 'first page',
        history: { page: 1, perPage: 25, searchQuery: '', sort: {} },
      },
      {
        name: 'sort field only',
        history: {
          page: 2,
          perPage: 25,
          searchQuery: '',
          sort: { by: 'name' },
        },
      },
      {
        name: 'sort direction only',
        history: {
          page: 2,
          perPage: 25,
          searchQuery: '',
          sort: { order: 'ASC' },
        },
      },
      {
        name: 'encoded search and sort',
        history: {
          page: 2,
          perPage: 5,
          searchQuery: 'café & a+b#c',
          sort: { by: 'name', order: 'DESC' },
        },
      },
    ],
  },
  model: ({ sort, ...params }) => ({
    params: { ...params, sort: Object.keys(sort).length === 2 ? sort : {} },
    hasOrder: Object.keys(sort).length === 2,
  }),
  driver: (params, observe) => {
    observe(
      'result',
      readResult(() => {
        const query = atLocation(origin + '/hosts', () =>
          stringifyParams(params)
        );
        const paramsRead = atLocation(origin + '/hosts' + query, () =>
          getParams()
        );
        if (typeof paramsRead.searchQuery !== 'string') {
          return { invalidSearchType: typeof paramsRead.searchQuery };
        }
        return {
          params: paramsRead,
          hasOrder: new URLSearchParams(query).has('order'),
        };
      })
    );
  },
  check: compare('list-query-round-trip'),
  calibrations: wrongResult('list-query-round-trip', 'first page'),
});

const patch = fc.oneof(
  fc.record({ page: positiveInteger }),
  fc.record({ search, page: fc.constant(1) }),
  fc.record({ per_page: positiveInteger, page: fc.constant(1) }),
  fc.record({ order: fc.constantFrom('name ASC', 'name DESC') }),
  fc.record({})
);

const originalQuery = {
  search: 'name = "a+b"',
  page: '2',
  per_page: '25',
  order: 'created_at DESC',
  location_id: '4',
} as const;

oracleProperty({
  id: 'query-update',
  owns: [
    'webpack/assets/javascripts/react_app/common/urlHelpers.js#changeQuery',
  ],
  law: {
    statement:
      'For every valid query update, navigation receives the changed fields and preserves untouched fields.',
    authority: 'urlHelpers.test.js, should resolve change-query.',
    limits: 'Single values per key.',
  },
  histories: {
    arbitrary: fc.record({
      before: fc.record({
        search,
        page: fc.constantFrom('1', '2', '4', '99999'),
        per_page: fc.constantFrom('5', '25', '50', '9999'),
        order: fc.constantFrom('name ASC', 'created_at DESC'),
        location_id: fc.constantFrom('1', '2', '4', '99999'),
      }),
      update: patch,
      useCallback: fc.boolean(),
    }),
    fixedSeeds: [20261214],
    runs: 100,
    fixed: [
      {
        name: 'page update',
        history: {
          before: originalQuery,
          update: { page: 3 },
          useCallback: true,
        },
      },
      {
        name: 'clear search',
        history: {
          before: originalQuery,
          update: { search: '', page: 1 },
          useCallback: true,
        },
      },
      {
        name: 'empty update',
        history: { before: originalQuery, update: {}, useCallback: false },
      },
    ],
  },
  model: ({ before, update, useCallback }) => [
    {
      via: useCallback ? 'callback' : 'visit',
      query: Object.fromEntries(
        Object.entries({ ...before, ...update }).map(([key, value]) => [
          key,
          String(value),
        ])
      ),
    },
  ],
  driver: ({ before, update, useCallback }, observe) => {
    observe(
      'result',
      readResult(() => {
        const href = origin + '/hosts?' + new URLSearchParams(before);
        const targets: { via: string; url: string }[] = [];
        const visitMock = vi.mocked(visit);
        visitMock.mockImplementation(url => {
          targets.push({ via: 'visit', url });
        });
        const callback = (url: string) => {
          targets.push({ via: 'callback', url });
        };
        try {
          atLocation(href, () =>
            changeQuery(update, useCallback ? callback : undefined)
          );
          return targets.map(({ via, url }) => ({
            via,
            query: Object.fromEntries(new URL(url).searchParams),
          }));
        } finally {
          visitMock.mockReset();
        }
      })
    );
  },
  check: compare('query-update'),
  calibrations: wrongResult('query-update', 'page update'),
});
