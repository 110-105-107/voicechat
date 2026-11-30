import {joinRoom} from './vendor/trystero.js'
import {Mic, Remote, DB_FLOOR} from './audio.js'

// ---------------------------------------------------------------- config

const APP_ID = 'github.com/110-105-107/voicechat'

// Optional TURN relays for people on strict networks (corporate, some mobile).
// Peers connect directly without them in most cases. Example:
// [{urls: 'turn:turn.example.com:3478', username: 'user', credential: 'secret'}]
const TURN = []

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const NAME_MAX = 32
const TEXT_MAX = 1000
const HISTORY_MAX = 100
const LOG_MAX = 400
// Someone who joined at least this long before you always outranks you for host.
const SENIOR_MS = 2000

// `?fresh` gives this tab a throwaway identity, for testing several people in one browser.
const FRESH = new URLSearchParams(location.search).has('fresh')

// ---------------------------------------------------------------- helpers

const $ = id => document.getElementById(id)
const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}
const warn = err => console.warn('voicechat:', err)

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem('vc:' + key)
      return raw === null ? fallback : JSON.parse(raw)
    } catch {
      return fallback
    }
  },
  set(key, value) {
    try {
      localStorage.setItem('vc:' + key, JSON.stringify(value))
    } catch {}
  }
}

const randomCode = (len = 12) => {
  let out = ''
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      // 248 = 31 * 8, so every letter is equally likely.
      if (b < 248 && out.length < len) out += ALPHABET[b % ALPHABET.length]
    }
  }
  return out
}
const canon = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
const pretty = code => (code.length === 12 ? code.match(/.{4}/g).join('-') : code)
const hashFor = (code, locked) => `#${pretty(code)}${locked ? '/lock' : ''}`
const linkFor = (code, locked) => location.origin + location.pathname + hashFor(code, locked)
const readHash = () => {
  const [code = '', flag] = decodeURIComponent(location.hash.slice(1)).split('/')
  const c = canon(code)
  return c.length >= 4 ? {code: c, locked: flag === 'lock'} : null
}

const cleanName = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX)
const cleanText = s => String(s ?? '').trim().slice(0, TEXT_MAX)
const clock = t => new Date(t).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})

const sensToDb = v => (v <= 0 ? -Infinity : DB_FLOOR + (v / 100) * -DB_FLOOR)
const dbToPct = db => Math.max(0, Math.min(100, ((db - DB_FLOOR) / -DB_FLOOR) * 100))

// ---------------------------------------------------------------- home

function setNote(text) {
  $('home-note').textContent = text || ''
  $('home-note').hidden = !text
}

function setBusy(busy) {
  for (const b of document.querySelectorAll('#home button')) b.disabled = busy
}

function showHome(note) {
  $('room').hidden = true
  $('home').hidden = false
  document.title = 'voicechat'
  const h = readHash()
  $('join-form').hidden = !h
  $('create-form').hidden = !!h
  $('code-form').hidden = !!h
  if (h) {
    $('join-code-label').textContent = pretty(h.code)
    $('join-pw-hint').textContent = h.locked ? 'required' : 'if the room has one'
    $('join-pw').required = h.locked
  }
  setBusy(false)
  setNote(note)
}

$('name').value = store.get('name', '')
$('name').addEventListener('input', () => store.set('name', cleanName($('name').value)))

$('create-form').addEventListener('submit', e => {
  e.preventDefault()
  const code = randomCode()
  const password = $('create-pw').value
  history.replaceState(null, '', location.pathname + location.search + hashFor(code, !!password))
  enter(code, password, true)
})

$('code-form').addEventListener('submit', e => {
  e.preventDefault()
  const raw = $('code').value
  const code = canon(raw.includes('#') ? raw.split('#')[1].split('/')[0] : raw)
  if (code.length < 4) return setNote('That code looks too short.')
  const locked = /\/lock\s*$/.test(raw)
  location.hash = hashFor(code, locked).slice(1)
})

$('join-form').addEventListener('submit', e => {
  e.preventDefault()
  const h = readHash()
  if (h) enter(h.code, $('join-pw').value)
})

$('new-instead').addEventListener('click', () => {
  history.replaceState(null, '', location.pathname + location.search)
  showHome()
})

