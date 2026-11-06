// dsh-subagent-wake - Host half.
//
// The main agent is idle while its own subagents are still running. That is a
// state the user cannot see and the agent will not revisit: the driver has no
// work queued, so it sleeps until something wakes it. This plugin is that
// something. On an interval it looks for exactly that state and, when it finds
// it, queues one status-only turn.
//
// Three decisions are load-bearing.
//
// 1. `agent.followup(message)` is the ONLY call that wakes a sleeping agent.
//    `agent.inject()` adds context but does not wake the driver, and a pre-step
//    hook never runs because no step is being assembled. `followup` queues an
//    ordinary next-turn prompt and starts the driver.
//
// 2. The wake carries `source: { kind: 'schedule', ... }`. dsh-modes gates its
//    multi edit quota on the source kind: only `user`, `agent-message` and
//    `subagent-settled` reset the counter, while `goal` and `schedule` are
//    explicitly named as must-not-reset so that a timer cannot buy a free
//    window. A wake from this plugin is a timer, so it must not reset either -
//    and choosing `schedule` is what makes that true without touching dsh-modes.
//
// 3. The timer is `ctx.interval`, not a bare `setInterval`: it rides `ctx.effect`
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
const DEFAULTS = { enabled: true, intervalMs: 1200000, minRunningChildren: 1 }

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
  /** Milliseconds between wake checks. Live-editable from the settings card. */
  intervalMs: live(z.number().min(MIN_INTERVAL_MS).max(MAX_INTERVAL_MS).default(DEFAULTS.intervalMs)),
  /** How many running children are required before the main agent is woken. */
  minRunningChildren: live(z.number().min(1).max(50).default(DEFAULTS.minRunningChildren)),
})

/**
 * The wake prompt.
 *
 * Short and explicitly bounded: this is a timer spending a whole model call, so
 * the instruction is to report and stop. The last sentence is a hard user
 * requirement, verbatim.
 * @param count - running children observed right now.
 * @param minutes - age of the oldest of them, in whole minutes.
 * @returns the model-facing text.
 */
function wakePrompt(count, minutes) {
  return '[Subagent check-in] The subagents you dispatched are still running ('
    + String(count) + (count === 1 ? ' subagent' : ' subagents')
    + ', oldest running for ' + String(minutes) + ' min).\n\n'
    + 'Check their actual progress with read-only tools, not just whether they are still alive.\n\n'
    + 'Report only what you actually verified. Never invent or gloss over status.\n'
    + 'Report status and coordinate the subagents only - do no extra work.\n'
    + 'Do not wait for them; end this turn once you have reported.'
}

/**
 * Whether this agent is a top-level conversation rather than a subagent.
 *
 * The wake exists for the main agent. A nested child that is itself idle with
 * running grandchildren would otherwise be woken too, multiplying model calls
 * for a report the user never asked that child for. This is the same durable
 * marker dsh-my-notify uses: a subagent carries `origin`, a delegation depth, or
 * a parent session id in its persisted header.
 * @param agent - candidate agent.
 * @returns true when the agent is a top-level conversation.
 */
export function isTopLevel(agent) {
  const header = agent?.session?.header
  if (header === undefined || header === null) return false
  if (header.origin === 'subagent') return false
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (typeof agent.options?.subagentDepth === 'number' && agent.options.subagentDepth > 0) return false
  if (typeof header.parentSession === 'string' && header.parentSession !== '') return false
  return true
}

