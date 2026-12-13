// dsh-subagent-wake - Host half.
//
// A subagent that works for half an hour reports nothing in between: no step
// boundary asks it to, and the main agent only finds out what it did when it
// finishes. This plugin is the timer that asks. Every `intervalMs` it walks the
// live agents and, for each one that is a subagent and currently running, queues
// one progress request into that child's own next-step inbox.
//
// Four decisions are load-bearing.
//
// 1. `child.inject(message)` queues model-facing context for the child's next
//    pre-step WITHOUT waking its driver. That is the whole point: the child is
//    already running, so this costs nothing beyond the context it adds, and it
//    can never open a turn of its own. `child.followup()` is the opposite - it
//    opens a turn - and would turn a cheap nudge into a full model call.
//
// 2. Only a child whose live status is `running` is touched. An idle child would
//    have to be woken to read the prompt, which is exactly the cost this plugin
//    exists to avoid.
//
// 3. Enumerating children takes the agent registry, not the subagents service.
//    `ctx.subagents` answers with durable catalog PROJECTIONS - `listChildren()`
//    returns ids plus `createdAt`, `listDescendants()` returns ids plus
//    `activity` - and neither yields a live Agent to inject into. The live
//    objects are `ctx.agents.list()` (every live agent, roots and children
//    alike); child-ness is the durable `origin: 'subagent'` marker dsh-subagent
//    stamps on the child session header.
//
// 4. The timer is `ctx.interval`, not a bare `setInterval`: it rides `ctx.effect`
//    and is therefore torn down with this fiber on unload or reload.
//
// Settings are DECLARED, not registered. A settings namespace IS a plugin entry
// under this DSH version: the Host settings service describes every running entry
// whose resolved export carries a `Config` schema, keyed by the profile entry id
// (`subagent-wake`, in cordis.patch.yml). `Config` must therefore be a property of
// this module's namespace object, and every field must be `.volatile()` - that is
// the only class the settings service projects into a form. The patch id and
// lib/client.js's SETTINGS_NAMESPACE are the same string, and nothing checks that
// the two agree.

import z from '@deepseek-ai/schemastery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

/** Package name the loader mounts this row as. */
export const name = 'dsh-subagent-wake'

/**
 * Whether the resolved schemastery can mark a Config field live-editable.
 *
 * `.volatile()` is what makes dsh-settings project a field into the form the
 * settings page renders. An older schemastery linked beside this package would
 * not have the method, and calling it while this module is being evaluated would
 * take the whole plugin down. The method is probed once and the schema degrades
 * to non-volatile when it is absent; `apply` then warns with the fix.
 */
const LIVE_CAPABLE = typeof z.boolean().volatile === 'function'

/** Mark one Config field live-editable, where the schema library allows it. */
function live(schema) {
  return LIVE_CAPABLE ? schema.volatile() : schema
}

/**
 * The well-known key cosmokit puts on a live config reference.
 *
 * `.volatile()` yields a stable reference, not the value; the value is read
 * through `get()`. The reference is also what lets a stored edit take effect
 * without a restart: the loader commits the new snapshot into the SAME reference
 * and emits `loader/volatile-update` instead of restarting the fiber.
 */
const VOLATILE_REF = Symbol.for('cosmokit.volatile.write')

/** Whether a config value is a live reference rather than a plain snapshot. */
function isLive(value) {
  return typeof value === 'object' && value !== null && VOLATILE_REF in value
}

/**
 * Read one applied-config field.
 *
 * The field is a live reference when `Config` declared it volatile - the normal
 * case - and a plain value when the config arrived without schema resolution.
 * An absent field stays absent, leaving defaulting to the caller.
 * @param config - the applied config, possibly undefined.
 * @param key - field name.
 * @returns the current value, or undefined when the field is absent.
 */
function readField(config, key) {
  const value = config?.[key]
  return isLive(value) && typeof value.get === 'function' ? value.get() : value
}

/** Interval bounds, in milliseconds. Node clamps its own timers at 2^31-1. */
const MIN_INTERVAL_MS = 1000
const MAX_INTERVAL_MS = 86400000

/** Defaults, used only when the config arrived without schema resolution. */
const DEFAULTS = { enabled: true, intervalMs: 1200000 }

/**
 * This entry's Host configuration schema.
 *
 * The namespace is not named here because it is not named on this side at all:
 * it is the entry id the profile patch mounts this row under, `subagent-wake`.
 * lib/client.js spells that same string in `SETTINGS_NAMESPACE`.
 */
export const Config = z.object({
  /** Master switch. When false a tick returns before doing any work at all. */
  enabled: live(z.boolean().default(DEFAULTS.enabled)),
  /** Milliseconds of running time before a child's first check-in, and between later ones. */
  intervalMs: live(z.number().min(MIN_INTERVAL_MS).max(MAX_INTERVAL_MS).default(DEFAULTS.intervalMs)),
})

