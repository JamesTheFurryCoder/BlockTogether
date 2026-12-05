import React, { useEffect, useState } from 'react'
import { loadPlayerInsights } from '../../../api/gateway.mjs'

// The stats page uses this named location for break suggestions.
const INSIGHT_WEATHER_LOCATION = { city: 'Tacoma', state: 'Washington', country: 'US' }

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

function AIInsightTrace({ toolsUsed, steps }) {
  return (
    <div className="ai-insight-trace">
      <p><strong>Tools used:</strong> {toolsUsed.length ? toolsUsed.join(', ') : 'None'}</p>
      {steps.length > 0 ? (
        <details>
          <summary>Agent steps ({steps.length})</summary>
          <ol className="ai-insight-steps">
            {steps.map((step, index) => {
              const tool = typeof step.tool === 'string' ? step.tool : 'Unknown tool'
              return (
                <li key={index}>
                  {step.type === 'reason' ? (
                    <>
                      <strong>Assistant message</strong>
                      <p>{typeof step.text === 'string' ? step.text : 'No message provided.'}</p>
                    </>
                  ) : step.type === 'act' ? (
                    <>
                      <strong>Tool request: <code>{tool}</code></strong>
                      <p>Arguments</p>
                      <pre>{JSON.stringify(step.args ?? {}, null, 2)}</pre>
                    </>
                  ) : step.type === 'observe' ? (
                    <>
                      <strong>{step.result?.error ? 'Tool error' : 'Tool result'}: <code>{tool}</code></strong>
                      <pre>{JSON.stringify(step.result ?? null, null, 2)}</pre>
                    </>
                  ) : (
                    <pre>{JSON.stringify(step, null, 2)}</pre>
                  )}
                </li>
              )
            })}
          </ol>
        </details>
      ) : <p>No agent steps were returned.</p>}
    </div>
  )
}

function AIInsight({ stats }) {
  const [insight, setInsight] = useState({ loading: true, summary: '', toolsUsed: [], steps: [], error: '' })

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setInsight({ loading: true, summary: '', toolsUsed: [], steps: [], error: '' })

    loadPlayerInsights({ userId: stats.userId, ...INSIGHT_WEATHER_LOCATION, signal: controller.signal })
      .then(result => {
        if (active) setInsight({ ...result, loading: false, error: '' })
      })
      .catch(error => {
        if (active) {
          setInsight({
            loading: false,
            summary: '',
            toolsUsed: [],
            steps: [],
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
      <p>Weather location: {INSIGHT_WEATHER_LOCATION.city}, {INSIGHT_WEATHER_LOCATION.state}</p>
      {insight.loading && <p className="stats-message" role="status">Loading AI insight...</p>}
      {insight.error && <p className="stats-error" role="alert">{insight.error}</p>}
      {insight.summary && (
        <>
          <p className="stats-message">{insight.summary}</p>
          <AIInsightTrace toolsUsed={insight.toolsUsed} steps={insight.steps} />
        </>
      )}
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
              <AIInsight stats={stats} />
            </>
          )}
        </section>
        <button onClick={onHomePage}>Back to Home</button>
      </main>
    </>
  )
}
