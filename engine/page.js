// Runs inside the broker's page. One function with no imports, so the same code works in
// Playwright, in a desktop app's browser, or pasted into a page by hand.
// It can fill a form, read results and look at a page. It never presses a button: run.js does that for a search, and
// src/submit.js for a request.
export function pageEngine() {
  const words = (s) => (s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim()

  const labelText = (el) => clean([
    ...[...(el.labels || [])].map((l) => l.textContent),
    el.getAttribute('aria-label'),
    (el.getAttribute('aria-labelledby') || '').split(' ').map((id) => id && document.getElementById(id)?.textContent).join(' '),
  ].filter(Boolean).join(' '))

  // Hidden inputs that look fillable are often traps for bots, so the engine never fills one by accident
  const hidden = (el) => {
    if (el.type === 'hidden' || el.closest('[aria-hidden="true"],[hidden]')) return true
    if (el.tabIndex === -1 && el.matches('input,select,textarea')) return true
    const box = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    return !box.width || !box.height || style.visibility === 'hidden' || style.display === 'none'
  }

  const find = (selectors) => {
    for (const s of selectors) {
      let hits
      try { hits = [...document.querySelectorAll(s)] } catch { continue }
      if (hits.length === 1) return { el: hits[0], selector: s }
      const seen = hits.filter((h) => !hidden(h))
      if (seen.length === 1) return { el: seen[0], selector: s }
    }
    return null
  }

  const setValue = (el, value) => {
    const proto = el.tagName === 'SELECT' ? HTMLSelectElement : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value)
    for (const type of ['input', 'change', 'blur']) el.dispatchEvent(new Event(type, { bubbles: true }))
  }

  const blocked = () => {
    if (window._cf_chl_opt || /^(just a moment|attention required|access denied|(403 )?forbidden)/i.test(document.title)) return 'bot check page'
    const all = clean(document.body?.innerText)
    if (!all) return 'empty page'
    // Some sites turn whole regions away with a bare line of text, which must not read as "no results"
    if (all.length < 200 && /\b(?:region|country|access|request)(?: has been| was| is)? (?:blocked|denied|restricted)/i.test(all)) return 'the site turned our browser away'
    return null
  }

  const captcha = () => {
    const token = document.querySelector('[name="cf-turnstile-response"],[name="g-recaptcha-response"],[name="h-captcha-response"]')
    const widget = document.querySelector('.cf-turnstile,.g-recaptcha,.h-captcha,#cf-turnstile,#turnstile-widget')
    if (!token && !widget) return null
    return { solved: Boolean(token?.value) }
  }

  // Accepting a broker's terms can cost the customer their right to go to court, so every
  // way a page asks for it is reported with its exact wording.
  const terms = () => {
    const found = []
    const add = (how, el, text) => {
      text = clean(text).slice(0, 400)
      if (!text || found.some((f) => f.text.includes(text) || text.includes(f.text))) return
      found.push({
        how, text,
        links: [...el.querySelectorAll('a[href]')].map((a) => a.href).filter((h) => /^https?:/.test(h)).slice(0, 5),
        arbitration: /arbitrat|class action|jury trial/i.test(text),
      })
    }
    for (const box of document.querySelectorAll('input[type="checkbox"]')) {
      const around = box.labels?.[0] || box.closest('label') || box.parentElement?.parentElement || box.parentElement
      const text = clean(labelText(box) || around?.textContent)
      if (/\b(agree|accept|consent|acknowledge|affirm)\b/i.test(text) && !/cookie/i.test(text)) add('checkbox', around, text)
    }
    const notice = /\bby (?:continuing|using|clicking|submitting|checking|accessing)\b[^.]{0,160}\b(?:accept|agree|consent)\b[^.]{0,200}/i
    for (const el of document.querySelectorAll('p,span,div,small,label,li,em')) {
      if (el.children.length > 6 || el.textContent.length > 900) continue
      const hit = clean(el.textContent).match(notice)
      if (hit && /\b(terms|conditions|agreement)\b/i.test(hit[0])) add('notice', el, hit[0])
    }
    return found
  }

  const pick = (select, value) => {
    const wanted = [].concat(value).map(words)
    const option = [...select.options].find((o) => wanted.includes(words(o.value)) || wanted.includes(words(o.text)))
    return option?.value
  }

  // Best match for a field whose selectors all stopped working, judged by what the page calls it
  const suggest = (step) => {
    const kinds = {
      fill: 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=file]):not([type=button]),textarea',
      choose: 'select', terms: 'input[type=checkbox]', submit: 'button,input[type=submit]',
    }
    const wanted = words(step.means).split(' ')
    // Fields the other steps still find are spoken for, and they show which form is the right one
    const others = (step.others || []).map((f) => find(f)?.el).filter(Boolean)
    const forms = new Set(others.map((el) => el.form))
    // When every field was renamed at once, a page with a single fillable form still leaves no doubt
    if (!forms.size) for (const f of document.forms) if ([...f.elements].some((el) => el.matches(kinds.fill) && !hidden(el))) forms.add(f)
    if (forms.size !== 1) return null
    const [form] = forms
    const scored = [...document.querySelectorAll(kinds[step.op] || '*')].filter((el) => !hidden(el) && el.form === form && !others.includes(el)).map((el) => {
      const near = step.op === 'terms' ? clean((el.closest('label') || el.parentElement?.parentElement)?.textContent) : ''
      const sources = [[labelText(el), 3], [el.placeholder, 3], [el.name, 2], [el.id, 2], [near, 2],
        [['submit', 'button'].includes(el.type) ? el.textContent || el.value : '', 3], [el.type, 1]]
      let score = 0
      for (const [text, weight] of sources) {
        const have = words(text).split(' ')
        score += weight * wanted.filter((w) => have.includes(w)).length / wanted.length
      }
      return { el, score }
    }).sort((a, b) => b.score - a.score)
    const [best, next] = scored
    if (!best || best.score < 2 || (next && best.score - next.score < 0.75)) return null
    const el = best.el
    const tag = el.tagName.toLowerCase()
    const quote = (v) => JSON.stringify(v)
    const tries = [
      el.name && `${tag}[name=${quote(el.name)}]`, el.id && `#${CSS.escape(el.id)}`,
      el.placeholder && `${tag}[placeholder=${quote(el.placeholder)}]`,
      ...[...el.classList].map((c) => `${tag}.${CSS.escape(c)}`),
      el.type && `form ${tag}[type=${quote(el.type)}]`,
    ].filter(Boolean)
    const selector = tries.find((s) => document.querySelectorAll(s).length === 1)
    return selector ? { selector, score: Math.round(best.score * 100) / 100 } : null
  }

  // Structure of the forms on the page with every value and every personal detail removed
  const snapshot = (secrets) => {
    const keep = ['id', 'name', 'type', 'class', 'placeholder', 'aria-label', 'for', 'role', 'disabled', 'required', 'aria-hidden', 'tabindex']
    const hide = (text) => [...secrets].filter((s) => s && String(s).length > 1).sort((a, b) => String(b).length - String(a).length)
      .reduce((t, s) => t.replace(new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[removed]'), text)
    const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
    const walk = (n) => {
      if (n.nodeType === 3) return esc(hide(clean(n.data))).slice(0, 200)
      if (n.nodeType !== 1 || n.matches('script,style,svg,img,iframe,noscript')) return ''
      const tag = n.tagName.toLowerCase()
      const attrs = keep.filter((a) => n.hasAttribute(a)).map((a) => ` ${a}="${esc(hide(n.getAttribute(a)))}"`).join('')
      if (tag === 'option') return `<option value="${esc(hide(n.value))}">${esc(hide(clean(n.text)))}</option>`
      const inner = [...n.childNodes].map(walk).join('')
      return ['input', 'br', 'hr'].includes(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${inner}</${tag}>`
    }
    return [...document.forms].map(walk).join('\n') || walk(document.body) // some pages have fields but no form
  }

  // A rehearsal finds the box that accepts terms but leaves it alone, whatever has been decided about them
  const run = (script, data, accepted = [], rehearsal = false) => {
    const flags = { terms: [], captcha: null }
    const done = []
    const stop = (status, extra = {}) => ({ status, done, ...flags, ...extra })
    const why = blocked()
    if (why) return stop('blocked', { reason: why })
    // Terms a person has already read are flagged by address; the rest are marked unread rather than safe
    const known = (url) => (script.knownTerms || []).find((k) => url.startsWith(k.url))
    flags.terms = terms().map((t) => ({
      ...t,
      arbitration: t.arbitration || t.links.some((l) => known(l)?.arbitration),
      unread: t.links.filter((l) => !known(l)),
    }))
    flags.captcha = captcha()
    const mayAccept = !rehearsal && accepted.includes(script.id)
    let waitingForTerms = false
    for (const [i, step] of script.steps.entries()) {
      const hit = find(step.find)
      if (!hit) return stop('broken', { step: i, reason: `could not find: ${step.means}` })
      const { el, selector } = hit
      if (step.op === 'fill' || step.op === 'choose') {
        if (hidden(el) && !step.allowHidden) return stop('broken', { step: i, reason: `field is hidden: ${step.means}` })
        let value = step.text?.replace(/\{(\w+)\}/g, (_, k) => data[k] ?? '') ?? data[step.field]
        if (value === undefined || value === '') {
          if (step.optional) continue
          return stop('needs_customer', { step: i, reason: `missing detail: ${step.field}` })
        }
        if (step.map) value = step.map[value] ?? step.map['*']
        if (step.op === 'choose') value = pick(el, step.field === 'state' ? [data.state, data.stateName] : value)
        if (value === undefined && ['state', 'stateName'].includes(step.field) && pick(el, ['CA', 'California'])) return stop('refused_state', { reason: `the form does not offer ${data.stateName ?? data.state}` })
        if (value === undefined) return stop('broken', { step: i, reason: `no matching option: ${step.means}` })
        setValue(el, String(value))
        if (el.value !== String(value)) return stop('broken', { step: i, reason: `value did not stick: ${step.means}` })
      }
      if (step.op === 'terms') { if (!mayAccept) waitingForTerms = true; else if (!el.checked) el.click() }
      if (step.op === 'submit') {
        if (el.type !== 'submit' && el.tagName !== 'BUTTON') return stop('broken', { step: i, reason: 'submit button is not a button' })
        done.push({ op: step.op, selector })
        const undeclared = flags.terms.filter((t) => t.how === 'checkbox').length > script.steps.filter((s) => s.op === 'terms').length
        if (undeclared) return stop('needs_customer', { reason: 'The form asks for an agreement that nobody has decided about yet' })
        if (waitingForTerms && !rehearsal) return stop('needs_customer', { reason: 'the form only works if its terms are accepted' })
        return stop('ready', { reason: 'filled in and stopped before the button' })
      }
      done.push({ op: step.op, selector })
    }
    return stop('broken', { reason: 'script has no submit step' })
  }

  const finds = (selector) => Boolean(find([selector]))

  // Two steps landing on one field means a repair picked the wrong one
  const distinct = (script) => {
    const els = script.steps.map((s) => find(s.find)?.el).filter(Boolean)
    return new Set(els).size === els.length
  }

  const has = (text, part) => ` ${words(text)} `.includes(` ${words(part)} `)
  const named = (text, who) => has(text, who.firstName) && has(text, who.lastName)

  // Results that carry this person's name. "strong" means the city and state fit too, and any age shown is close.
  const cardsOf = (card) => {
    for (const s of card) {
      try { const hits = [...document.querySelectorAll(s)]; if (hits.length) return hits } catch { /* not a selector */ }
    }
    return []
  }
  const results = ({ card, name, link, next, total, none, page }, who) => {
    const why = blocked()
    if (why) return { blocked: why }
    const cards = cardsOf(card)
    // Cards also name relatives, so where the script says which part is the person's own name, only that counts
    const own = (el) => name ? el.querySelector(name)?.textContent : el.textContent
    const records = cards.filter((el) => named(own(el), who)).map((el) => {
      const text = clean(el.innerText)
      const sameState = has(text, who.state) || has(text, who.stateName ?? who.state)
      const age = Number(text.match(/\bage[d:]?\s*(\d{2,3})\b/i)?.[1]) || null
      const ageFits = age && who.age ? Math.abs(age - who.age) <= 1 : null
      const to = el.matches(link) ? el : el.querySelector(link)
      return { at: cards.indexOf(el), text: text.slice(0, 300), url: to?.href ?? null, strong: has(text, who.city) && sameState && ageFits !== false, ageFits, sameState, sameStreet: Boolean(who.street) && has(text, who.street) }
    })
    // Page links are numbered, so the next one is the one that says the next number
    const onward = next && [...document.querySelectorAll(next)].find((a) => a.href && clean(a.textContent) === String(page + 1))
    const said = total && document.querySelector(total)?.textContent.match(/\d[\d,]*/)?.[0].replaceAll(',', '')
    return { records, cards: cards.length, next: onward?.href ?? null, total: Number(said) || 0, none: Boolean(none) && has(document.body.innerText, none) }
  }

  // Marks the button that belongs to one result, so it can be pressed as [data-chosen]
  const choose = ({ card, button }, at) => {
    const el = cardsOf(card)[at]
    const all = [...el?.querySelectorAll('button,a,input[type="button"],input[type="submit"]') ?? []]
    const hit = button ? el?.querySelector(button) : all.find((b) => /remov|opt.?out|delet|suppress|select|choose|this is me|that.?s me/i.test(b.textContent || b.value))
    if (!hit) return false
    hit.setAttribute('data-chosen', '')
    return true
  }

  // Marks where an emailed code goes, and the button beside it. Some sites use one box for each digit.
  const codeBox = () => {
    const fits = (el) => /one.?time|\bcode\b|otp|\bpin\b|verif/i.test([labelText(el), el.placeholder, words(el.name), words(el.id), el.autocomplete].join(' '))
    const boxes = [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])')].filter((el) => !hidden(el))
    const box = boxes.find(fits) ?? boxes.find((el) => el.maxLength === 1)
    if (!box) return null
    box.setAttribute('data-code', '')
    let around = box.form ?? box.parentElement, button
    while (around && !button) {
      button = [...around.querySelectorAll('button,input[type=submit]')].find((b) => !hidden(b) && !/resend|send again|new code|cancel|back/i.test(b.textContent || b.value))
      around = around.parentElement
    }
    button?.setAttribute('data-code-button', '')
    return { button: Boolean(button) }
  }

  // Works out what one result looks like from where a known name appears on the page
  const suggestCard = (who) => {
    const hits = [...document.body.querySelectorAll('*')].filter((el) => !el.closest('form,script,style,h1,title') && named(el.textContent, who))
    const leaves = hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)))
    const tally = new Map()
    for (const leaf of leaves) {
      let el = leaf
      while (el.parentElement && el.parentElement !== document.body && leaves.filter((l) => el.parentElement.contains(l)).length === 1) el = el.parentElement
      for (const c of el.classList) {
        const s = `${el.tagName.toLowerCase()}.${CSS.escape(c)}`
        tally.set(s, (tally.get(s) ?? 0) + 1)
      }
    }
    return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  }

  // While someone else has the page, the button does nothing, so only src/submit.js can ever press it
  const held = (e) => { if (e.type === 'submit' || window.__held.some((s) => e.target.closest?.(s))) { e.preventDefault(); e.stopImmediatePropagation() } }
  const hold = (selector) => {
    window.__held = [selector]
    window.__holding = held
    for (const type of ['click', 'submit']) window.addEventListener(type, held, true)
    window.__submit = HTMLFormElement.prototype.submit
    HTMLFormElement.prototype.submit = () => {} // some checks send the form themselves once they are done
  }
  const release = () => {
    for (const type of ['click', 'submit']) window.removeEventListener(type, window.__holding, true)
    HTMLFormElement.prototype.submit = window.__submit
  }

  // Asked before the click, so a detail the page itself rejects never counts as sent
  const refused = (selector) => {
    const form = find([selector])?.el.form
    const bad = form && !form.noValidate && [...form.elements].find((el) => el.willValidate && !el.checkValidity())
    return bad ? labelText(bad) || bad.name || bad.id || bad.type : null
  }

  const GOOD = /thank you|request (?:has been |was |is )?(?:received|submitted|sent)|successfully|has been (?:removed|submitted|received)|check your (?:e-?mail|inbox)|we(?:'ve| have|’ve) (?:sent|received)/i
  // Some brokers turn people away because their state has no privacy law. The script worked, so this is its own answer.
  const NOT_HERE = /(?:only|exclusively)\b[^.]{0,80}\bresidents of|not (?:currently )?(?:available|offered|eligible|required)\b[^.]{0,80}\b(?:your|this|that) state|(?:your|this|that) state\b[^.]{0,60}\bnot (?:eligible|supported|covered)|do(?:es)? not (?:live|reside) in (?:a|an) (?:eligible|covered|qualifying) state/i
  const saysThanks = () => GOOD.test(document.body?.innerText ?? '')
  const refusesState = () => clean(document.body?.innerText).match(NOT_HERE)?.[0].slice(0, 160) ?? null
  const said = () => ({ thanks: saysThanks(), turnedAway: refusesState() })
  const outcome = (before, selector) => {
    const why = blocked()
    if (why) return { result: 'unclear', reason: why }
    // Only wording that was not there before the click is an answer to it
    const turnedAway = refusesState()
    if (turnedAway && !before.turnedAway) return { result: 'refused_state', reason: `the site said: ${turnedAway}` }
    if (!before.thanks && saysThanks()) return { result: 'accepted' }
    const alert = [...document.querySelectorAll('[role="alert"],.error,.alert-danger,.errors,[aria-invalid="true"]')].find((el) => !hidden(el))
    return alert && find([selector]) ? { result: 'rejected', reason: 'the site showed an error and kept the form open' } : { result: 'unclear', reason: 'the site did not say whether it worked' }
  }

  // Blanks personal details on the page itself. Only for just before a capture, once nothing else needs the page.
  const mask = (secrets) => {
    const list = [...new Set(secrets.flatMap((s) => [String(s), ...String(s).split(/\s+/)]))].filter((s) => s.length > 1).sort((a, b) => b.length - a.length)
    const any = new RegExp(list.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '$^', 'gi')
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT)
    for (const el of document.querySelectorAll('input,textarea')) if (!['submit', 'button', 'checkbox', 'radio', 'hidden', 'file'].includes(el.type)) el.value = el.value.replace(/\S/g, '█').slice(0, 40)
    while (walker.nextNode()) walker.currentNode.data = walker.currentNode.data.replace(any, (t) => '█'.repeat(t.length))
  }

  const words_ = () => ({ url: location.href, title: clean(document.title), text: document.body?.innerText ?? '', blocked: blocked() })

  return { run, words: words_, suggest, snapshot, terms, captcha, blocked, finds, distinct, results, choose, codeBox, hold, release, suggestCard, refused, said, outcome, mask }
}
