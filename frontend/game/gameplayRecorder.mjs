import { gatewayRequest } from '../api/gateway.mjs'

// Keep unsent events with their original session, including across refreshes.
// eventId makes replay safe if the server saved a request whose response was lost.
export class GameplayRecorder {
  constructor({ playerReady, username, game = 'home-world', storage = localStorage, request = gatewayRequest }) {
    this.storage = storage
    this.request = request
    this.game = game
    const backupId = game === 'home-world' ? username : `${username}:${game}`
    this.key = `blocktogether:pending-events:${backupId}`
    this.endKey = `blocktogether:pending-session-ends:${backupId}`
    this.playerReady = playerReady
    this.sessionId = null
    this.closing = false
    this.inFlight = null
    try {
      this.pending = JSON.parse(storage.getItem(this.key) || '[]')
      this.pendingEnds = JSON.parse(storage.getItem(this.endKey) || '[]')
      if (!Array.isArray(this.pending) || !Array.isArray(this.pendingEnds)) throw new Error('Invalid gameplay backup')
    } catch {
      this.pending = []
      this.pendingEnds = []
    }
    this.ensureSession().catch(error => console.error('Could not start gameplay recording:', error))
  }

  ensureSession() {
    if (!this.ready) {
      this.ready = this.start(this.playerReady)
      this.ready.catch(() => { this.ready = null })
    }
    return this.ready
  }

  persist() {
    try {
      if (this.pending.length) this.storage.setItem(this.key, JSON.stringify(this.pending))
      else this.storage.removeItem(this.key)
      if (this.pendingEnds.length) this.storage.setItem(this.endKey, JSON.stringify(this.pendingEnds))
      else this.storage.removeItem(this.endKey)
    } catch (error) {
      console.error('Could not back up gameplay events:', error)
    }
  }

  async start(playerReady) {
    const player = await playerReady
    const response = await this.request('/api/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: player.id, game: this.game }), keepalive: true,
    })
    const session = await response.json()
    if (!Number.isSafeInteger(session.id) || session.id <= 0) throw new Error('Invalid gameplay session.')
    this.sessionId = session.id
    for (const entry of this.pending) if (entry.sessionId === null) entry.sessionId = session.id
    this.persist()
    return session
  }

  record(type, x, y, z) {
    this.recordBatch([{ type, x, y, z }])
  }

  recordBatch(events) {
    if (this.closing) return
    for (const event of events) this.pending.push({ sessionId: this.sessionId, event: {
      ...event, eventId: crypto.randomUUID(), timestamp: new Date().toISOString(),
    } })
    this.persist()
  }

  flush() {
    if (this.inFlight) return this.inFlight
    this.inFlight = (async () => {
      await this.ensureSession()
      while (this.pending.length) {
        const sessionId = this.pending[0].sessionId
        // Small batches fit within the browser's keepalive request budget.
        const batch = this.pending.filter(entry => entry.sessionId === sessionId).slice(0, 100)
        await this.request(`/api/sessions/${sessionId}/events`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events: batch.map(entry => entry.event) }), keepalive: true,
        })
        const sent = new Set(batch)
        this.pending = this.pending.filter(entry => !sent.has(entry))
        this.persist()
      }
      await this.flushEnds()
    })().finally(() => { this.inFlight = null })
    return this.inFlight
  }

  flushEnds() {
    if (!this.endFlush) this.endFlush = this.sendEnds().finally(() => { this.endFlush = null })
    return this.endFlush
  }

  async sendEnds() {
    for (const entry of [...this.pendingEnds]) {
      try {
        await this.request(`/api/sessions/${entry.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endedAt: entry.endedAt }), keepalive: true,
        })
      } catch (error) {
        if (error.status !== 409) throw error
      }
      this.pendingEnds = this.pendingEnds.filter(item => item !== entry)
      this.persist()
    }
  }

  close() {
    this.closing = true
    // Capture the actual exit time before waiting for requests.
    this.endedAt ??= new Date().toISOString()
    if (this.endRequest) return this.endRequest
    this.endRequest = (async () => {
      await this.ensureSession()
      if (!this.pendingEnds.some(entry => entry.id === this.sessionId)) {
        this.pendingEnds.push({ id: this.sessionId, endedAt: this.endedAt })
        this.persist()
      }
      // Events can still arrive for an ended session. End playtime even when an
      // event request is stalled; both requests use keepalive during pagehide.
      await Promise.all([this.flush(), this.flushEnds()])
    })()
    this.endRequest.catch(() => { this.endRequest = null })
    return this.endRequest
  }
}
