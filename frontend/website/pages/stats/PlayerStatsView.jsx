import React, { useEffect, useState } from 'react'
import { GATEWAY_URL } from '../../../api/gateway.mjs'

function formatPlaytime(minutes) {
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  return hours ? `${hours}h ${remainingMinutes}m` : `${remainingMinutes}m`
}

function Stat({ label, value }) {
  return (
    <div className="player-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

async function getAIinsight(statistics, signal) {
  const response = await fetch(`${GATEWAY_URL}/api/ai/insights`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stats: statistics }),
    signal,
  })

  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Could not load insights')
  if (typeof data.summary !== 'string' || !data.summary.trim()) {
    throw new Error('The AI service returned an empty insight.')
  }

  return data.summary.trim()
}

function AIInsight({ stats }) {
  const [insight, setInsight] = useState({ loading: true, summary: '', error: '' })

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setInsight({ loading: true, summary: '', error: '' })

    getAIinsight(stats, controller.signal)
      .then(summary => {
        if (active) setInsight({ loading: false, summary, error: '' })
      })
      .catch(error => {
        if (active) {
          setInsight({
            loading: false,
            summary: '',
            error: error instanceof Error ? error.message : 'Could not load insights',
          })
        }
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [stats])

  return (
    <section aria-labelledby="ai-insight-title">
      <h2 id="ai-insight-title">AI insight</h2>
      {insight.loading && <p className="stats-message" role="status">Loading AI insight...</p>}
      {insight.error && <p className="stats-error" role="alert">{insight.error}</p>}
      {insight.summary && <p className="stats-message">{insight.summary}</p>}
    </section>
  )
}

export default function PlayerStatsView({ stats, error, loading, onRefresh, onHomePage }) {
  return (
    <>
      <header className="site-header">
        <a className="logo" href="/">BlockTogether</a>
        <nav aria-label="Main navigation">
          <a href="#stats">Player stats</a>
        </nav>
      </header>
      <main className="stats-shell" id="stats">
        <section className="stats-card" aria-labelledby="player-stats-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">YOUR PLAY INSIGHTS</p>
              <h1 id="player-stats-title">Player statistics</h1>
            </div>
            <button
              className="stats-refresh"
              type="button"
              onClick={onRefresh}
              disabled={loading}
            >
              {loading ? 'Updating…' : 'Refresh'}
            </button>
          </div>

          {loading && <p className="stats-message" role="status">Loading your statistics…</p>}
          {error && (
            <div className="stats-error" role="alert">
              <p>{error}</p>
              <button type="button" onClick={onRefresh}>Try again</button>
            </div>
          )}
          {!loading && !error && stats && (
            <>
              {stats.breakReminder && stats.breakReminderMessage && (
                <p className="break-reminder" role="status">{stats.breakReminderMessage}</p>
              )}
              <dl className="player-stats-grid" aria-live="polite">
                <Stat label="Total playtime" value={formatPlaytime(stats.totalPlaytimeMinutes)} />
                <Stat label="Completed sessions" value={stats.totalSessions} />
                <Stat label="Average session" value={formatPlaytime(stats.averageSessionMinutes)} />
                <Stat label="Playtime in last 24 hours" value={formatPlaytime(stats.playtimeLast24hMinutes)} />
                {Number.isFinite(stats.blocksInWorld) && <Stat label="Saved blocks in world" value={stats.blocksInWorld} />}
                <Stat label="Blocks placed" value={stats.blocksPlaced} />
                <Stat label="Blocks broken" value={stats.blocksBroken} />
                <Stat label="Entities defeated" value={stats.entityKills} />
                <Stat label="Movement samples" value={stats.positionSamples} />
                <Stat label="Maze wins" value={stats.mazeWins} />
                <Stat label="Game deaths" value={stats.gameDeaths} />
                <Stat label="Mob-arena waves won" value={stats.mobArenaWavesWon} />
                <Stat label="Platform-runner landings" value={stats.platformRunnerLands} />
              </dl>
              <p className="stats-message">Playtime includes completed sessions. Block totals include AI edits.</p>
              {stats.weatherdata === null && (
                <p className="stats-message" role="status">
                  Weather is currently unavailable. AI insights will use your gameplay statistics.
                </p>
              )}
              <AIInsight stats={stats} />
            </>
          )}
        </section>
        <button onClick={onHomePage}>Back to Home</button>
      </main>
    </>
  )
}