// Pasting another room's link into the address bar switches rooms.
window.addEventListener('hashchange', () => {
  if (!S) return showHome()
  const h = readHash()
  if (!h || h.code !== S.code) leave()
})

// ---------------------------------------------------------------- room

let S = null // the current session
const rows = new Map()

async function enter(code, password, created = false) {
  if (S) return
  if (store.get('kicked:' + code)) return setNote('You were removed from this room by its host.')

  const name = cleanName($('name').value) || 'guest-' + randomCode(4)
  $('name').value = name
  store.set('name', name)
  setBusy(true)
  setNote('Connecting…')

  // Create audio inside the click so browsers let it play.
  const ctx = new (window.AudioContext || window.webkitAudioContext)()
  ctx.resume().catch(() => {})

  let mic = null
  let micNote = ''
  try {
    mic = await Mic.create(ctx, store.get('mic', ''))
    mic.setThreshold(sensToDb(store.get('sens', 30)))
  } catch (err) {
    warn(err)
    micNote =
      err?.name === 'NotAllowedError'
        ? 'Microphone access is blocked, so you can listen and chat but not talk.'
        : 'No microphone found, so you can listen and chat but not talk.'
  }

  const room = joinRoom(
    {
      appId: APP_ID,
      ...(password ? {password} : {}),
      ...(TURN.length ? {turnConfig: TURN} : {}),
      ...(FRESH ? {identity: 'none'} : {})
    },
    code
  )

  const s = {
    code,
    locked: !!password,
    created,
    room,
    ctx,
    mic,
    micNote,
    name,
    muted: false,
    key: Date.now(), // seniority: lowest key is host
    start: performance.now(),
    self: null,
    peers: new Map(),
    bans: new Set(),
    hostId: null,
    log: [],
    seen: new Set(),
    askedHistory: false,
    flash: '',
    flashTimer: 0,
    act: {
      presence: room.makeAction('presence'),
      chat: room.makeAction('chat'),
      kick: room.makeAction('kick'),
      history: room.makeAction('history', {kind: 'request'})
    }
  }
  S = s
  const live = () => S === s

  room.onPeerJoin(
    ({peerId, userId}) => {
      if (!live() || s.bans.has(userId)) return
      peerFor(peerId, userId)
      sendPresence(peerId)
      if (s.mic) room.addStream(s.mic.out, {target: peerId}).catch(warn)
      if (!s.askedHistory) {
        s.askedHistory = true
        setTimeout(() => live() && askHistory(peerId), 800)
      }
      render()
    },
    {replay: true}
  )

  room.onPeerLeave(({peerId}) => {
    if (!live()) return
    const p = s.peers.get(peerId)
    if (!p) return
    const wasHost = s.hostId === peerId
    dropPeer(p)
    if (p.ready) sys(`${p.name} left`)
    updateHost(wasHost)
    render()
  })

  room.onPeerStream(
    (stream, {peerId, userId}) => {
      if (!live() || s.bans.has(userId)) return
      const p = peerFor(peerId, userId)
      p.remote?.destroy()
      p.remote = new Remote(s.ctx, stream)
      p.remote.set(p.volume, p.localMute)
      render()
    },
    {replay: true}
  )

  s.act.presence.onMessage((d, {peerId, userId}) => {
    if (!live() || !d || typeof d !== 'object' || s.bans.has(userId)) return
    const p = peerFor(peerId, userId)
    const first = !p.ready
    const before = p.name
    p.ready = true
    p.name = cleanName(d.name) || 'guest'
    p.muted = !!d.muted
    p.mic = !!d.mic
    if (Number.isFinite(d.key)) p.key = d.key
    if (Number.isFinite(d.up)) p.joined = performance.now() - d.up

    if (first && p.joined > s.start) sys(`${p.name} joined`)
    else if (!first && before !== p.name) sys(`${before} is now ${p.name}`)

    // A newcomer never outranks someone who was clearly here first, even if its clock is off.
    let bumped = false
    if (p.joined < s.start - SENIOR_MS && s.key <= p.key) {
      s.key = p.key + 1
      bumped = true
    }
    updateHost()
    if (peerId === s.hostId && Array.isArray(d.bans)) {
      for (const uid of d.bans.slice(0, 500)) if (typeof uid === 'string') ban(uid)
    }
    if (!live()) return
    if (bumped) sendPresence()
    render()
  })

  s.act.chat.onMessage((d, {peerId, userId}) => {
    if (!live() || !d || s.bans.has(userId)) return
    const p = s.peers.get(peerId)
    addMessage({id: d.id, name: p?.ready ? p.name : d.name, text: d.text, t: Date.now()})
  })

  s.act.kick.onMessage((d, {peerId}) => {
    // Only the current host can remove people.
    if (!live() || !d || peerId !== s.hostId || typeof d.user !== 'string') return
    ban(d.user, s.peers.get(peerId)?.name || 'the host')
  })

  s.act.history.onRequest(() =>
    s.log
      .filter(m => !m.sys)
      .slice(-HISTORY_MAX)
      .map(({id, name, text, t}) => ({id, name, text, t}))
  )

  room.onError(err => {
    if (!live()) return
    warn(err)
    const text = {
      'decrypt-failed': 'A connection failed because the passwords don’t match.',
      'relay-failed': 'Can’t reach the signaling relays. Check your connection.',
      'peer-connect-failed':
        'Couldn’t connect to someone. Their network may block peer-to-peer audio.',
      'identity-failed': 'This browser couldn’t create an identity. Try another browser.',
      banned: 'You were removed from this room.'
    }[err.code]
    if (text) flash(text)
  })

  // Room view
  $('home').hidden = true
  $('room').hidden = false
  setNote('')
  document.title = `voicechat · ${pretty(code)}`
  $('room-code').textContent = pretty(code)
  $('room-lock').hidden = !s.locked
  $('room-name').value = name
  $('log').replaceChildren()
  $('people').replaceChildren()
  rows.clear()
  $('mute').disabled = !mic
  $('mute').textContent = mic ? 'Mute' : 'No mic'
  $('mute').setAttribute('aria-pressed', 'false')
  $('sens').value = store.get('sens', 30)
  paintSens()
  if (micNote) sys(micNote)
  render()
  requestAnimationFrame(() => tick(s))

  try {
    s.self = await room.getSelf()
  } catch (err) {
    warn(err)
    return leave('Couldn’t join the room. Try again.')
  }
  if (!live()) return
  updateHost()
  render()
}

