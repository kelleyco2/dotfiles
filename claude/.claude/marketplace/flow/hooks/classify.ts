// Turns a tool call into what the field shows: a motion for the action, a color for the language.

export type Motion = 'cd' | 'search' | 'run' | 'pull' | 'git' | 'edit' | 'build' | 'push'
export type Lang = 'sh' | 'ts' | 'ex' | 'lua' | 'py' | 'web' | 'doc'
export type Act = { motion: Motion; lang: Lang; word?: string; isCounted?: boolean }
export type Outcome = { isError?: boolean; matches?: number; added?: number; removed?: number }

// One shell line often chains several commands: the one that says most about the intent wins.
const RANK: Record<Motion, number> = { cd: 1, search: 2, run: 3, pull: 4, git: 5, edit: 6, build: 7, push: 8 }

const EXTENSIONS: Record<string, Lang> = {
  ts: 'ts', tsx: 'ts', js: 'ts', jsx: 'ts', mjs: 'ts', cjs: 'ts',
  ex: 'ex', exs: 'ex', heex: 'ex', eex: 'ex',
  lua: 'lua', py: 'py',
  css: 'web', scss: 'web', html: 'web', svg: 'web',
  md: 'doc', mdx: 'doc', json: 'doc', yml: 'doc', yaml: 'doc', toml: 'doc', txt: 'doc', csv: 'doc',
  sh: 'sh', zsh: 'sh', bash: 'sh',
}

const words = (list: string) => new Set(list.split(' '))
const MATCHERS = words('grep egrep fgrep rg ag find fd')
const READERS = words(
  'cat bat head tail ls eza tree less more wc sort uniq cut tr awk sed jq yq stat file which type diff cmp du df ps lsof env printenv pwd date column strings xxd realpath basename dirname',
)
const FILERS = words('mv cp rm mkdir touch chmod ln tee patch stow trash')
const FETCHERS = words('curl wget brew ssh scp rsync ping dig docker pip pip3 gem mise')
const SILENT = words('echo printf true false sleep wait set export unset source . exit return test [ [[ read for while until if done fi esac case trap local')
const WRAPPERS = words('sudo time nohup command builtin exec xargs do then else ! ( {')
const BUILDERS: Record<string, Lang> = {
  vitest: 'ts', jest: 'ts', playwright: 'ts', tsc: 'ts', eslint: 'ts', prettier: 'ts', biome: 'ts', turbo: 'ts', vite: 'ts',
  pytest: 'py', ruff: 'py', mypy: 'py', stylua: 'lua', luacheck: 'lua', make: 'sh', shellcheck: 'sh',
}
const RUNNERS: Record<string, Lang> = {
  node: 'ts', deno: 'ts', tsx: 'ts', 'ts-node': 'ts', next: 'ts', elixir: 'ex', iex: 'ex',
  python: 'py', python3: 'py', uv: 'py', lua: 'lua', nvim: 'lua',
}

export function langOf(text: string): Lang | undefined {
  for (const match of text.matchAll(/\.([a-z]+)\b/gi)) {
    const lang = EXTENSIONS[(match[1] ?? '').toLowerCase()]
    if (lang) return lang
  }
  return undefined
}

