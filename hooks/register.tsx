import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

// ---- Settings: edit these ----
// Gradient stops, bright for a black background. The cycle loops back to the
// first stop. Avoid blue: inline code is drawn in blue.
const PALETTE = ['#ffd23f', '#ff8a4c', '#4fe08a']
// Characters per full trip through PALETTE. Roughly one terminal line (about
// 100 columns) gives one sweep per line; 167 = 60% of that frequency; the real wrap width is unknown to the
// mod, so it drifts on wrapped lines.
const CYCLE_CHARS = 167
// Characters per color step (1 = every letter its own color; larger values
// make fewer, bigger color runs).
const CHARS_PER_STEP = 1
// Theme color for `inline code` inside colored prose.
const CODE_COLOR = 'suggestion'
// Initial state before the first /beeline.
const ENABLED_AT_START = true
// Initial mode: 'flow' (per-letter gradient) or '3colors' (word-snapped runs).
const MODE_AT_START: Mode = '3colors'
// 3colors mode: the colors, as hex. Two or more. Avoid blue (inline code).
// Change at runtime with `/beeline colors #rrggbb #rrggbb ...`.
const THREE_COLORS = ['#c4f5d0', '#fff3a8', '#ffffff']
// 3colors mode: characters per color run, snapped to the nearest word
// boundary. Change at runtime with `/beeline chars 50`.
const THREE_COLORS_CHARS = 50
// ------------------------------

type Mode = 'flow' | '3colors'

const enabled = atom({ plugin: 'beeline', key: 'enabled' } as const, ENABLED_AT_START, {
  shape: 'enabled-1',
})
const mode = atom({ plugin: 'beeline', key: 'mode' } as const, MODE_AT_START, {
  shape: 'mode-1',
})
const threeColors = atom({ plugin: 'beeline', key: 'threeColors' } as const, THREE_COLORS, {
  shape: 'three-colors-1',
})
const threeChars = atom({ plugin: 'beeline', key: 'threeChars' } as const, THREE_COLORS_CHARS, {
  shape: 'three-chars-1',
})

const HEX_COLOR = /^#[0-9a-f]{6}$/i

// Small seeded generator (mulberry32), so a re-render picks the same colors.
function seeded(text: string): () => number {
  let a = 0
  for (const ch of text) a = (Math.imul(a, 31) + ch.charCodeAt(0)) | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const hex = (c: string): number[] => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))

// Color at position t in [0,1) around the looping palette.
function colorAt(t: number): string {
  const n = PALETTE.length
  const pos = t * n
  const i = Math.floor(pos) % n
  const f = pos - Math.floor(pos)
  const a = hex(PALETTE[i]!)
  const b = hex(PALETTE[(i + 1) % n]!)
  const mix = a.map((v, k) => Math.round(v + (b[k]! - v) * f))
  return '#' + mix.map(v => v.toString(16).padStart(2, '0')).join('')
}