function peerFor(peerId, userId) {
  let p = S.peers.get(peerId)
  if (!p) {
    p = {
      peerId,
      userId,
      name: '…',
      ready: false,
      muted: false,
      mic: true,
      key: Infinity,
      joined: Infinity,
      remote: null,
      volume: store.get('vol:' + userId, 1),
      localMute: false
    }
    S.peers.set(peerId, p)
  }
  return p
}

function dropPeer(p) {
  p.remote?.destroy()
  p.remote = null
  S.peers.delete(p.peerId)
  rows.get(p.peerId)?.li.remove()
  rows.delete(p.peerId)
}

function isHost() {
  return !!S?.self && S.hostId === S.self.peerId
}

function nameOf(peerId) {
  if (peerId === S.self?.peerId) return S.name
  return S.peers.get(peerId)?.name || 'someone'
}

function sendPresence(target) {
  if (!S) return
  const d = {
    name: S.name,
    muted: S.muted,
    mic: !!S.mic,
    key: S.key,
    up: Math.round(performance.now() - S.start)
  }
  if (isHost()) d.bans = [...S.bans]
  S.act.presence.send(d, target ? {target} : undefined).catch(warn)
}

// The host is whoever has been in the room longest. Every peer computes this
// from the same shared numbers, so they agree without asking anyone. When the
// host leaves, the next longest-present person takes over.
function updateHost(hostLeft = false) {
  const me = S.self?.peerId
  let best = me ? {id: me, key: S.key} : null
  for (const p of S.peers.values()) {
    if (!p.ready) continue
    if (!best || p.key < best.key || (p.key === best.key && p.peerId < best.id)) {
      best = {id: p.peerId, key: p.key}
    }
  }
  const next = best?.id ?? null
  if (next === S.hostId) return
  S.hostId = next
  if (hostLeft && next) {
    sys(next === me ? 'The host left. You’re the host now.' : `The host left. ${nameOf(next)} is the host now.`)
  }
  if (next && next === me) sendPresence()
  render()
}