// The last part of a path, when it is short and plain enough to spell out in dots.
export function nameOf(path: string | undefined): string | undefined {
  const name = path?.replace(/^['"]|['"]$/g, '').replace(/\/+$/, '').split('/').pop() ?? ''
  return /^[\w.@+-]{2,24}$/.test(name) && !/^[.-]+$/.test(name) ? name : undefined
}

function gitAct(args: string[]): Act {
  // `git -C dir status`: skip the options that take a value to reach the subcommand.
  let i = 0
  while (args[i]?.startsWith('-')) i += args[i] === '-C' || args[i] === '-c' ? 2 : 1
  const sub = args[i] ?? ''
  if (sub === 'push') return { motion: 'push', lang: 'sh' }
  if (/^(pull|fetch|clone)$/.test(sub)) return { motion: 'pull', lang: 'sh' }
  if (/^(status|log|diff|show|blame|grep|ls-files|rev-parse|config|remote)$/.test(sub)) return { motion: 'search', lang: 'sh' }
  return { motion: 'git', lang: 'sh' }
}

function packageAct(args: string[]): Act {
  const script = args[0] === 'run' ? args[1] : args[0]
  if (/^(i|install|ci|add|update|upgrade|remove|dlx)$/.test(script ?? '')) return { motion: 'pull', lang: 'ts' }
  if (/^(test|build|lint|check|type|format|tsc|vitest)/.test(script ?? '')) return { motion: 'build', lang: 'ts' }
  return { motion: 'run', lang: 'ts' }
}

function segmentAct(segment: string): Act | undefined {
  let tokens = segment.trim().split(/\s+/).filter(Boolean)
  for (;;) {
    const head = tokens[0]
    if (head === undefined) return undefined
    if (/^\w+=/.test(head) || WRAPPERS.has(head)) tokens = tokens.slice(1)
    else if (head === 'timeout') tokens = tokens.slice(2)
    else if (/^(npx|bunx)$/.test(head)) tokens = tokens.slice(1).filter((t, i) => i > 0 || !t.startsWith('-'))
    else break
  }
  const command = (tokens[0] ?? '').replace(/^[({]+/, '').split('/').pop() ?? ''
  const args = tokens.slice(1)
  const plain = args.filter(a => !a.startsWith('-'))
  const lang = langOf(segment)

  // `2>&1` and `> /dev/null` write nothing worth showing.
  const target = /(?:^|[^\d&>])>{1,2}\s*([^\s&>]+)/.exec(segment)?.[1]
  if (target && !target.startsWith('/dev/')) return { motion: 'edit', lang: langOf(target) ?? 'sh', word: nameOf(target) }
  if (/^(cd|pushd|z)$/.test(command)) return { motion: 'cd', lang: 'sh', word: nameOf(plain[0]) }
  if (/^(sed|perl)$/.test(command) && args.some(a => /^-\w*i/.test(a))) {
    return { motion: 'edit', lang: lang ?? 'sh', word: nameOf(plain.at(-1)) }
  }
  if (command === 'git') return gitAct(args)
  if (command === 'gh') return { motion: /^(create|merge|edit|comment|review)$/.test(args[1] ?? '') ? 'push' : 'pull', lang: 'sh' }
  if (command === 'vercel') return { motion: /^(deploy|--prod)?$/.test(args[0] ?? '') ? 'push' : 'pull', lang: 'ts' }
  if (/^(npm|pnpm|yarn|bun)$/.test(command)) return packageAct(args)
  if (command === 'mix') {
    if (/^deps\.|^hex\./.test(args[0] ?? '')) return { motion: 'pull', lang: 'ex' }
    return { motion: /^(test|compile|format|credo|dialyzer|check)/.test(args[0] ?? '') ? 'build' : 'run', lang: 'ex' }
  }
  if (/^(cargo|go)$/.test(command)) return { motion: args[0] === 'run' ? 'run' : 'build', lang: 'sh' }
  if (command === 'next' && args[0] === 'build') return { motion: 'build', lang: 'ts' }
  if (BUILDERS[command]) return { motion: 'build', lang: BUILDERS[command] ?? 'sh' }
  if (RUNNERS[command]) return { motion: 'run', lang: RUNNERS[command] ?? 'sh' }
  if (MATCHERS.has(command)) return { motion: 'search', lang: lang ?? 'sh', isCounted: true }
  if (READERS.has(command)) return { motion: 'search', lang: lang ?? 'sh' }
  if (FILERS.has(command)) return { motion: 'edit', lang: lang ?? 'sh', word: nameOf(plain.at(-1)) }
  if (FETCHERS.has(command)) return { motion: 'pull', lang: 'sh' }
  if (SILENT.has(command)) return undefined
  return { motion: 'run', lang: lang ?? 'sh' }
}

// Undefined for a line that only waits or prints: nothing is happening worth a motion.
export function classifyShell(line: string): Act | undefined {
  const flat = line
    // A heredoc's body is data, not commands.
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$)/g, '$3')
    // So is quoted text: blank what would read as an operator inside it.
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, quoted => quoted.replace(/[;&|<>\n]/g, '_'))
    .replace(/\\\n/g, ' ')
  let best: Act | undefined
  for (const segment of flat.split(/&&|\|\||[;|\n]|(?<!>)&(?![>&])/)) {
    const act = segmentAct(segment)
    if (act && (!best || RANK[act.motion] > RANK[best.motion])) best = act
    else if (act && best && act.motion === best.motion) {
      best = { ...best, isCounted: best.isCounted || act.isCounted, lang: best.lang === 'sh' ? act.lang : best.lang }
    }
  }
  return best
}

// Undefined for tools that are bookkeeping or have a show of their own, such as subagents.
export function classify(tool: string, input: Record<string, unknown>): Act | undefined {
  const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : undefined)
  const path = text('file_path') ?? text('notebook_path') ?? text('path') ?? ''
  switch (tool) {
    case 'Bash':
      return classifyShell(text('command') ?? '')
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return { motion: 'edit', lang: langOf(path) ?? 'sh', word: nameOf(path) }
    case 'Grep':
    case 'Glob':
      return { motion: 'search', lang: langOf(text('glob') ?? text('pattern') ?? path) ?? 'sh', isCounted: true }
    case 'Read':
    case 'LSP':
    case 'ToolSearch':
      return { motion: 'search', lang: langOf(path) ?? 'sh' }
    case 'WebFetch':
    case 'WebSearch':
      return { motion: 'pull', lang: 'web' }
  }
  if (!tool.startsWith('mcp__')) return undefined
  const isWrite = /(^|[_-])(create|update|send|publish|post|delete|deploy|upload)/i.test(tool.split('__').pop() ?? '')
  return { motion: isWrite ? 'push' : 'pull', lang: 'web' }
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

export function outcomeOf(act: Act, answer: { result?: unknown; isError?: boolean }): Outcome {
  const isError = answer.isError === true
  const result = record(answer.result)
  const stdout = typeof result.stdout === 'string' ? result.stdout : ''
  if (act.motion === 'build') {
    // A run piped into `tail` exits 0 whatever happened, so its summary line has the last word.
    return { isError: isError || /\b[1-9]\d* (failed|failures?|failing)\b/i.test(`${stdout}\n${String(result.stderr ?? '')}`) }
  }
  if (act.isCounted && !isError) return { isError, matches: stdout.split('\n').filter(l => l.trim()).length }
  if (act.motion === 'edit' && !isError) {
    const lines = (Array.isArray(result.structuredPatch) ? result.structuredPatch : []).flatMap(hunk => {
      const list = record(hunk).lines
      return Array.isArray(list) ? list.map(String) : []
    })
    if (result.type === 'create' && typeof result.content === 'string') return { isError, added: result.content.split('\n').length, removed: 0 }
    return { isError, added: lines.filter(l => l.startsWith('+')).length, removed: lines.filter(l => l.startsWith('-')).length }
  }
  return { isError }
}
