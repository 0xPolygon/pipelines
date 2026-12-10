// Evaluates the `if:` of every job in apps-claude.yml over webhook-payload
// fixtures, so the mention gate is proven for each event type and author
// association without running a workflow. The expression is read from the
// workflow file itself, so this test cannot drift from what ships.
//
// No GitHub Actions expression evaluator is a dependency of this repository,
// so a minimal one is below. It implements only what the gate uses, with the
// semantics documented at
// https://docs.github.com/en/actions/reference/workflows-and-actions/expressions:
// literals, property dereference (a missing property is null), `!`, `==`,
// `!=`, `&&`, `||` (both return an operand), and contains, startsWith and
// fromJSON. String comparison ignores case; mismatched types compare as
// numbers. Anything else throws, so an unsupported construct fails the test
// instead of being evaluated wrongly.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { parse } from 'yaml';

const suite = (name: string, body: () => void): void => {
  void describe(name, body);
};
const test = (name: string, body: () => void): void => {
  void it(name, body);
};

type Value = null | boolean | number | string | Value[] | { [key: string]: Value };

type Token =
  | { kind: 'str'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: string };

const tokenize = (src: string): Token[] => {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === "'") {
      let value = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new Error('unterminated string literal');
        if (src.charAt(i) === "'") {
          if (src.charAt(i + 1) === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += src.charAt(i);
        i++;
      }
      tokens.push({ kind: 'str', value });
    } else if (/[0-9]/.test(ch)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i));
      if (!m) throw new Error(`bad number at ${String(i)}`);
      tokens.push({ kind: 'num', value: Number(m[0]) });
      i += m[0].length;
    } else if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i));
      if (!m) throw new Error(`bad identifier at ${String(i)}`);
      tokens.push({ kind: 'ident', value: m[0] });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (['&&', '||', '==', '!='].includes(two)) {
        tokens.push({ kind: 'op', value: two });
        i += 2;
      } else if ('!().,'.includes(ch)) {
        tokens.push({ kind: 'op', value: ch });
        i++;
      } else {
        throw new Error(`unsupported character '${ch}' at ${String(i)}`);
      }
    }
  }
  return tokens;
};

const truthy = (v: Value): boolean =>
  !(v === null || v === false || v === 0 || v === '' || (typeof v === 'number' && Number.isNaN(v)));

const toNumber = (v: Value): number => {
  if (v === null) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return v.trim() === '' ? 0 : Number(v);
  return NaN;
};

const toStr = (v: Value): string => {
  if (v === null) return '';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (typeof v === 'string') return v;
  throw new Error('arrays and objects are not cast to a string');
};

const looseEqual = (a: Value, b: Value): boolean => {
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') return a === b;
  if (a === null && b === null) return true;
  if (typeof a === typeof b && typeof a !== 'object') return a === b;
  return toNumber(a) === toNumber(b);
};

const functions: Record<string, (args: Value[]) => Value> = {
  contains: ([search = null, item = null]) =>
    Array.isArray(search)
      ? search.some((el) => looseEqual(el, item))
      : toStr(search).toLowerCase().includes(toStr(item).toLowerCase()),
  startsWith: ([s = null, prefix = null]) =>
    toStr(s).toLowerCase().startsWith(toStr(prefix).toLowerCase()),
  fromJSON: ([s = null]) => JSON.parse(toStr(s)) as Value
};