function ban(userId, by) {
  if (!S || S.bans.has(userId)) return
  if (userId === S.self?.userId) {
    if (!FRESH) store.set('kicked:' + S.code, Date.now())
    leave(`You were removed from the room by ${by || 'the host'}.`)
    return
  }
  S.bans.add(userId)
  for (const p of [...S.peers.values()]) {
    if (p.userId !== userId) continue
    if (S.mic) {
      try {
        S.room.removeStream(S.mic.out, {target: p.peerId})
      } catch (err) {
        warn(err)
      }
    }
    dropPeer(p)
    if (by) sys(`${p.name} was removed by ${by}`)
  }
  updateHost()
  render()
}

function kick(p) {
  if (!isHost()) return
  S.act.kick.send({user: p.userId}).catch(warn)
  ban(p.userId, 'you')
}

async function askHistory(peerId) {
  const s = S
  try {
    const list = await s.act.history.request(null, {target: peerId, timeoutMs: 6000})
    if (S !== s || !Array.isArray(list)) return
    for (const m of list.slice(-HISTORY_MAX)) addMessage(m, true)
    s.log.sort((a, b) => a.t - b.t)
    renderLog()
  } catch (err) {
    warn(err)
  }
}

async function leave(note) {
  const s = S
  if (!s) return
  S = null
  clearTimeout(s.flashTimer)
  for (const p of s.peers.values()) p.remote?.destroy()
  s.mic?.stop()
  rows.clear()
  $('people').replaceChildren()
  $('log').replaceChildren()
  $('settings').hidden = true
  $('settings-toggle').setAttribute('aria-expanded', 'false')
  showHome(note)
  try {
    await s.room.leave()
  } catch (err) {
    warn(err)
  }
  s.ctx.close().catch(() => {})
}

// ---------------------------------------------------------------- chat

function addMessage(m, quiet) {
  const id = typeof m?.id === 'string' ? m.id.slice(0, 40) : ''
  const text = cleanText(m?.text)
  if (!id || !text || S.seen.has(id)) return
  S.seen.add(id)
  const entry = {
    id,
    name: cleanName(m.name) || 'guest',
    text,
    t: Number.isFinite(m.t) ? m.t : Date.now(),
    mine: !!m.mine
  }
  S.log.push(entry)
  if (!quiet) appendLog(entry)
}

function sys(text) {
  if (!S) return
  const entry = {sys: true, text, t: Date.now()}
  S.log.push(entry)
  appendLog(entry)
}

function logItem(m) {
  const li = el('li', m.sys ? 'sys' : m.mine ? 'mine' : '')
  if (m.sys) {
    li.textContent = m.text
  } else {
    li.append(el('span', 'from', m.name), el('span', 'text', m.text))
  }
  const time = el('time', 'muted', clock(m.t))
  time.dateTime = new Date(m.t).toISOString()
  li.append(time)
  return li
}

function appendLog(m) {
  const log = $('log')
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40
  log.append(logItem(m))
  while (log.children.length > LOG_MAX) log.firstChild.remove()
  if (atBottom || m.mine) log.scrollTop = log.scrollHeight
}

function renderLog() {
  const log = $('log')
  log.replaceChildren(...S.log.slice(-LOG_MAX).map(logItem))
  log.scrollTop = log.scrollHeight
}

$('chat-form').addEventListener('submit', e => {
  e.preventDefault()
  if (!S) return
  const text = cleanText($('chat-input').value)
  if (!text) return
  const m = {id: randomCode(16), name: S.name, text, t: Date.now()}
  S.act.chat.send(m).catch(warn)
  addMessage({...m, mine: true})
  $('chat-input').value = ''
})

// ---------------------------------------------------------------- people

