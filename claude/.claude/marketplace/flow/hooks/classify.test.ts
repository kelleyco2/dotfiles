import { describe, expect, test } from 'claude-code/testing'

import { classify, classifyShell, outcomeOf } from './classify'

describe('shell lines', () => {
  const cases: [string, string, string, string?][] = [
    ['cd ~/Code/portal', 'cd', 'sh', 'portal'],
    ['cd x && grep -rn total lib/quote.ex | head -5', 'search', 'ex'],
    ['cd app && npx vitest run 2>&1 | tail -20', 'build', 'ts'],
    ['FOO=1 npx --yes tsc --noEmit', 'build', 'ts'],
    ['mix test test/foo_test.exs', 'build', 'ex'],
    ['mix deps.get', 'pull', 'ex'],
    ['npm run dev', 'run', 'ts'],
    ['pnpm install', 'pull', 'ts'],
    ['git -C /tmp/x status --short', 'search', 'sh'],
    ['git add -A && git commit -m "ship it; really && truly"', 'git', 'sh'],
    ['git commit -m "x" && git push', 'push', 'sh'],
    ['gh pr create --fill', 'push', 'sh'],
    ['gh pr view 12', 'pull', 'sh'],
    ['cat > src/page.tsx <<\'EOF\'\ngit push\nEOF', 'edit', 'ts', 'page.tsx'],
    ["sed -i '' 's/a/b/' init.lua", 'edit', 'lua', 'init.lua'],
    ["python3 - <<'EOF'\nimport os; os.remove('x')\nEOF", 'run', 'py'],
    ['ls -la > /dev/null 2>&1', 'search', 'sh'],
    ['sleep 2; rg total src/a.ts', 'search', 'ts'],
    ['./deploy.sh', 'run', 'sh'],
  ]
  for (const [line, motion, lang, word] of cases) {
    test(line.split('\n')[0] ?? line, async () => {
      const act = classifyShell(line)
      expect([act?.motion, act?.lang]).toEqual([motion, lang])
      if (word) expect(act?.word).toBe(word)
    })
  }
})

test('a line that only waits or prints has no motion', async () => {
  for (const line of ['sleep 38', 'sleep 5 && echo done', 'until [ -f x ]; do sleep 1; done', 'wait', '']) {
    expect(classifyShell(line)).toBeUndefined()
  }
})

describe('tools', () => {
  test('an edit carries its file name and language', async () => {
    expect(classify('Edit', { file_path: '/a/b/quote.ts' })).toEqual({ motion: 'edit', lang: 'ts', word: 'quote.ts' })
  })

  test('a connector reads or writes by its verb', async () => {
    expect(classify('mcp__notion__notion-create-pages', {})?.motion).toBe('push')
    expect(classify('mcp__neon__list_projects', {})?.motion).toBe('pull')
  })

  test('bookkeeping and subagents have no motion of their own', async () => {
    for (const tool of ['TodoWrite', 'Agent', 'AskUserQuestion']) expect(classify(tool, {})).toBeUndefined()
  })
})

describe('outcomes', () => {
  test('a build piped into tail still fails by its summary', async () => {
    const act = { motion: 'build', lang: 'ex' } as const
    expect(outcomeOf(act, { result: { stdout: '96 tests, 3 failures' } }).isError).toBe(true)
    expect(outcomeOf(act, { result: { stdout: '96 tests, 0 failures' } }).isError).toBe(false)
  })

  test('a search counts its lines', async () => {
    expect(outcomeOf({ motion: 'search', lang: 'sh', isCounted: true }, { result: { stdout: 'a\nb\n\nc\n' } }).matches).toBe(3)
  })

  test('an edit counts its patch', async () => {
    const act = { motion: 'edit', lang: 'ts' } as const
    const result = { structuredPatch: [{ lines: [' a', '-b', '+c', '+d'] }] }
    expect(outcomeOf(act, { result })).toEqual({ isError: false, added: 2, removed: 1 })
  })

  test('a result of an unknown shape is no trouble', async () => {
    for (const result of [undefined, null, 'text', [], { structuredPatch: 'x' }]) {
      expect(outcomeOf({ motion: 'edit', lang: 'ts' }, { result }).isError).toBe(false)
    }
  })
})