/**
 * Mount the wake timer.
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

  /**
   * The running children of one agent, or null when the catalog is unreadable.
   *
   * `listChildren` throws SubagentError when the sessionQuery service or the
   * subagentCatalog projection is not loaded. A listing failure must never be
   * read as "no children": the caller skips the agent entirely, so a deployment
   * that cannot answer the question gets no wake rather than a guessed one.
   *
   * The status comes from the live Agent registry, not from the catalog row. The
   * catalog entry carries only `id`, `createdAt`, `mode` and `label` - it has no
   * `kind` and no `activity` field, so a check for those silently yields undefined
   * for every row. A cold session has no live agent and `get` answers undefined,
   * which correctly reads as "not running".
   * @param scope - the injected scope carrying `agents` and `subagents`.
   * @param agent - parent whose children are requested.
   * @returns running children, or null when the catalog could not be read.
   */
  async function runningChildren(scope, agent) {
    try {
      const entries = await scope.subagents.listChildren(agent.id)
      return entries.filter((entry) => scope.agents.get(entry.id)?.status === 'running')
    } catch (error) {
      ctx.logger?.debug?.('subagent-wake: child listing unavailable: ' + String(error))
      return null
    }
  }

  // The services are reached with the dynamic `ctx.inject(deps, callback)` form.
  // A module-level `inject` declaration would leave this fiber PENDING in a
  // deployment without them, which is a loud failure for an optional nicety; the
  // callback simply never fires instead.
  //
  // `timer` is in the list for a different reason than the other two, and both
  // halves of that reason were measured on this bench before the fix:
  //
  //   * `ctx.interval` is a mixed-in method whose body reads `this.timer`, and
  //     Cordis refuses that read on a context that did not inject the service:
  //     "cannot get property \"timer\" without inject". So `timer` must be injected.
  //   * It must be called on the context that DID inject it - here `scope`, not the
  //     outer `ctx`. Injecting on `scope` does not make the service reachable
  //     through `ctx`, so `ctx.interval(...)` throws even with `timer` listed.

  ctx.inject(['agents', 'subagents', 'timer'], (scope) => {
    /** Re-entrancy latch: a tick that is still running must not be joined by the next. */
    let inFlight = false
    /** Disposer for the currently armed interval, so a live edit can re-arm it. */
    let disarm = null
    /**
     * Per-agent continuity start, in epoch ms.
     *
     * Keyed by the agent object itself: when the registry rebuilds the object
     * the entry naturally lapses, which is an acceptable reset. A failed wake
     * keeps the entry so the next tick retries at once.
     */
    let sinceByAgent = new WeakMap()
    /** Check beat cap: the beat stays short while the threshold stays long. */
    const TICK_CAP_MS = 60000

    /**
     * Arm the check beat.
     *
     * The beat is decoupled from the continuity threshold: `intervalMs` stays
     * the threshold (how long the condition must hold continuously), while the
     * beat is capped at 60s so a long threshold still gets short-period checks.
     * `scope.interval` rides `ctx.effect`, so the returned disposer both clears
     * the timer and is collected by this fiber. Re-arming on a live config edit
     * is why the previous disposer is called explicitly first.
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
     * Wake every top-level agent whose idle-with-children state held continuously.
     *
     * Continuity timing: the wake condition must hold CONTINUOUSLY for
     * `intervalMs` before one wake fires. Any break - master switch off, agent
     * busy, agent not top-level, or running children below the wanted count -
     * clears that agent's start. A successful wake resets the start so the next
     * wake waits one more full window; a failed followup keeps the start so the
     * next tick retries at once. The minimum count and threshold are read per
     * tick, so a live edit applies to the very next beat.
     */
    async function run() {
      // The master switch, read per tick so a live edit applies at once. The beat
      // itself keeps ticking; a disabled tick clears every start and returns
      // before any I/O, so re-enabling starts a fresh window.
      if (setting('enabled') !== true) { sinceByAgent = new WeakMap(); return }

      const wanted = setting('minRunningChildren')
      const ms = setting('intervalMs')

      for (const agent of scope.agents.list()) {
        // Any break in the condition clears the continuity start.
        if (agent.status !== 'idle') { sinceByAgent.delete(agent); continue }
        if (!isTopLevel(agent)) { sinceByAgent.delete(agent); continue }

        const children = await runningChildren(scope, agent)
        if (children === null || children.length < wanted) {
          ctx.logger?.debug?.('subagent-wake: reset ' + agent.id + ': children below threshold')
          sinceByAgent.delete(agent)
          continue
        }

        const now = Date.now()
        let since = sinceByAgent.get(agent)
        if (since === undefined) {
          since = now
          sinceByAgent.set(agent, since)
          ctx.logger?.debug?.('subagent-wake: timing ' + agent.id + ' since ' + String(since))
        }
        if (now - since < ms) continue
        const oldest = Math.min(...children.map((entry) => entry.createdAt))
        const minutes = Math.max(1, Math.round((now - oldest) / 60000))

        const message = createUserMessage({
          content: [{ type: 'text', text: wakePrompt(children.length, minutes) }],
          // `schedule` is the one kind dsh-modes names as must-not-reset, which is
          // exactly what a timer-driven wake needs: it opens a turn without buying
          // a fresh edit-quota window. See this module's header, point 2.
          source: { kind: 'schedule', form: 'notice', summary: 'Subagent check-in' },
        })

        try {
          // Queued outside any initiator boundary: this runs inside the timer's
          // dispatch, and the wake is not attributable to whichever agent happened
          // to be running. Same technique as the harness's own goal-round-driver.
          scope.agents.withoutInitiator(() => { agent.followup(message) })
        } catch (error) {
          ctx.logger?.warn?.('subagent-wake: followup failed for ' + agent.id + ': ' + String(error))
          continue
        }

        // The wake fired: the next wake waits one more full window.
        sinceByAgent.set(agent, Date.now())
        ctx.logger?.info?.(
          'subagent-wake: woke ' + agent.id + ' with ' + String(children.length)
          + ' running child(ren), oldest ' + String(minutes) + 'm',
        )
      }
    }

    // A live settings edit commits the new value into the same volatile reference
    // and emits this event instead of restarting the fiber, so the timer has to be
    // re-armed here or an edited interval would not take effect until the next
    // restart. Every other field is read per tick, so it needs nothing.
    ctx.on('loader/volatile-update', () => { arm() })

    // Event-driven continuity reset: a tick samples at most every beat, so a main
    // agent that turns running between two ticks and returns to idle before the
    // next one would look "continuously idle" to the sampler and its start would
    // never clear. Any non-idle transition (running included) clears the start at
    // once. Synchronous and side-effect-free by construction: delete only, no I/O,
    // no followup. Same root-scope ctx.on form as dsh-my-notify's agent/status
    // listener, whose payload is { agent, status } per the dsh-agent type
    // declaration; children counts are still recomputed per tick, so subagent
    // start/end needs no handler here.
    ctx.on('agent/status', (payload) => {
      const agent = payload?.agent
      if (agent === undefined || agent === null) return
      if (payload.status !== 'idle') sinceByAgent.delete(agent)
    })

    arm()
  })
}