function rowFor(id) {
  let r = rows.get(id)
  if (r) return r
  const li = el('li', 'person')
  const dot = el('span', 'dot')
  const name = el('span', 'name')
  const tags = el('span', 'tags muted')
  const who = el('div', 'who')
  who.append(dot, name, tags)
  li.append(who)
  r = {li, name, tags}

  if (id !== 'self') {
    const ctrl = el('div', 'ctrl')
    const vol = el('input')
    vol.type = 'range'
    vol.min = '0'
    vol.max = '200'
    vol.step = '5'
    vol.title = 'Volume (double-click to reset)'
    const volVal = el('span', 'vol-val muted')
    const mute = el('button', 'small')
    const kickBtn = el('button', 'small kick', 'Kick')
    ctrl.append(vol, volVal, mute, kickBtn)
    li.append(ctrl)
    Object.assign(r, {vol, volVal, mute, kick: kickBtn})

    const peer = () => S?.peers.get(id)
    vol.addEventListener('input', () => {
      const p = peer()
      if (!p) return
      p.volume = Number(vol.value) / 100
      store.set('vol:' + p.userId, p.volume)
      p.remote?.set(p.volume, p.localMute)
      paintPeer(p)
    })
    vol.addEventListener('dblclick', () => {
      vol.value = '100'
      vol.dispatchEvent(new Event('input'))
    })
    mute.addEventListener('click', () => {
      const p = peer()
      if (!p) return
      p.localMute = !p.localMute
      p.remote?.set(p.volume, p.localMute)
      paintPeer(p)
    })
    // Two clicks to kick, so it can't happen by accident.
    let armed = 0
    kickBtn.addEventListener('click', () => {
      const p = peer()
      if (!p) return
      if (Date.now() - armed < 3000) return kick(p)
      armed = Date.now()
      kickBtn.textContent = 'Sure?'
      kickBtn.classList.add('armed')
      setTimeout(() => {
        kickBtn.textContent = 'Kick'
        kickBtn.classList.remove('armed')
      }, 3000)
    })
  }
  rows.set(id, r)
  return r
}

function paintSelf() {
  const r = rowFor('self')
  r.name.textContent = S.name
  const tags = ['you']
  if (isHost()) tags.push('host')
  if (!S.mic) tags.push('no mic')
  else if (S.muted) tags.push('muted')
  r.tags.textContent = tags.join(' · ')
  return r
}

function paintPeer(p) {
  const r = rowFor(p.peerId)
  r.name.textContent = p.name
  const tags = []
  if (p.peerId === S.hostId) tags.push('host')
  if (!p.ready) tags.push('connecting')
  else if (!p.mic) tags.push('no mic')
  else if (p.muted) tags.push('muted')
  r.tags.textContent = tags.join(' · ')
  const pct = Math.round(p.volume * 100)
  if (document.activeElement !== r.vol) r.vol.value = String(pct)
  r.vol.setAttribute('aria-label', `Volume for ${p.name}`)
  r.volVal.textContent = `${pct}%`
  r.mute.textContent = p.localMute ? 'Unmute' : 'Mute'
  r.mute.setAttribute('aria-pressed', String(p.localMute))
  r.mute.title = p.localMute ? `Hear ${p.name} again` : `Mute ${p.name} for you only`
  r.li.classList.toggle('silenced', p.localMute)
  const silent = p.ready && !p.mic
  r.vol.hidden = r.volVal.hidden = r.mute.hidden = silent
  r.kick.hidden = !isHost()
  r.li.querySelector('.ctrl').hidden = silent && r.kick.hidden
  return r
}

function render() {
  if (!S) return
  const list = $('people')
  const people = [...S.peers.values()]
  const rank = (key, id) => (id === S.hostId ? -Infinity : key)
  people.sort((a, b) => rank(a.key, a.peerId) - rank(b.key, b.peerId) || (a.peerId < b.peerId ? -1 : 1))

  const ordered = [paintSelf().li, ...people.map(p => paintPeer(p).li)]
  ordered.forEach((li, i) => {
    if (list.children[i] !== li) list.insertBefore(li, list.children[i] || null)
  })
  while (list.children.length > ordered.length) list.lastChild.remove()

  $('count').textContent = String(ordered.length)
  paintStatus()
}

