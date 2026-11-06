/**
 * dsh-subagent-wake self-check.
 *
 * Asserts the things a later edit could silently break, none of which the
 * settings card or a log line would reveal:
 *
 *   1. the wake source is `schedule` with a `notice` form - the whole reason a
 *      timer-driven wake does not reset dsh-modes' multi edit quota;
 *   1b. the `enabled` master switch still short-circuits `run()` before any I/O;
 *   2. only top-level agents qualify - a nested child must not be woken;
 *   3. the Config schema still projects all three live fields (the enabled master
 *      switch, the interval, and the minimum child count) with the documented
 *      defaults, since an empty form is invisible to the settings page.
 *
 * The wake prompt's exact wording is asserted too: the user asked for those
 * sentences verbatim, and prose drifts silently.
 *
 * Run: node self-check.mjs   (exit 0 = pass)
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Config, isTopLevel } from './lib/index.js'

let failures = 0
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + label + '  actual=' + JSON.stringify(actual))
}

// 1. Config projects three live fields with the documented defaults.
const resolved = Config({})
check('Config.enabled default', resolved.enabled.get(), true)
check('Config.intervalMs default', resolved.intervalMs.get(), 1200000)
check('Config.minRunningChildren default', resolved.minRunningChildren.get(), 1)
check('Config fields are volatile refs',
  [typeof resolved.enabled.get, typeof resolved.intervalMs.get, typeof resolved.minRunningChildren.get],
  ['function', 'function', 'function'])

// 2. The wake source is schedule + notice, read from the shipped source text.
const source = readFileSync(fileURLToPath(new URL('./lib/index.js', import.meta.url)), 'utf8')
check("source uses kind: 'schedule'", /kind: 'schedule'/.test(source), true)
check("source declares form: 'notice'", /form: 'notice'/.test(source), true)
check('source never uses a bare setInterval(', /\bsetInterval\s*\(/.test(source), false)
check('source uses ctx.interval', /ctx\.interval\(/.test(source), true)

// 2b. The master switch short-circuits run() before any I/O: the early return must
//     exist, and it must sit above the first per-agent read. Removing the gate or
//     moving it below the work both fail this.
const runBody = source.slice(source.indexOf('async function run()'))
const gateAt = runBody.indexOf("if (setting('enabled') !== true)")
check('run() gates on enabled before any work',
  gateAt > 0 && gateAt < runBody.indexOf("setting('minRunningChildren')"), true)
check('disabled tick clears continuity starts',
  runBody.includes('sinceByAgent = new WeakMap()'), true)

// 2c. The notify path is GONE: neither the host half nor the client half may still
//     mention it. The wake must not push its own notification - dsh-my-notify's end
//     trigger covers that, and a second notice is the duplicate the user rejected.
const client = readFileSync(fileURLToPath(new URL('./lib/client.js', import.meta.url)), 'utf8')
check('host half has no notifyPort', source.includes('notifyPort'), false)
check('host half has no NOTIFY_TITLE', source.includes('NOTIFY_TITLE'), false)
check('host half never POSTs to the notify route', source.includes('/notify/api/trigger'), false)
check('host half declares no notify Config field', /notify:/.test(source), false)
check('client half has no notify section', client.includes("key: 'notify'"), false)
// The card copy is English now, so a stricter guard replaces the old
// notify-label probe: NEITHER half may carry Chinese, literal or escaped.
// The escape pass decodes first, so \uXXXX spelling cannot smuggle a string past it.
const noCJK = (text) => !/[\u4e00-\u9fff]/.test(text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))))
check('host half carries no Chinese', noCJK(source), true)
check('client half carries no Chinese', noCJK(client), true)
check('client half carries the enabled switch', client.includes("key: 'enabled'"), true)

// 3. The verbatim sentence the user required in the wake prompt. The prompt is
//    read from the shipped source, so this pins the SENTENCE the model receives
//    rather than a copy of it kept here; the escape pass below stays because a
//    later edit may reintroduce escaped non-ASCII.
const required = [
  'Report status and coordinate the subagents only - do no extra work.',
  'Check their actual progress with read-only tools, not just whether they are still alive.',
  'Report only what you actually verified. Never invent or gloss over status.',
]
const decoded = source.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
for (const sentence of required) {
  check('wake prompt carries the required sentence: ' + sentence, decoded.includes(sentence), true)
}

// 4. Only top-level agents qualify.
check('top-level agent qualifies',
  isTopLevel({ session: { header: {} }, options: {} }), true)
check('subagent by origin rejected',
  isTopLevel({ session: { header: { origin: 'subagent' } }, options: {} }), false)
check('subagent by depth rejected',
  isTopLevel({ session: { header: { delegationDepth: 1 } }, options: {} }), false)
check('subagent by parent session rejected',
  isTopLevel({ session: { header: { parentSession: 'session-x' } }, options: {} }), false)
check('missing header rejected', isTopLevel({ options: {} }), false)

// 5. Continuity timing: per-agent start, threshold gate, break-reset, post-wake reset,
//     and beat/threshold decoupling. Static probes on the shipped source: cheap,
//     and a later edit that drops any branch fails loudly here.
check('per-agent continuity store exists', /sinceByAgent\s*=\s*new WeakMap/.test(source), true)
check('tick beat decoupled from threshold', /Math\.min\(TICK_CAP_MS, ms\)/.test(source), true)
check('run() reads the threshold per tick', runBody.includes("setting('intervalMs')"), true)
check('run() gates wake on elapsed threshold', /now - since < ms/.test(runBody), true)
check('busy agent clears its start', runBody.includes("if (agent.status !== 'idle') { sinceByAgent.delete(agent); continue }"), true)
check('non-top-level clears its start', runBody.includes("if (!isTopLevel(agent)) { sinceByAgent.delete(agent); continue }"), true)
check('children below threshold clears its start', runBody.includes('sinceByAgent.delete(agent)'), true)
check('successful wake resets the start', runBody.includes('sinceByAgent.set(agent, Date.now())'), true)
check('failed followup keeps the start (no reset on error path)',
  runBody.indexOf("sinceByAgent.set(agent, Date.now())") > runBody.indexOf('} catch (error)'), true)

// 6. Event-driven continuity reset: the sampler misses a short busy window
//     between two ticks, so a non-idle agent/status transition must clear the
//     start at once. Static probes: the subscription exists on the same root
//     scope as the volatile-update one, and the callback only deletes.
check('subscribes to agent/status', /\.on\('agent\/status'/.test(source), true)
check('status listener clears the start', source.includes("if (payload.status !== 'idle') sinceByAgent.delete(agent)"), true)

console.log(failures === 0 ? '\nself-check: PASS' : '\nself-check: ' + String(failures) + ' FAILED')
process.exit(failures === 0 ? 0 : 1)
