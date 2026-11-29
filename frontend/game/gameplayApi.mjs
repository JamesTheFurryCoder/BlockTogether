import { getSignedInPlayer } from '../api/gateway.mjs'
import { GameplayRecorder } from './gameplayRecorder.mjs'

// All gameplay API calls use the public gateway through GameplayRecorder:
// POST /api/sessions, POST /api/sessions/:id/events, PATCH /api/sessions/:id.
export function createGameplayApi(game, getPosition) {
  const username = sessionStorage.getItem('blocktogether:username')
  if (!username) throw new Error('Please sign in before entering a game.')
  const recorder = new GameplayRecorder({ game, username, playerReady: getSignedInPlayer() })
  let lastPosition = null
  let finishing = null

  function report(error) {
    console.error(`Could not save ${game} gameplay:`, error)
  }

  function recordPosition() {
    if (recorder.closing) return
    const position = Array.from(getPosition())
    if (lastPosition && position.every((value, axis) => value === lastPosition[axis])) return
    recorder.record('position', ...position)
    lastPosition = position
  }

  function flush() {
    return recorder.flush()
  }

  function record(type, position = getPosition()) {
    recorder.record(type, ...position)
    // Outcomes flush immediately; retries keep the original event IDs.
    void flush().catch(report)
  }

  function endSession() {
    recordPosition()
    clearInterval(recordingTimer)
    return recorder.close()
  }

  function finish() {
    if (finishing) return finishing
    finishing = (async () => {
      let timeout
      try {
        await Promise.race([
          endSession(),
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Session cleanup timed out.')), 5000)
          }),
        ])
      } catch (error) {
        report(error) // Pending events and session ends remain in localStorage.
      } finally {
        clearTimeout(timeout)
      }
    })().finally(() => { finishing = null })
    return finishing
  }

  const recordingTimer = setInterval(() => {
    recordPosition()
    void flush().catch(report)
  }, 1000)
  recordPosition()
  void flush().catch(report)
  window.addEventListener('pagehide', () => { void endSession().catch(report) })
  // A back/forward-cache restore must start a fresh session after pagehide ended it.
  window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      recordPosition()
      void flush().catch(report)
    }
  })

  return { record, recordPosition, flush, endSession, finish }
}