function paintStatus() {
  if (!S) return
  let text = S.flash
  if (!text) {
    if (!S.self) text = 'Connecting…'
    else if (!S.peers.size && S.locked && !S.created)
      text = 'Nobody here yet. If you expected people, check the password.'
    else if (!S.peers.size)
      text = S.locked
        ? 'Waiting for others. Share the link and, separately, the password.'
        : 'Waiting for others. Share the link or the room code.'
    else text = ''
  }
  $('status').textContent = text
}

function flash(text) {
  S.flash = text
  clearTimeout(S.flashTimer)
  S.flashTimer = setTimeout(() => {
    if (!S) return
    S.flash = ''
    paintStatus()
  }, 8000)
  paintStatus()
}

// Speaking indicators and the mic meter.
function tick(s) {
  if (S !== s) return
  const {mic} = s
  mic?.poll()
  rows.get('self')?.li.classList.toggle('speaking', !!mic?.speaking)
  for (const p of S.peers.values()) {
    rows.get(p.peerId)?.li.classList.toggle('speaking', !!p.remote?.speaking)
  }
  if (!$('settings').hidden) {
    const fill = $('meter-fill')
    fill.style.width = (mic ? dbToPct(mic.level) : 0) + '%'
    fill.classList.toggle('open', !!mic?.open && !mic.muted)
  }
  requestAnimationFrame(() => tick(s))
}

// ---------------------------------------------------------------- controls

function setMuted(muted) {
  if (!S?.mic) return
  S.muted = muted
  S.mic.setMuted(muted)
  $('mute').textContent = muted ? 'Unmute' : 'Mute'
  $('mute').setAttribute('aria-pressed', String(muted))
  sendPresence()
  render()
}

$('mute').addEventListener('click', () => S && setMuted(!S.muted))

document.addEventListener('keydown', e => {
  if (!S || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'm') return
  if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) return
  setMuted(!S.muted)
})

$('leave').addEventListener('click', () => leave())

$('copy').addEventListener('click', async () => {
  if (!S) return
  const link = linkFor(S.code, S.locked)
  try {
    await navigator.clipboard.writeText(link)
    $('copy').textContent = 'Copied'
    setTimeout(() => ($('copy').textContent = 'Copy link'), 1500)
  } catch {
    prompt('Copy this link', link)
  }
})

$('settings-toggle').addEventListener('click', async () => {
  const open = $('settings').hidden
  $('settings').hidden = !open
  $('settings-toggle').setAttribute('aria-expanded', String(open))
  if (open) await listMics()
})

async function listMics() {
  const select = $('mic-select')
  if (!S?.mic) {
    select.replaceChildren(el('option', '', 'No microphone'))
    select.disabled = true
    return
  }
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput')
    if (!devices.length) devices.push({deviceId: S.mic.deviceId, label: 'Default microphone'})
    select.replaceChildren(
      ...devices.map((d, i) => {
        const o = el('option', '', d.label || `Microphone ${i + 1}`)
        o.value = d.deviceId
        return o
      })
    )
    select.value = S.mic.deviceId
    select.disabled = devices.length < 2
  } catch (err) {
    warn(err)
  }
}

$('mic-select').addEventListener('change', async () => {
  if (!S?.mic) return
  try {
    const id = await S.mic.useDevice($('mic-select').value)
    store.set('mic', id)
  } catch (err) {
    warn(err)
    flash('Couldn’t switch microphones.')
  }
})

function paintSens() {
  const v = Number($('sens').value)
  $('sens-val').textContent = v === 0 ? 'off, always sending' : String(v)
  $('meter-mark').style.left = v + '%'
  $('meter-mark').hidden = v === 0
}

$('sens').addEventListener('input', () => {
  const v = Number($('sens').value)
  store.set('sens', v)
  S?.mic?.setThreshold(sensToDb(v))
  paintSens()
})

$('room-name').addEventListener('change', () => {
  if (!S) return
  const name = cleanName($('room-name').value)
  if (!name || name === S.name) return ($('room-name').value = S.name)
  S.name = name
  store.set('name', name)
  $('name').value = name
  sendPresence()
  render()
})

// Browsers may pause audio until the page is touched again.
document.addEventListener('pointerdown', () => {
  if (!S) return
  S.ctx.resume().catch(() => {})
  for (const p of S.peers.values()) p.remote?.resume()
})

window.addEventListener('pagehide', () => S?.room.leave())

showHome()
