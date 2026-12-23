import { projects, detail } from './team-execution-fixture.mjs';
export const inspected = { schema_version: 'imbra.code-projects/1', github: {
  repository: 'example/scientific-tools', url: 'https://github.com/example/scientific-tools', private: true,
  defaultBranch: 'main', commit: 'a'.repeat(40), canPush: true, archived: false, sizeKiB: 40,
}};
export const connection = { schema: 'imbra.github-connection/1', ...inspected.github, importedAt: '2026-10-25T00:00:00Z' };
export const githubStatus = { schema_version: 'imbra.code-projects/1', schema: 'imbra.github-status/1', connection,
  remote: { ...inspected.github, commit: 'b'.repeat(40) }, remoteChanged: true,
  comparison: { head: 'c'.repeat(40), paths: ['src/parser.py', 'tests/test_parser.py'], patch: 'diff --git a/src/parser.py b/src/parser.py\n+def read_trace(path):\n+    return decode(path)\n', truncated: false }, publication: 'local-only' };
const task = (id, extra = {}) => ({ id, persona: 'coder', task: 'Implement the seismic trace reader and test malformed headers.', needs: [], advice: [],
  recoverFrom: [], replaces: [], recoverPartial: false, contextFiles: [], produces: ['src/parser.py'], size: 'large', check: 'python3 -m unittest', tokenBudget: 12000, ...extra });
export const coordination = { schema: 'imbra.coordination/1', updatedAt: '2026-10-25T01:00:00Z', tasks: [
  task('reader-first'), task('reader-retry', { replaces: ['reader-first'] }), task('header-tests', { persona: 'tester', needs: ['reader-retry'], produces: ['tests/test_parser.py'], size: 'small' }),
  task('review', { persona: 'reviewer', needs: ['header-tests'], size: 'small' }),
], outcomes: [
  { id: 'reader-first', status: 'recovered', ok: false, recoveredBy: 'reader-retry', text: 'Original attempt stopped without producing files.', check: { command: 'python3 -m unittest', passed: false }, observed: { fileCount: 1, paths: ['README.md'], truncated: false, artifacts: [{ path: 'src/parser.py', state: 'missing' }] } },
  { id: 'reader-retry', status: 'completed', ok: true, text: 'Implemented reader.', check: { command: 'python3 -m unittest tests.test_empty_input', passed: true, output: 'Ran 3 tests\nOK', revision: { originalCommand: 'python3 -m unittest', reason: 'The original verifier rejected valid empty input. This check accepts empty input and still checks malformed headers.' } }, observed: { fileCount: 2, paths: ['README.md', 'src/parser.py'], truncated: false, artifacts: [{ path: 'src/parser.py', state: 'created' }] } },
  { id: 'header-tests', status: 'partial', ok: false, text: 'All tests pass (worker claim).', candidateId: 'candidate-fixture', check: { command: 'python3 -m unittest', passed: false, output: 'AssertionError: malformed trace header\nFAILED (failures=1)', revision: { originalCommand: 'python3 -m unittest tests.test_obsolete_headers', reason: 'The original command selected an obsolete fixture; the current header cases still fail and need repair.' } }, observed: { fileCount: 2, paths: ['README.md', 'src/parser.py'], truncated: false, artifacts: [{ path: 'tests/test_parser.py', state: 'missing' }] } },
], candidates: [{ id: 'candidate-fixture', taskId: 'header-tests', reason: 'Declared tests did not pass; held for recovery.', paths: ['tests/test_parser.py'], git: detail.integrations[0] }] };
export const extendedDetail = { ...detail, github: connection, coordination };
export const imported = { schema_version: projects.schema_version, project: { project_id: 'imported-fixture', title: inspected.github.repository, created_at: connection.importedAt } };