/**
 * The progress request injected into one running child.
 *
 * Addressed to the child, not the main agent: the child is the only party that
 * knows its own state, and asking it costs no extra model call because it is
 * already mid-turn.
 *
 * The wording is a user requirement, verbatim. Two phrasings are deliberately
 * absent: "before your next step" made children treat the report as a task
 * boundary and defer real work behind it, and "while you are at it" implied the
 * report was optional.
 * @param minutes - how long this child has been running, in whole minutes.
 * @returns the model-facing text.
 */
export function progressPrompt(minutes) {
  return '[进度检查] 你已经在跑 ' + String(minutes) + ' 分钟了。'
    + '给主代理发一条简短进度：做到哪、卡在哪、还差什么。'
    + '只报你验证过的，不要编。发完接着干你手上的事。'
}

/**
 * Whether this agent is a subagent rather than a top-level conversation.
 *
 * The inverse of the top-level test this plugin applied while it woke the main
 * agent, and narrower in one place that matters: `parentSession` alone is fork
 * seed lineage, and dsh-subagent's own archive admission deliberately reads
 * `origin === 'subagent'` for the subagent question because "a fork shares the
 * lineage field without the origin". Classifying a forked top-level session as a
 * child would inject progress prompts into the user's own conversation, so the
 * lineage field is not consulted here at all.
 *
 * An agent whose header cannot be read is likewise NOT a subagent: skipping a
 * child costs one missing nudge, while guessing wrong pollutes the main agent.
 * @param agent - candidate agent.
 * @returns true when the agent is a subagent child.
 */
export function isSubagent(agent) {
  const header = agent?.session?.header
  if (header === undefined || header === null) return false
  if (header.origin === 'subagent') return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return true
  if (typeof agent.options?.subagentDepth === 'number' && agent.options.subagentDepth > 0) return true
  return false
}

/**
 * Mount the check-in timer.
 * @param ctx - Host plugin context.
 * @param config - the applied config, already validated against `Config`. Each
 *   field arrives as a live reference carrying its defaulted value.
 */