const evaluate = (src: string, context: Record<string, Value>): Value => {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const isOp = (value: string): boolean => {
    const t = peek();
    return t?.kind === 'op' && t.value === value;
  };
  const expectOp = (value: string): void => {
    if (!isOp(value)) throw new Error(`expected '${value}' at token ${String(pos)}`);
    pos++;
  };

  // Precedence, lowest first: ||, &&, == and !=, unary !.
  const parseOr = (): Value => {
    let left = parseAnd();
    while (isOp('||')) {
      pos++;
      const right = parseAnd();
      left = truthy(left) ? left : right;
    }
    return left;
  };
  const parseAnd = (): Value => {
    let left = parseEquality();
    while (isOp('&&')) {
      pos++;
      const right = parseEquality();
      left = truthy(left) ? right : left;
    }
    return left;
  };
  const parseEquality = (): Value => {
    let left = parseUnary();
    while (isOp('==') || isOp('!=')) {
      const negate = isOp('!=');
      pos++;
      const right = parseUnary();
      left = looseEqual(left, right) !== negate;
    }
    return left;
  };
  const parseUnary = (): Value => {
    if (isOp('!')) {
      pos++;
      return !truthy(parseUnary());
    }
    return parsePrimary();
  };
  const parsePrimary = (): Value => {
    const t = peek();
    if (!t) throw new Error('unexpected end of expression');
    pos++;
    if (t.kind === 'str' || t.kind === 'num') return t.value;
    if (t.kind === 'op') {
      if (t.value !== '(') throw new Error(`unexpected '${t.value}'`);
      const v = parseOr();
      expectOp(')');
      return v;
    }
    if (t.value === 'true') return true;
    if (t.value === 'false') return false;
    if (t.value === 'null') return null;
    if (isOp('(')) {
      const fn = functions[t.value];
      if (!fn) throw new Error(`unsupported function ${t.value}`);
      pos++;
      const args: Value[] = [];
      if (!isOp(')')) {
        args.push(parseOr());
        while (isOp(',')) {
          pos++;
          args.push(parseOr());
        }
      }
      expectOp(')');
      return fn(args);
    }
    if (!(t.value in context)) throw new Error(`unknown context ${t.value}`);
    let v: Value = context[t.value] ?? null;
    while (isOp('.')) {
      pos++;
      const name = peek();
      if (name?.kind !== 'ident') throw new Error('expected a property name');
      pos++;
      v = v !== null && typeof v === 'object' && !Array.isArray(v) ? (v[name.value] ?? null) : null;
    }
    return v;
  };

  const result = parseOr();
  if (pos !== tokens.length) throw new Error(`unexpected token at ${String(pos)}`);
  return result;
};

const workflowPath = join(import.meta.dirname, '../workflows/apps-claude.yml');
const workflow = parse(readFileSync(workflowPath, 'utf8')) as {
  jobs: Record<string, { if?: unknown }>;
};

const MEMBER_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
// Every value of the webhook AuthorAssociation enum.
const ALL_ASSOCIATIONS = [
  ...MEMBER_ASSOCIATIONS,
  'CONTRIBUTOR',
  'FIRST_TIME_CONTRIBUTOR',
  'FIRST_TIMER',
  'NONE',
  'MANNEQUIN'
];

const REPO = 'example-org/example-repo';

/**
 * A payload for `kind`, mentioning @claude in `body` written by an author with
 * `association`. Everyone else in the payload (the issue or pull request
 * author) is an OWNER, so only the author of the mention can decide the result.
 */
const fixture = ({
  kind,
  association,
  body = '@claude please take a look',
  title = 'A title',
  headRef = 'feature/branch',
  issueBody = 'no mention'
}: {
  kind: string;
  /** `undefined` leaves the `author_association` property out of the payload. */
  association: string | null | undefined;
  body?: string | null;
  title?: string;
  headRef?: string;
  /** The body of the issue an `issue_comment` is made on, written by an OWNER. */
  issueBody?: string;
}): Record<string, Value> => {
  const authored: Record<string, Value> =
    association === undefined ? {} : { author_association: association };
  const pullRequest = { number: 1, author_association: 'OWNER', head: { ref: headRef } };
  const prLink = { url: 'https://api.github.com/repos/x/y/pulls/1' };
  const events: Record<string, [string, Record<string, Value>]> = {
    'issues opened': ['issues', { action: 'opened', issue: { title, body, ...authored } }],
    'issues assigned': [
      'issues',
      {
        action: 'assigned',
        issue: { title, body, ...authored },
        assignee: { login: 'someone' }
      }
    ],
    'issue_comment on an issue': [
      'issue_comment',
      {
        action: 'created',
        issue: { title, body: issueBody, author_association: 'OWNER' },
        comment: { body, ...authored }
      }
    ],
    'issue_comment on a pull request': [
      'issue_comment',
      {
        action: 'created',
        issue: { title, body: issueBody, author_association: 'OWNER', pull_request: prLink },
        comment: { body, ...authored }
      }
    ],
    pull_request_review: [
      'pull_request_review',
      {
        action: 'submitted',
        review: { body, ...authored },
        pull_request: pullRequest
      }
    ],
    pull_request_review_comment: [
      'pull_request_review_comment',
      {
        action: 'created',
        comment: { body, ...authored },
        pull_request: pullRequest
      }
    ]
  };
  const entry = events[kind];
  if (!entry) throw new Error(`no fixture for ${kind}`);
  const [eventName, event] = entry;
  return {
    github: {
      event_name: eventName,
      repository: REPO,
      event: { ...event, sender: { login: 'actor' } }
    }
  };
};

