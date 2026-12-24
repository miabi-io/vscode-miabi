// SPDX-FileCopyrightText: 2026 Jonas Kaninda
// SPDX-License-Identifier: Apache-2.0
;(() => {
  const vscode = acquireVsCodeApi()
  const SVG = 'http://www.w3.org/2000/svg'
  const W = 230
  const H = 58
  const STATUS = {
    synced: { label: 'synced', mark: '✓' },
    out_of_sync: { label: 'out of sync', mark: '~' },
    missing: { label: 'not created', mark: '+' },
    orphaned: { label: 'orphaned', mark: '−' },
  }
  const EXTERNAL = {
    workspace: 'in the workspace, not in these files',
    unresolved: 'not found in the workspace',
    unknown: 'not declared in these files',
  }
  const KIND_COLOR = {
    Application: 'var(--vscode-charts-blue)',
    Database: 'var(--vscode-charts-purple)',
    DatabaseInstance: 'var(--vscode-charts-purple)',
    Volume: 'var(--vscode-charts-green)',
    Route: 'var(--vscode-charts-orange)',
    Domain: 'var(--vscode-charts-orange)',
    Certificate: 'var(--vscode-charts-green)',
    Middleware: 'var(--vscode-charts-orange)',
    Secret: 'var(--vscode-charts-yellow)',
    SealedSecret: 'var(--vscode-charts-yellow)',
    Config: 'var(--vscode-charts-yellow)',
    Job: 'var(--vscode-charts-red)',
    CronJob: 'var(--vscode-charts-red)',
  }
  const ACTIONS = {
    open: 'Go to manifest',
    deploy: 'Deploy',
    compare: 'Compare with live',
    url: 'Open app',
    console: 'Open in Miabi',
    find: 'Find manifest',
  }

  const bar = document.getElementById('bar')
  const svg = document.getElementById('canvas')
  const world = document.getElementById('world')
  const side = document.getElementById('side')

  let data = null
  let selected = null
  let view = { x: 0, y: 0, k: 1 }
  let fittedFor = ''
  let layout = null
  let moved = false

  const el = (tag, attrs = {}, parent) => {
    const e = document.createElementNS(SVG, tag)
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v))
    if (parent) parent.appendChild(e)
    return e
  }
  const html = (tag, props = {}, parent) => {
    const e = document.createElement(tag)
    Object.assign(e, props)
    if (parent) parent.appendChild(e)
    return e
  }
  const byKey = (k) => data && data.nodes.find((n) => n.key === k)
  const fit = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

  function apply() {
    world.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`)
  }

  const scaleFor = (l, r) => Math.min(1.25, (r.width - 80) / Math.max(1, l.width), (r.height - 80) / Math.max(1, l.height))

  // A side panel is tall and narrow, so the direction that leaves the text larger wins.
  function pickLayout() {
    const r = svg.getBoundingClientRect()
    const { LR, TB } = data.layouts
    return scaleFor(TB, r) > scaleFor(LR, r) * 1.15 ? TB : LR
  }

  function fitView() {
    if (!data || !data.nodes.length) return
    const next = pickLayout()
    if (!layout || next.direction !== layout.direction) {
      layout = next
      renderGraph()
    }
    const r = svg.getBoundingClientRect()
    view.k = Math.max(0.2, scaleFor(layout, r))
    view.x = (r.width - layout.width * view.k) / 2
    view.y = (r.height - layout.height * view.k) / 2
    moved = false
    apply()
  }

  function renderBar() {
    bar.replaceChildren()
    html('span', { className: 'title', textContent: data.title }, bar)
    if (data.mode === 'manifest') {
      const seg = html('span', { className: 'seg' }, bar)
      for (const [scope, label] of [['file', 'File'], ['folder', 'Folder']]) {
        const b = html('button', { textContent: label, className: data.scope === scope ? 'on' : '' }, seg)
        b.title = scope === 'file' ? 'Resources in this file' : 'Resources in every manifest of this folder'
        b.onclick = () => vscode.postMessage({ type: 'scope', scope })
      }
    }
    for (const [s, meta] of Object.entries(STATUS)) {
      if (data.counts[s]) {
        const c = html('span', { className: 'chip', textContent: `${data.counts[s]} ${meta.label}` }, bar)
        c.style.setProperty('--c', `var(--${s})`)
      }
    }
    html('span', { className: 'spacer' }, bar)
    const live = data.live
    if (live.state === 'loading') {
      const n = html('span', { className: 'note' }, bar)
      html('span', { className: 'spin' }, n)
      n.append('Checking live status…')
    } else if (live.message) {
      html('span', { className: `note${live.state === 'error' ? ' error' : ''}`, textContent: live.message }, bar)
    }
    html('button', { textContent: 'Fit', title: 'Fit the graph to the panel', onclick: fitView }, bar)
    html('button', { textContent: 'Refresh', title: 'Check live status again', onclick: () => vscode.postMessage({ type: 'refresh' }) }, bar)
  }

  function edgePath(a, b) {
    if (layout.direction === 'TB') {
      const x1 = a.x + W / 2
      const y1 = a.y + H
      const x2 = b.x + W / 2
      const y2 = b.y
      if (y2 > y1) {
        const dy = (y2 - y1) / 2
        return { d: `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 + 4 }
      }
      const side = Math.max(a.x, b.x) + W + 36
      return { d: `M${a.x + W},${a.y + H / 2} C${side},${a.y + H / 2} ${side},${b.y + H / 2} ${b.x + W},${b.y + H / 2}`, mx: side - 8, my: (a.y + b.y + H) / 2 }
    }
    const x1 = a.x + W
    const y1 = a.y + H / 2
    const x2 = b.x
    const y2 = b.y + H / 2
    if (x2 > x1) {
      const dx = (x2 - x1) / 2
      return { d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 }
    }
    const lift = Math.min(a.y, b.y) - 36
    return {
      d: `M${a.x + W / 2},${a.y} C${a.x + W / 2},${lift} ${b.x + W / 2},${lift} ${b.x + W / 2},${b.y}`,
      mx: (a.x + b.x + W) / 2,
      my: lift + 9,
    }
  }

  function renderGraph() {
    world.replaceChildren()
    const defs = el('defs', {}, world)
    const marker = el('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs)
    el('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'var(--muted)' }, marker)

    if (!data.nodes.length) {
      const msg =
        data.mode === 'gitops'
          ? data.live.state === 'loading'
            ? 'Reading the project…'
            : 'No resources.'
          : 'No miabi.io/v1 resources here yet.'
      el('text', { x: 0, y: 0, class: 'empty' }, world).textContent = msg
      view = { x: 24, y: 40, k: 1 }
      apply()
      return
    }

    const pos = layout.positions
    const edges = el('g', {}, world)
    for (const e of data.edges) {
      const a = pos[e.from]
      const b = pos[e.to]
      if (!a || !b) continue
      const g = el('g', { class: 'edge', 'data-from': e.from, 'data-to': e.to }, edges)
      const p = edgePath(a, b)
      el('path', { d: p.d, 'marker-end': 'url(#arrow)' }, g)
      el('text', { x: p.mx, y: p.my - 4, 'text-anchor': 'middle' }, g).textContent = e.type
    }

    const nodes = el('g', {}, world)
    for (const n of data.nodes) {
      const p = pos[n.key]
      if (!p) continue
      const cls = ['node']
      if (n.external) cls.push('external', n.external)
      const g = el('g', { class: cls.join(' '), transform: `translate(${p.x},${p.y})`, 'data-key': n.key }, nodes)
      g.style.setProperty('--k', KIND_COLOR[n.kind] || 'var(--muted)')
      el('rect', { class: 'box', width: W, height: H, rx: 7 }, g)
      if (!n.external) el('rect', { class: 'bar', x: 0, y: 8, width: 3, height: H - 16, rx: 1.5 }, g)
      el('text', { class: 'kind', x: 14, y: 22 }, g).textContent = n.kind
      el('text', { class: 'name', x: 14, y: 41 }, g).textContent = fit(n.name, 24)
      const title = el('title', {}, g)
      title.textContent = `${n.kind} ${n.name}${n.external ? '\n' + EXTERNAL[n.external] : ''}`
      if (n.status) {
        const s = STATUS[n.status]
        const t = el('text', { class: 'badge', x: W - 10, y: 22, 'text-anchor': 'end', fill: `var(--${n.status})` }, g)
        t.textContent = `${s.mark} ${s.label}`
      } else if (n.external === 'unresolved') {
        el('text', { class: 'badge', x: W - 10, y: 22, 'text-anchor': 'end', fill: 'var(--orphaned)' }, g).textContent = 'not found'
      }
      if (n.health) {
        el('circle', { class: 'dot', cx: W - 14, cy: 37, r: 5, fill: healthColor(n.health) }, g).appendChild(
          Object.assign(document.createElementNS(SVG, 'title'), { textContent: n.health }),
        )
      }
      g.addEventListener('click', (ev) => {
        ev.stopPropagation()
        select(n.key, true)
      })
      g.addEventListener('dblclick', (ev) => {
        ev.stopPropagation()
        if (n.file !== undefined) vscode.postMessage({ type: 'reveal', key: n.key, focus: true })
      })
    }
    highlight()
  }

  function healthColor(h) {
    if (/^(running|healthy|succeeded|scheduled|active|ready)$/.test(h)) return 'var(--synced)'
    if (/fail|error|crash|unhealthy/.test(h)) return 'var(--orphaned)'
    if (/deploy|provision|upgrad|pending|start/.test(h)) return 'var(--out_of_sync)'
    return 'var(--muted)'
  }

  function highlight() {
    world.classList.toggle('dim', !!selected)
    const near = new Set(selected ? [selected] : [])
    for (const e of world.querySelectorAll('.edge')) {
      const hot = !!selected && (e.dataset.from === selected || e.dataset.to === selected)
      e.classList.toggle('hot', hot)
      if (hot) {
        near.add(e.dataset.from)
        near.add(e.dataset.to)
      }
    }
    for (const n of world.querySelectorAll('.node')) {
      n.classList.toggle('sel', n.dataset.key === selected)
      n.classList.toggle('hot', near.has(n.dataset.key))
    }
  }

  function select(key, fromClick) {
    selected = key && byKey(key) ? key : null
    highlight()
    renderSide()
    if (selected && fromClick) {
      const n = byKey(selected)
      if (n.file !== undefined) vscode.postMessage({ type: 'reveal', key: selected, focus: false })
    }
    // The details panel narrows the canvas, which can hide the node just picked.
    if (selected) requestAnimationFrame(() => ensureVisible(selected))
  }

  function ensureVisible(key) {
    const p = layout && layout.positions[key]
    if (!p) return
    const r = svg.getBoundingClientRect()
    const x = p.x * view.k + view.x
    const y = p.y * view.k + view.y
    if (x < 0 || y < 0 || x + W * view.k > r.width || y + H * view.k > r.height) {
      view.x = r.width / 2 - (p.x + W / 2) * view.k
      view.y = r.height / 2 - (p.y + H / 2) * view.k
      apply()
    }
  }

  function renderSide() {
    const n = selected && byKey(selected)
    side.hidden = !n
    side.replaceChildren()
    if (!n) return
    const close = html('button', { className: 'close', textContent: '×', title: 'Close', onclick: () => select(null) }, side)
    close.setAttribute('aria-label', 'Close')
    html('div', { className: 'kind', textContent: n.kind }, side)
    html('h2', { textContent: n.name }, side)
    if (n.status) {
      const s = html('span', { className: 'status', textContent: STATUS[n.status].label }, side)
      s.style.setProperty('--c', `var(--${n.status})`)
    }
    if (n.external) html('div', { className: 'meta', textContent: EXTERNAL[n.external] }, side)
    if (n.health) html('div', { className: 'meta', textContent: `Health: ${n.health}` }, side)
    if (n.url) html('div', { className: 'meta', textContent: n.url }, side)

    if (n.fields && n.fields.length) {
      const sec = html('section', {}, side)
      html('h3', { textContent: 'An apply would change' }, sec)
      for (const f of n.fields) {
        const d = html('div', { className: 'diff' }, sec)
        d.append(`${f.field}: `)
        html('span', { className: 'from', textContent: f.from || '∅' }, d)
        d.append(' → ')
        html('span', { className: 'to', textContent: f.to || '∅' }, d)
      }
    }

    const links = (title, list) => {
      if (!list.length) return
      const sec = html('section', {}, side)
      html('h3', { textContent: title }, sec)
      for (const [key, type] of list) {
        const b = html('button', { className: 'link', onclick: () => select(key, true) }, sec)
        b.append(key.replace('/', ' '))
        html('span', { className: 'via', textContent: `  ${type}` }, b)
      }
    }
    links('Uses', data.edges.filter((e) => e.from === n.key).map((e) => [e.to, e.type]))
    links('Used by', data.edges.filter((e) => e.to === n.key).map((e) => [e.from, e.type]))

    if (n.actions.length) {
      const row = html('div', { className: 'actions' }, side)
      n.actions.forEach((a, i) => {
        html('button', { className: i === 0 ? 'primary' : '', textContent: ACTIONS[a], onclick: () => vscode.postMessage({ type: 'action', action: a, key: n.key }) }, row)
      })
    }
  }

  let drag = null
  svg.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest && ev.target.closest('.node')) return
    drag = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y, moved: false }
    svg.setPointerCapture(ev.pointerId)
    svg.classList.add('panning')
  })
  svg.addEventListener('pointermove', (ev) => {
    if (!drag) return
    const dx = ev.clientX - drag.x
    const dy = ev.clientY - drag.y
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
    view.x = drag.vx + dx
    view.y = drag.vy + dy
    moved = true
    apply()
  })
  svg.addEventListener('pointerup', () => {
    if (drag && !drag.moved) select(null)
    drag = null
    svg.classList.remove('panning')
  })
  svg.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault()
      const r = svg.getBoundingClientRect()
      const mx = ev.clientX - r.left
      const my = ev.clientY - r.top
      const k = Math.min(2.5, Math.max(0.2, view.k * Math.exp(-ev.deltaY * 0.0015)))
      view.x = mx - ((mx - view.x) * k) / view.k
      view.y = my - ((my - view.y) * k) / view.k
      view.k = k
      moved = true
      apply()
    },
    { passive: false },
  )
  // Watches the page, not the canvas: opening the details panel must not rescale the graph.
  new ResizeObserver(() => {
    if (data && !moved) fitView()
  }).observe(document.body)

  window.addEventListener('message', (ev) => {
    const m = ev.data
    if (m.type === 'graph') {
      data = m
      layout = layout ? m.layouts[layout.direction] : pickLayout()
      if (selected && !byKey(selected)) selected = null
      renderBar()
      renderGraph()
      renderSide()
      const id = `${m.title}|${m.nodes.length > 0}`
      if (fittedFor !== id) {
        fittedFor = id
        fitView()
      }
    } else if (m.type === 'select' && data) {
      if (m.key !== selected) select(m.key, false)
    }
  })
  vscode.postMessage({ type: 'ready' })
})()
