window.__ModuleLoader__.load({ id: "dsh-subagent-wake", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
// dsh-subagent-wake - browser half.
//
// One job: contribute the settings card to the Plugins settings page, so the wake
// interval is adjustable without editing cordis.patch.yml or restarting DSH.
//
// Three details are load-bearing and were each a reported failure elsewhere:
//
//  1. The slot name is `plugins.item`. It was `settings.plugin.item` in the API
//     this kind of card was first written against; current builds dispatch into
//     `plugins.item`, and a card registered under the old name simply never
//     appears.
//  2. The services are reached with the dynamic `ctx.inject(deps, callback)` form,
//     NOT `ctx.get(name)`. `ctx.get` silently finds nothing in this deployment,
//     the registration is skipped without a word, and the card never appears.
//     `dsh-boot-animation` shipped that bug first; this file does not repeat it.
//  3. Registration is IDEMPOTENT, and duplicate registration is fatal in a way
//     that does not look fatal: `slots.register` throws on a duplicate id, that
//     throw lands inside the slot ledger's store notification, and React's own
//     subscription rides the same notification - so the card stays in the DOM but
//     goes permanently dead to mouse and keyboard. The previous registration is
//     therefore disposed before a new one is made.
//
// Bundle artifact contract: the shell materializes this file as a closure factory
// (`window.__ModuleLoader__.load({ id, factory })`), so `require` is a parameter
// supplied by the shell's module table. `react` is a baseline module every dynamic
// bundle may request, so asking for it needs no declaration in package.json.

/** Settings namespace: the profile entry id in cordis.patch.yml, same string. */
const SETTINGS_NAMESPACE = 'subagent-wake'

/** The Plugins settings page dispatches cards by slot name. */
const SLOT = 'plugins.item'

/** Client dictionary namespace this card's tab label is read from. */
const LOCALE_NAMESPACE = 'subagentWake'

/** Tab label, in the two dictionaries the locale service takes. */
const DICTIONARY_ZH = { title: 'Subagent wake' }

/** English half of the same dictionary. */
const DICTIONARY_EN = { title: 'Subagent wake' }

/** Interval bounds in minutes; the Host schema holds the millisecond bounds. */
const MIN_MINUTES = 1
const MAX_MINUTES = 1440
const DEFAULT_MINUTES = 20

/** Stable empty snapshot, so `getSnapshot` never returns a fresh object. */
const NO_SNAPSHOT = Object.freeze({
  status: 'unavailable', value: undefined, base: undefined, user: undefined,
  revision: undefined, writable: false, mode: 'host',
})

const STYLE_ID = 'dsh-subagent-wake-card-style'

// No backticks in this sheet. The token names and the geometry follow the
// harness's own plugin card so this reads as a shipped one rather than a guest;
// every token keeps a literal fallback for a page with no theme loaded.
const CSS = [
  '.dshsw-card{list-style:none;border:.5px solid var(--dsw-alias-border-l4,rgba(127,127,127,.28));',
  'border-radius:16px;background:var(--dsw-alias-bg-layer-3,transparent);',
  'transition:border-color .16s,background .16s;font-family:inherit}',
  '.dshsw-card:hover{border-color:var(--dsw-alias-label-dimmed,rgba(127,127,127,.5))}',
  '.dshsw-card[data-open="1"]{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.07));',
  'border-color:var(--dsw-alias-label-dimmed,rgba(127,127,127,.5))}',
  '.dshsw-head{width:100%;appearance:none;border:0;background:none;font:inherit;color:inherit;',
  'text-align:left;cursor:pointer;display:flex;align-items:center;gap:12px;padding:14px 16px;border-radius:12px}',
  '.dshsw-head:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4f9dd9);outline-offset:-2px}',
  '.dshsw-headtext{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}',
  '.dshsw-name{font-size:15px;font-weight:600;line-height:1.4;color:var(--dsw-alias-label-primary,inherit)}',
  '.dshsw-desc{font-size:13px;line-height:1.5;color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.9))}',
  '.dshsw-chev{flex:none;width:7px;height:7px;margin-right:3px;',
  'border-right:1.5px solid var(--dsw-alias-label-tertiary,rgba(127,127,127,.9));',
  'border-bottom:1.5px solid var(--dsw-alias-label-tertiary,rgba(127,127,127,.9));',
  'transform:rotate(45deg);transition:transform .16s}',
  '.dshsw-card[data-open="1"] .dshsw-chev{transform:rotate(225deg)}',
  '.dshsw-body{border-top:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));',
  'margin:0 16px;padding:14px 0 10px}',
  '.dshsw-h{font-size:13px;font-weight:600;line-height:1.5;margin:0 0 3px;',
  'color:var(--dsw-alias-label-primary,inherit)}',
  '.dshsw-p{margin:0 0 10px;font-size:12px;line-height:1.5;',
  'color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.9))}',
  '.dshsw-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
  '.dshsw-num{width:88px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.34));',
  'background:none;color:inherit;border-radius:8px;padding:5px 9px;font:inherit;font-size:13px}',
  '.dshsw-opt{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.34));background:none;',
  'color:inherit;border-radius:8px;padding:5px 12px;font:inherit;font-size:12.5px;cursor:pointer}',
  '.dshsw-opt:hover:not(:disabled){background:rgba(127,127,127,.14)}',
  '.dshsw-opt:disabled{opacity:.45;cursor:default}',
  '.dshsw-switch{display:inline-flex;align-items:center;gap:9px;cursor:pointer}',
  '.dshsw-switch input{margin:0;flex:none}',
  '.dshsw-msg{margin-top:8px;font-size:11.5px;line-height:1.5;',
  'color:var(--dsw-alias-label-tertiary,rgba(127,127,127,.8))}',
  '.dshsw-msg.err{color:var(--dsw-alias-label-error,#d24a43)}',
].join('')

/** Install the card's stylesheet once per document. */
function ensureStyle() {
  if (document.getElementById(STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}

/**
 * The summary answer: one line, as a string.
 *
 * The page puts it inside a clamped `<span class="cardDesc">` on the list and
 * inside a `<p>` on the detail page, so returning the card element here would
 * nest an `<li>` inside a span/p - invalid list markup, clipped to one line.
 * @returns the one-line description.
 */
function SubagentWakeSummary() {
  return 'Check-in interval while the main agent sleeps'
}

/**
 * The registered entry: pick the shape the page asked for.
 *
 * A component of its own, with no hooks, so that neither branch can change the
 * hook count of the other. Registering the card directly would make it call
 * hooks for the page view and none for the summary view - a conditional hook
 * call, which React rejects the moment one instance is rendered with the other.
 * @param props - the slot's inject face plus the page's owner props.
 * @returns the card, or the one-line summary.
 */
function SubagentWakeEntry(props) {
  return props.view === 'summary'
    ? SubagentWakeSummary()
    : SubagentWakeCard(props)
}

/**
 * The page's own configuration form, as an observable the card can read.
 *
 * The Plugins page hands every `plugins.item` entry a `form` prop - `{ state,
 * mutate }`, the same face the shipped configuration pages consume. Reaching for
 * it first is what makes the controls work: a card that writes only through
 * `configForms` renders, opens and closes, and has every control do nothing at
 * all, with no error anywhere.
 *
 * Reads need a subscribe/getSnapshot pair for `useSyncExternalStore`. The page's
 * `state` is a snapshot at render time, so a form that cannot be observed falls
 * back to the injected scope, which always can. The write path needs `mutate`.
 * @param props - the slot's inject face plus the page's owner props.
 * @returns the reader/writer pair for this card.
 */
function cardForm(props) {
  const pageForm = props.form
  const scope = props.scope
  const observable = pageForm !== undefined && pageForm !== null
    && typeof pageForm.subscribe === 'function' && typeof pageForm.getSnapshot === 'function'
  const observableScope = scope !== undefined && scope !== null
    && typeof scope.subscribe === 'function' && typeof scope.getSnapshot === 'function'

  const source = observable ? pageForm : (observableScope ? scope : null)
  let fallback = NO_SNAPSHOT
  if (pageForm !== undefined && pageForm !== null && pageForm.state !== undefined) fallback = pageForm.state
  else if (scope !== undefined && scope !== null && typeof scope.getSnapshot === 'function') fallback = scope.getSnapshot()
  else if (observableScope) fallback = scope.getSnapshot()

  const mutate = (() => {
    if (pageForm !== undefined && pageForm !== null && typeof pageForm.mutate === 'function') {
      return (ops, revision) => pageForm.mutate(ops, revision)
    }
    if (scope !== undefined && scope !== null && typeof scope.mutate === 'function') {
      return (ops, revision) => scope.mutate(ops, revision)
    }
    return null
  })()

  return { source, fallback, mutate }
}

/**
 * The card.
 *
 * Collapsed by default, like every other card on this page: the Plugins section
 * is a list of plugins, and one that unfolds its controls on arrival pushes
 * everything below it out of view.
 *
 * The interval is edited in MINUTES and stored in MILLISECONDS, because the Host
 * schema holds milliseconds and a user does not think in them.
 * @param props - the slot's inject face plus the page's owner props.
 * @returns the card element.
 */
function SubagentWakeCard(props) {
  const React = props.runtime
  const [open, setOpen] = React.useState(false)
  const [draft, setDraft] = React.useState(null)
  const [failure, setFailure] = React.useState(null)
  const [busy, setBusy] = React.useState(false)

  ensureStyle()

  const form = cardForm(props)
  const source = form.source
  const subscribe = React.useCallback(
    (listener) => (source === null ? function () {} : source.subscribe(listener)),
    [source],
  )
  const readSnapshot = React.useCallback(
    () => (source === null ? form.fallback : source.getSnapshot()),
    [source, form.fallback],
  )
  const snapshot = React.useSyncExternalStore(subscribe, readSnapshot)
  const stored = (snapshot && snapshot.value) || {}
  const storedMs = typeof stored.intervalMs === 'number' ? stored.intervalMs : DEFAULT_MINUTES * 60000
  const storedMinutes = Math.round(storedMs / 60000)
  const enabled = stored.enabled !== false
  const minRunning = typeof stored.minRunningChildren === 'number' ? stored.minRunningChildren : 1
  // The input shows the stored value until the user types, so a save elsewhere
  // (or a rejected write) is reflected without clobbering an in-progress edit.
  const minutes = draft === null ? storedMinutes : draft

  /**
   * Stage one field write.
   *
   * The operation is the settings service's own `SettingsPathOp` shape - one
   * atomic `set` at a top-level path - so the same call works whether the page
   * handed us its configuration form or we fell back to the injected scope.
   * @param field - config field name.
   * @param value - the value to store.
   */
  const write = (field, value) => {
    if (form.mutate === null) {
      setFailure('This page is not connected to the settings document; changes will not be saved.')
      return
    }
    setBusy(true)
    setFailure(null)
    const revision = snapshot === undefined || snapshot === null ? undefined : snapshot.revision
    const ops = [{ op: 'set', path: [field], value }]
    Promise.resolve(form.mutate(ops, revision))
      .then((accepted) => {
        if (accepted === false) setFailure('Save failed: this deployment did not accept the change.')
        else setDraft(null)
      })
      .catch((error) => setFailure('Save failed: ' + String(error)))
      .then(() => setBusy(false))
  }

  /** Clamp a typed minute count into the accepted range. */
  const clamp = (value) => Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(value)))

  const header = React.createElement('button', {
    type: 'button',
    className: 'dshsw-head',
    'aria-expanded': open,
    'aria-label': (open ? 'Collapse' : 'Expand') + ': Subagent wake',
    onClick: () => { setOpen(!open) },
  },
  React.createElement('span', { className: 'dshsw-headtext' },
    React.createElement('span', { className: 'dshsw-name' }, 'Subagent wake'),
    React.createElement('span', { className: 'dshsw-desc' }, 'Check-in interval while the main agent sleeps')),
  React.createElement('span', { className: 'dshsw-chev' }))

  try {
    if (!open) {
      return React.createElement('li', { className: 'dshsw-card', 'data-open': '0' }, header)
    }

    const sections = []

    // The master switch sits first: it is the gate every other control feeds.
    sections.push(React.createElement('div', { key: 'enabled' },
      React.createElement('label', { className: 'dshsw-switch' },
        React.createElement('input', {
          type: 'checkbox',
          checked: enabled,
          disabled: busy,
          onChange: (event) => { write('enabled', event.target.checked) },
        }),
        React.createElement('span', { className: 'dshsw-h', style: { margin: '0' } }, 'Enable subagent check-in')),
      React.createElement('div', { className: 'dshsw-p', style: { marginTop: '6px', marginBottom: '0' } },
        'Master switch. When off the timer still ticks but does nothing - no wake, no tokens spent. Applies immediately after saving, no restart needed.')))

    sections.push(React.createElement('div', { key: 'interval', style: { marginTop: '14px' } },
      React.createElement('div', { className: 'dshsw-h' }, 'Check-in interval (minutes)'),
      React.createElement('div', { className: 'dshsw-p' },
        'While the main agent is idle and its subagents still run, wake it this often. '
        + 'Range ' + String(MIN_MINUTES) + '-' + String(MAX_MINUTES) + ' minutes; applies immediately after saving, no restart needed.'),
      React.createElement('div', { className: 'dshsw-row' },
        React.createElement('input', {
          className: 'dshsw-num',
          type: 'number',
          min: MIN_MINUTES,
          max: MAX_MINUTES,
          step: 1,
          value: String(minutes),
          disabled: busy,
          'aria-label': 'Check-in interval (minutes)',
          onChange: (event) => {
            const parsed = Number(event.target.value)
            setDraft(Number.isFinite(parsed) ? clamp(parsed) : MIN_MINUTES)
          },
        }),
        React.createElement('button', {
          type: 'button',
          className: 'dshsw-opt',
          disabled: busy || minutes === storedMinutes,
          onClick: () => { write('intervalMs', minutes * 60000) },
        }, 'Save'))))

    sections.push(React.createElement('div', { key: 'min', style: { marginTop: '14px' } },
      React.createElement('div', { className: 'dshsw-h' }, 'Minimum running subagents'),
      React.createElement('div', { className: 'dshsw-p' },
        'Do not wake below this count. Default 1.'),
      React.createElement('div', { className: 'dshsw-row' },
        React.createElement('input', {
          className: 'dshsw-num',
          type: 'number',
          min: 1,
          max: 50,
          step: 1,
          value: String(minRunning),
          disabled: busy,
          'aria-label': 'Minimum running subagents',
          onChange: (event) => {
            const parsed = Number(event.target.value)
            if (Number.isFinite(parsed)) write('minRunningChildren', Math.min(50, Math.max(1, Math.round(parsed))))
          },
        }))))

    if (failure !== null) {
      sections.push(React.createElement('div', { className: 'dshsw-msg err', key: 'err' }, failure))
    }
    if (form.mutate === null) {
      sections.push(React.createElement('div', { className: 'dshsw-msg', key: 'nomutate' },
        'This page cannot reach the settings document; changes will not be saved.'))
    }
    if (snapshot && snapshot.writable === false) {
      sections.push(React.createElement('div', { className: 'dshsw-msg', key: 'readonly' },
        'This page is not allowed to write the settings document.'))
    }

    return React.createElement('li', { className: 'dshsw-card', 'data-open': '1' },
      header,
      React.createElement('div', { className: 'dshsw-body' }, sections))
  } catch (error) {
    // A card that cannot draw itself must still leave the settings page usable.
    return React.createElement('li', { className: 'dshsw-card', 'data-open': '1' },
      header,
      React.createElement('div', { className: 'dshsw-body' },
        'Failed to render the subagent-wake settings panel: ' + String(error && error.message ? error.message : error)))
  }
}

/**
 * Read one awaited service from the injected owner context.
 * @param owner - the context passed to the inject callback.
 * @param name - service name.
 * @returns the service, or undefined when it is not reachable.
 */
function serviceAt(owner, name) {
  try {
    if (owner !== null && owner !== undefined && typeof owner.get === 'function') {
      const value = owner.get(name)
      if (value !== undefined && value !== null) return value
    }
  } catch (error) {
    // A global-store miss is the expected miss; the property may still answer.
  }
  try {
    return owner === null || owner === undefined ? undefined : owner[name]
  } catch (error) {
    return undefined
  }
}

/**
 * Contribute the settings card, if the shell is willing.
 * @param ctx - Client plugin context.
 */
exports.apply = function apply(ctx) {
  try {
    let React = null
    try {
      React = require('react')
    } catch (error) {
      React = null
    }
    if (React === null || typeof React.createElement !== 'function') return
    if (ctx === undefined || ctx === null || typeof ctx.inject !== 'function') return

    // Dynamic `ctx.inject(deps, callback)`, never `ctx.get(name)`; see the header.
    ctx.inject(['slots', 'locale', 'configForms'], (owner) => {
      try {
        const slots = serviceAt(owner, 'slots')
        const locale = serviceAt(owner, 'locale')
        const forms = serviceAt(owner, 'configForms')
        if (slots === undefined || slots === null || typeof slots.inject !== 'function') return
        if (forms === undefined || forms === null || typeof forms.get !== 'function') return
        if (typeof forms.whileServed !== 'function') return

        if (locale !== undefined && locale !== null && typeof locale.register === 'function') {
          const dictionaries = () => locale.register(LOCALE_NAMESPACE, {
            zh: DICTIONARY_ZH,
            en: DICTIONARY_EN,
          })
          if (typeof owner.effect === 'function') owner.effect(dictionaries, 'subagent-wake: dictionaries')
          else dictionaries()
        }
        const t = locale !== undefined && locale !== null && typeof locale.bind === 'function'
          ? locale.bind(LOCALE_NAMESPACE)
          : function (key) { return DICTIONARY_ZH[key] === undefined ? key : DICTIONARY_ZH[key] }

        let registration = null
        const contribute = function () {
          if (registration !== null) return
          try {
            registration = slots.inject(SLOT, () => slots.register(
              {
                name: SLOT,
                id: SETTINGS_NAMESPACE,
                order: 61,
                label: () => t('title'),
                locale: LOCALE_NAMESPACE,
                // Read lazily: the scope binds when the slot actually renders.
                inject: () => ({ runtime: React, scope: forms.get(SETTINGS_NAMESPACE) }),
              },
              SubagentWakeEntry,
            ))
          } catch (error) {
            // A racing registration must not become an exception in the ledger's
            // notification: drop our handle and log, so the card that IS mounted
            // keeps its updates.
            registration = null
            console.warn('subagent-wake: settings card not registered', error)
          }
        }
        const withdraw = function () {
          if (registration === null) return
          const dispose = registration
          registration = null
          try {
            if (typeof dispose === 'function') dispose()
          } catch (error) {
            console.warn('subagent-wake: settings card not withdrawn', error)
          }
        }
        const serve = function () {
          return forms.whileServed([SETTINGS_NAMESPACE], function () {
            contribute()
            return withdraw
          })
        }
        if (typeof owner.effect === 'function') owner.effect(serve, 'subagent-wake: settings page')
        else serve()
      } catch (error) {
        console.warn('subagent-wake: settings card not registered', error)
      }
    })
  } catch (error) {
    console.warn('subagent-wake: settings card wiring failed', error)
  }
}


return module.exports; } });