const EVENT_KINDS = [
  'issues opened',
  'issues assigned',
  'issue_comment on an issue',
  'issue_comment on a pull request',
  'pull_request_review',
  'pull_request_review_comment'
];

const jobs = Object.entries(workflow.jobs);

suite('apps-claude.yml job gate', () => {
  test('the workflow has at least one job and every job has an if:', () => {
    assert.ok(jobs.length > 0);
    for (const [name, job] of jobs) assert.equal(typeof job.if, 'string', `job ${name} has no if:`);
  });

  for (const [name, job] of jobs) {
    const expr = String(job.if);
    const runs = (context: Record<string, Value>): boolean => truthy(evaluate(expr, context));

    for (const kind of EVENT_KINDS) {
      for (const association of ALL_ASSOCIATIONS) {
        const expected = MEMBER_ASSOCIATIONS.includes(association);
        test(`${name}: ${kind} by ${association} ${expected ? 'runs' : 'is skipped'}`, () => {
          assert.equal(runs(fixture({ kind, association })), expected);
        });
      }

      test(`${name}: ${kind} by OWNER without @claude is skipped`, () => {
        assert.equal(
          runs(
            fixture({ kind, association: 'OWNER', body: 'no mention here', title: 'no mention' })
          ),
          false
        );
      });
    }

    test(`${name}: issues opened with @claude only in the title runs for a member`, () => {
      assert.equal(
        runs(
          fixture({
            kind: 'issues opened',
            association: 'MEMBER',
            body: 'details',
            title: '@claude fix'
          })
        ),
        true
      );
    });

    test(`${name}: a review with no body is skipped`, () => {
      assert.equal(
        runs(fixture({ kind: 'pull_request_review', association: 'OWNER', body: null })),
        false
      );
    });

    // On issue_comment only the comment counts: a mention in the issue body,
    // written by a member, must not let a non-member's comment start the job.
    for (const kind of ['issue_comment on an issue', 'issue_comment on a pull request']) {
      for (const association of ['NONE', 'CONTRIBUTOR']) {
        test(`${name}: ${kind} by ${association} without a mention, on an OWNER's @claude issue, is skipped`, () => {
          assert.equal(
            runs(fixture({ kind, association, body: 'thanks', issueBody: '@claude please fix' })),
            false
          );
        });
        test(`${name}: ${kind} by ${association} with a mention, on an OWNER's @claude issue, is skipped`, () => {
          assert.equal(
            runs(fixture({ kind, association, issueBody: '@claude please fix' })),
            false
          );
        });
      }
    }

    // A payload without the field, or with it null, never counts as a member.
    for (const kind of EVENT_KINDS) {
      test(`${name}: ${kind} with author_association missing is skipped`, () => {
        assert.equal(runs(fixture({ kind, association: undefined })), false);
      });
      test(`${name}: ${kind} with author_association null is skipped`, () => {
        assert.equal(runs(fixture({ kind, association: null })), false);
      });
    }

    test(`${name}: workflow_dispatch is skipped, even with @claude in every field the gate reads`, () => {
      const mention = { body: '@claude please take a look', author_association: 'OWNER' };
      const context: Record<string, Value> = {
        github: {
          event_name: 'workflow_dispatch',
          repository: REPO,
          event: {
            inputs: { prompt: '@claude please take a look' },
            issue: { ...mention, title: '@claude' },
            comment: mention,
            review: mention,
            pull_request: { author_association: 'OWNER', head: { ref: 'feature/branch' } },
            sender: { login: 'actor' }
          }
        }
      };
      assert.equal(runs(context), false);
    });

    for (const kind of ['pull_request_review', 'pull_request_review_comment']) {
      test(`${name}: ${kind} on a changeset-release/ head ref is skipped`, () => {
        assert.equal(
          runs(fixture({ kind, association: 'OWNER', headRef: 'changeset-release/main' })),
          false
        );
      });
    }
  }
});