export function apply(ctx, config) {
  if (!LIVE_CAPABLE) {
    ctx.logger?.warn?.(
      'subagent-wake: the resolved @deepseek-ai/schemastery has no .volatile(), so DSH will '
      + 'not serve this entry as a settings namespace and the settings card stays hidden. '
      + 'Link node_modules/@deepseek-ai/schemastery to the copy the kernel loads (>= 3.18.4).',
    )
  }

  /** Read one field, falling back to the documented default. */
  function setting(key) {
    const value = readField(config, key)
    return value === undefined || value === null ? DEFAULTS[key] : value
  }

  // The services are reached with the dynamic `ctx.inject(deps, callback)` form.
  // A module-level `inject` declaration would leave this fiber PENDING in a
  // deployment without them, which is a loud failure for an optional nicety; the
  // callback simply never fires instead.
  //
  // `timer` is in the list for a different reason than `agents`, and both halves
  // of that reason were measured on this bench before the fix:
  //
  //   * `ctx.interval` is a mixed-in method whose body reads `this.timer`, and
  //     Cordis refuses that read on a context that did not inject the service:
  //     'cannot get property "timer" without inject'. So `timer` must be injected.
  //   * It must be called on the context that DID inject it - here `scope`, not the
  //     outer `ctx`. Injecting on `scope` does not make the service reachable
  //     through `ctx`, so `ctx.interval(...)` throws even with `timer` listed.
  //
  // `subagents` is deliberately absent: its listings return catalog projections,
  // not live Agents. See this module's header, point 3.
  ctx.inject(['agents', 'timer'], (scope) => {
    /** Re-entrancy latch: a tick that is still running must not be joined by the next. */
    let inFlight = false
    /** Disposer for the currently armed interval, so a live edit can re-arm it. */
    let disarm = null
    /**
     * Start of the current running stretch, per child, in epoch ms.
     *
     * Keyed by the agent object itself: when the registry rebuilds the object the
     * entry naturally lapses, which correctly reads as a new running stretch.
     */
    let runningSince = new WeakMap()
    /** The last check-in handed to that child, so one stretch gets one prompt per window. */
    let lastCheckAt = new WeakMap()
    /** Check beat cap: the beat stays short while the interval stays long. */
    const TICK_CAP_MS = 60000

    /**
     * Arm the check beat.
     *
     * The beat is decoupled from `intervalMs`: `intervalMs` is how long a child
     * must run before each check-in, while the beat is capped at 60s so a long
     * interval still gets short-period sampling. `scope.interval` rides
     * `ctx.effect`, so the returned disposer both clears the timer and is
     * collected by this fiber. Re-arming on a live config edit is why the
     * previous disposer is called explicitly first.
     */
    function arm() {
      if (disarm !== null) disarm()
      const ms = setting('intervalMs')
      const beat = Math.min(TICK_CAP_MS, ms)
      disarm = scope.interval(tick, beat)
      ctx.logger?.info?.(
        'subagent-wake: armed, intervalMs=' + String(ms)
        + ', beatMs=' + String(beat)
        + ', enabled=' + String(setting('enabled')),
      )
    }

    /**
     * One scheduled check.
     *
     * Synchronous by construction: `ctx.interval` does not await its callback, so
     * an async body would let the next tick start on top of a slow one. The latch
     * is released when the async body settles, which is the whole reason the body
     * is a separate function.
     */
    function tick() {
      if (inFlight) return
      inFlight = true
      void run().catch((error) => {
        ctx.logger?.warn?.('subagent-wake: tick failed: ' + String(error))
      }).finally(() => { inFlight = false })
    }

    /**
     * Queue one progress request into every child that is running and due.
     *
     * A child is due when it has been running for one whole `intervalMs`, then
     * again one `intervalMs` after each check-in. Both anchors are read per tick,
     * so a live edit applies to the very next beat. A child that stops running
     * drops out of both maps, so its next stretch starts from zero rather than
     * inheriting the old one.
     *
     * Nothing here can throw for a healthy deployment: `agents.list()` is a
     * synchronous registry read and `inject` is fire-and-forget, but a child
     * disposed between the read and the call is still possible, so each
     * injection is guarded on its own and a failure costs that child's turn.
     */
    async function run() {
      // The master switch, read per tick so a live edit applies at once. The beat
      // itself keeps ticking; a disabled tick clears every anchor and returns
      // before any work, so re-enabling starts a fresh window.
      if (setting('enabled') !== true) { runningSince = new WeakMap(); lastCheckAt = new WeakMap(); return }

      const ms = setting('intervalMs')
      const now = Date.now()

      for (const agent of scope.agents.list()) {
        // Only a running child is worth a prompt: an idle one would have to be
        // woken to read it. Any other state also ends the running stretch.
        if (agent.status !== 'running') {
          runningSince.delete(agent)
          lastCheckAt.delete(agent)
          continue
        }
        if (!isSubagent(agent)) continue

        let since = runningSince.get(agent)
        if (since === undefined) {
          runningSince.set(agent, now)
          ctx.logger?.debug?.('subagent-wake: timing child ' + agent.id + ' since ' + String(now))
          continue
        }

        const lastCheck = lastCheckAt.get(agent)
        const anchor = lastCheck === undefined ? since : lastCheck
        if (now - anchor < ms) continue

        const minutes = Math.max(1, Math.round((now - since) / 60000))
        const message = createUserMessage({
          content: [{ type: 'text', text: progressPrompt(minutes) }],
          // `schedule` marks a timer as the producer. It is not dsh-modes'
          // must-not-reset kind by accident: an injected prompt must never look
          // like a user or peer message that resets the edit quota.
          source: { kind: 'schedule', form: 'notice', summary: 'Subagent progress check' },
        })

        try {
          // Queued outside any initiator boundary: this runs inside the timer's
          // dispatch, and the prompt is not attributable to whichever agent
          // happened to be running. Same technique as the harness's own
          // goal-round-driver.
          scope.agents.withoutInitiator(() => { agent.inject(message) })
        } catch (error) {
          ctx.logger?.warn?.('subagent-wake: inject failed for ' + agent.id + ': ' + String(error))
          continue
        }

        lastCheckAt.set(agent, now)
        ctx.logger?.info?.(
          'subagent-wake: checked child ' + agent.id + ' at ' + String(minutes) + 'm running',
        )
      }
    }

    // A live settings edit commits the new value into the same volatile reference
    // and emits this event instead of restarting the fiber, so the timer has to be
    // re-armed here or an edited interval would not take effect until the next
    // restart. Every other field is read per tick, so it needs nothing.
    ctx.on('loader/volatile-update', () => { arm() })

    // Event-driven stretch reset: a tick samples at most every beat, so a child
    // that starts and stops between two ticks would otherwise leave a stale
    // start behind and be measured from the wrong moment. Any non-running
    // transition clears the stretch at once. Synchronous and side-effect-free by
    // construction: delete only, no I/O, no injection. Same root-scope ctx.on
    // form as dsh-my-notify's agent/status listener, whose payload is
    // { agent, status } per the dsh-agent type declaration.
    ctx.on('agent/status', (payload) => {
      const agent = payload?.agent
      if (agent === undefined || agent === null) return
      if (payload.status === 'running') return
      runningSince.delete(agent)
      lastCheckAt.delete(agent)
    }, { global: true })

    arm()
  })
}
