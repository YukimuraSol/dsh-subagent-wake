/**
 * dsh-subagent-wake self-check.
 *
 * Asserts the things a later edit could silently break, none of which the
 * settings card or a log line would reveal:
 *
 *   1. the injected prompt is a `schedule`/notice source, so it can never be
 *      mistaken for a user or peer message that resets dsh-modes' edit quota;
 *   2. the `enabled` master switch still short-circuits `run()` before any work;
 *   3. the child test accepts every durable subagent marker and, importantly,
 *      REJECTS a forked top-level session - fork lineage alone is not a subagent;
 *   4. only `running` children are touched, and the injection path is
 *      `agent.inject`, never the turn-opening `agent.followup`;
 *   5. the Config schema projects exactly two live fields, with the minimum
 *      child count gone from both halves.
 *
 * The progress-request wording is asserted verbatim, by calling the shipped
 * function rather than copying its text here: the user edited that sentence
 * twice, and prose drifts silently.
 *
 * Run: node self-check.mjs   (exit 0 = pass)
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Config, isSubagent, progressPrompt } from './lib/index.js'

/** The prompt the user approved, character for character, with N substituted. */
const PROMPT = '[进度检查] 你已经在跑 7 分钟了。'
  + '给主代理发一条简短进度：做到哪、卡在哪、还差什么。'
  + '只报你验证过的，不要编。发完接着干你手上的事。'

let failures = 0
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures += 1
  console.log((ok ? 'ok   ' : 'FAIL ') + label + '  actual=' + JSON.stringify(actual))
}

const source = readFileSync(fileURLToPath(new URL('./lib/index.js', import.meta.url)), 'utf8')
const client = readFileSync(fileURLToPath(new URL('./lib/client.js', import.meta.url)), 'utf8')

// Probes read the file with comments stripped, so a doc line that DESCRIBES the
// old behaviour cannot satisfy or trip a probe about the behaviour itself.
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
}
const code = stripComments(source)
const clientCode = stripComments(client)

// 1. The prompt, verbatim, at a concrete minute count.
check('progress prompt at 7 minutes', progressPrompt(7), PROMPT)
check('prompt substitutes the minute count', progressPrompt(41).includes('你已经在跑 41 分钟了'), true)
// The two phrasings the user struck out, in either order of words.
for (const banned of ['下一步结束时', '顺手']) {
  check('prompt never says ' + banned, progressPrompt(7).includes(banned), false)
}
check('prompt keeps the closing instruction', progressPrompt(7).endsWith('发完接着干你手上的事。'), true)

// 2. Config projects exactly the two documented live fields.
const resolved = Config({})
check('Config.enabled default', resolved.enabled.get(), true)
check('Config.intervalMs default', resolved.intervalMs.get(), 1200000)
check('Config fields are volatile refs',
  [typeof resolved.enabled.get, typeof resolved.intervalMs.get], ['function', 'function'])
check('Config.minRunningChildren is gone', Object.hasOwn(resolved, 'minRunningChildren'), false)
check('minRunningChildren appears nowhere in the host half', code.includes('minRunningChildren'), false)
check('minRunningChildren appears nowhere in the client half', clientCode.includes('minRunningChildren'), false)
check('client half drops the minimum-subagents control', clientCode.includes('Minimum running subagents'), false)
check('client half still carries the enabled switch', clientCode.includes("key: 'enabled'"), true)

// 3. The source of the injected message.
check("source uses kind: 'schedule'", /kind: 'schedule'/.test(code), true)
check("source declares form: 'notice'", /form: 'notice'/.test(code), true)
check('source never uses a bare setInterval(', /\bsetInterval\s*\(/.test(code), false)
check('source arms the timer through the injected scope', /scope\.interval\(tick, beat\)/.test(code), true)

// 4. Child classification: every durable subagent marker counts, and fork lineage
//    alone does NOT - injecting progress prompts into a forked top-level
//    conversation would be visible pollution of the user's own session.
check('plain top-level header is not a child',
  isSubagent({ session: { header: {} }, options: {} }), false)
check('origin subagent is a child',
  isSubagent({ session: { header: { origin: 'subagent' } }, options: {} }), true)
check('delegationDepth is a child',
  isSubagent({ session: { header: { delegationDepth: 1 } }, options: {} }), true)
check('options.subagentDepth is a child',
  isSubagent({ session: { header: {} }, options: { subagentDepth: 2 } }), true)
check('fork lineage alone is NOT a child',
  isSubagent({ session: { header: { parentSession: 'session-x' } }, options: {} }), false)
check('missing header is not a child', isSubagent({ options: {} }), false)

// 5. Selection and delivery, as static probes on the shipped source. Cheap, and a
//    later edit that drops any branch fails loudly here.
const runBody = code.slice(code.indexOf('async function run()'))
const gateAt = runBody.indexOf("if (setting('enabled') !== true)")
check('run() gates on enabled before any work',
  gateAt > 0 && gateAt < runBody.indexOf('scope.agents.list()'), true)
check('disabled tick clears both anchors',
  runBody.includes('runningSince = new WeakMap(); lastCheckAt = new WeakMap()'), true)
check('only running children are kept',
  runBody.includes("if (agent.status !== 'running') {"), true)
check('non-running clears the stretch',
  runBody.includes('runningSince.delete(agent)') && runBody.includes('lastCheckAt.delete(agent)'), true)
check('non-child is skipped', runBody.includes('if (!isSubagent(agent)) continue'), true)
check('first sighting arms the stretch', runBody.includes('runningSince.set(agent, now)'), true)
check('check-in respects the interval', /now - anchor < ms/.test(runBody), true)
check('interval is read per tick', runBody.includes("setting('intervalMs')"), true)
check('injection marks the check',
  runBody.indexOf('lastCheckAt.set(agent, now)') > runBody.indexOf('agent.inject(message)'), true)
check('delivery is agent.inject', runBody.includes('agent.inject(message)'), true)
check('the turn-opening followup is gone', /\bfollowup\s*\(/.test(code), false)
check('never wakes the driver with steer either', /\bsteer\s*\(/.test(code), false)
check('inject runs outside an initiator boundary',
  runBody.includes('withoutInitiator(() => { agent.inject(message) })'), true)
check('a failed injection is caught per child', runBody.includes('inject failed for'), true)
check('tick beat decoupled from the interval', /Math\.min\(TICK_CAP_MS, ms\)/.test(code), true)

// 6. The subagents service is not injected: its listings are durable projections
//    without live Agents. A later edit that reaches for it must fail here first.
check('does not inject the subagents service',
  code.includes("ctx.inject(['agents', timerKey]") && code.includes("'std:timer'"), true)
check('never calls subagents.listChildren', code.includes('listChildren'), false)

// 7. Event-driven stretch reset on any non-running transition.
check('subscribes to agent/status', /\.on\('agent\/status'/.test(code), true)
check('status listener clears the stretch',
  code.includes("if (payload.status === 'running') return"), true)

console.log(failures === 0 ? '\nself-check: PASS' : '\nself-check: ' + String(failures) + ' FAILED')
process.exit(failures === 0 ? 0 : 1)