// Anything with markdown markup stays with the normal renderer.
// Handled inline: lists, `code`, **bold**, *italic*. Everything else (headings,
// quotes, tables, rules, links, html, fences) goes to the normal renderer.
const MARKUP = /^\s*([#>|]|(```|~~~)|-{3,}\s*$|\*{3,}\s*$)|\[[^\]]*\]\(|<\/?[a-z][\w-]*(\s[^>]*)?\/?>|^\s*[-*+]\s*$/im
const LIST = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/
const INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*)/

// A list with one markup line (link, html) must not turn the whole list plain
// Markdown: group consecutive lines by plain or not, so only those lines pass
// through unchanged.
function splitByLine(lines: string[], out: { plain: boolean; text: string }[]) {
  let group: string[] = []
  let plain = true
  const emit = () => {
    if (group.length) out.push({ plain, text: group.join('\n') })
    group = []
  }
  for (const line of lines) {
    const linePlain = !MARKUP.test(line)
    if (linePlain !== plain) emit()
    plain = linePlain
    group.push(line)
  }
  emit()
}

// Split into paragraphs; a fenced block stays whole.
function blocks(text: string): { plain: boolean; text: string }[] {
  const out: { plain: boolean; text: string }[] = []
  let cur: string[] = []
  let inFence = false
  const flush = () => {
    if (cur.length) {
      if (!inFence && cur.some(l => LIST.test(l))) splitByLine(cur, out)
      else {
        const t = cur.join('\n')
        out.push({ plain: !inFence && !MARKUP.test(t), text: t })
      }
    }
    cur = []
  }
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (!inFence) flush()
      cur.push(line)
      if (inFence) {
        flush()
        inFence = false
      } else inFence = true
      continue
    }
    if (!inFence && line.trim() === '') flush()
    else cur.push(line)
  }
  inFence = false
  flush()
  return out
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'beeline',
      description: 'Toggle BeeLine-style colored prose, switch mode, set colors',
      argumentHint: '[on|off|flow|3colors|colors|chars]',
    })
    return next(e)
  })

  on('command.run', { command: 'beeline' }, async ($, e) => {
    const args = String((e as { args?: string }).args ?? '').trim().split(/\s+/)
    const arg = (args[0] ?? '').toLowerCase()
    if (arg === 'flow' || arg === '3colors') {
      await update($, mode, () => arg)
      await update($, enabled, () => true)
      return { text: `beeline on, mode ${arg}` }
    }
    if (arg === 'colors') {
      const colors = args.slice(1)
      if (colors.length < 2 || !colors.every(c => HEX_COLOR.test(c)))
        return { text: 'usage: /beeline colors #rrggbb #rrggbb [#rrggbb ...] (at least two)' }
      await update($, threeColors, () => colors)
      return { text: `3colors colors: ${colors.join(' ')}` }
    }
    if (arg === 'chars') {
      const n = Number(args[1])
      if (!Number.isInteger(n) || n < 1) return { text: 'usage: /beeline chars <positive integer>' }
      await update($, threeChars, () => n)
      return { text: `3colors chars: ${n}` }
    }
    const now = await read($, enabled)
    const next = arg === 'on' ? true : arg === 'off' ? false : !now
    await update($, enabled, () => next)
    return { text: `beeline ${next ? 'on' : 'off'}, mode ${await read($, mode)}` }
  })

  // Typeahead after `/beeline `: subcommands, then values for colors/chars.
  on('prompt.autocomplete', async ($, e, next) => {
    const result = await next(e)
    const before = e.text.slice(0, e.start)
    const m = /^\/beeline((?:\s+\S+)*)\s+$/.exec(before)
    if (!m) return result
    const done = m[1]!.trim().split(/\s+/).filter(Boolean)
    let rows: { text: string; description: string }[] = []
    if (done.length === 0)
      rows = [
        { text: 'flow', description: 'per-letter gradient' },
        { text: '3colors', description: 'runs of N characters in 3 random colors' },
        { text: 'colors', description: 'set the 3colors colors: #rrggbb #rrggbb ...' },
        { text: 'chars', description: 'set characters per 3colors run' },
        { text: 'on', description: 'turn coloring on' },
        { text: 'off', description: 'turn coloring off' },
      ]
    else if (done[0] === 'chars' && done.length === 1)
      rows = [{ text: String(await read($, threeChars)), description: 'current value' }]
    else if (done[0] === 'colors')
      rows = (await read($, threeColors)).map(c => ({ text: c, description: 'current color' }))
    const typed = e.token.toLowerCase()
    const mine = rows.filter(r => r.text.startsWith(typed))
    return { suggestions: [...result.suggestions, ...mine] }
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (!(await read($, enabled))) return next(e)
    const { Box, Text, Markdown } = $.ui.resolve(e)
    const currentMode = await read($, mode)
    const runColors = await read($, threeColors)
    const runChars = await read($, threeChars)
    const random = seeded(e.props.text)
    let pos = 0
    // 3colors state, kept across the whole message: current color, characters
    // in the current run.
    let runColor = ''
    let runLen = 0
    const nextRunColor = () => {
      const others = runColors.filter(c => c !== runColor)
      runColor = others[Math.floor(random() * others.length)]!
      runLen = 0
    }
    // 3colors: one color per run of about runChars characters. A run ends at
    // the word boundary closest to runChars, and a color never repeats.
    const runWords = (str: string, bold = false, italic = false) =>
      (str.match(/\s+|\S+\s*/g) ?? []).map(token => {
        if (!runColor) nextRunColor()
        else if (/^\S/.test(token) && runLen > 0
          && Math.abs(runLen + token.length - runChars) > Math.abs(runLen - runChars))
          nextRunColor()
        runLen += token.length
        return (
          <Text color={runColor} bold={bold} italic={italic}>
            {token}
          </Text>
        )
      })
    // Gradient-colored characters; pos counts columns since the line start.
    const words = (str: string, bold = false, italic = false) => {
      if (currentMode === '3colors') return runWords(str, bold, italic)
      const runs = []
      for (let i = 0; i < str.length; i += CHARS_PER_STEP) {
        const chunk = str.slice(i, i + CHARS_PER_STEP)
        runs.push(
          <Text
            color={colorAt((pos % CYCLE_CHARS) / CYCLE_CHARS)}
            bold={bold}
            italic={italic}
          >
            {chunk}
          </Text>,
        )
        pos += chunk.length
      }
      return runs
    }
    const inline = (str: string) =>
      str.split(INLINE).map(seg => {
        if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2)
        {
          pos += seg.length - 2
          runLen += seg.length - 2
          return <Text color={CODE_COLOR}>{seg.slice(1, -1)}</Text>
        }
        if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4)
          return words(seg.slice(2, -2), true)
        if (seg.startsWith('*') && seg.endsWith('*') && seg.length > 2)
          return words(seg.slice(1, -1), false, true)
        return words(seg)
      })
    const parts = blocks(e.props.text).map(b => {
      if (!b.plain) return <Markdown text={b.text} />
      const lines = b.text.split('\n').map((line, i) => {
        pos = 0
        const m = LIST.exec(line)
        if (m) pos = m[1]!.length
        const body = m ? (
          <Text>
            {m[1]}
            {inline(m[2]!)}
          </Text>
        ) : (
          <Text>{inline(line)}</Text>
        )
        return i === 0 ? body : <Text>{'\n'}{body}</Text>
      })
      return <Text>{lines}</Text>
    })
    return (
      <Box flexDirection="column" gap={1}>
        {parts}
      </Box>
    )
  })
}
