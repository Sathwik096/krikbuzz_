import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'

interface Ball {
  type: 'ball'
  seq: number
  innings: number
  over: number
  ball: number
  batter: string
  nonStriker: string
  bowler: string
  runs: number
  extras: number
  extraType: string | null
  totalRuns: number
  isLegal: boolean
  wicket: { kind: string; playerOut: string } | null
  commentary: string | null
  ts: string
}

interface Batter {
  name: string
  runs: number
  balls: number
  fours: number
  sixes: number
  strikeRate: number
  out: boolean
  howOut: string | null
}

interface Bowler {
  name: string
  legalBalls: number
  overs: string
  runs: number
  wickets: number
  economy: number
}

interface Innings {
  innings: number
  runs: number
  wickets: number
  overs: string
  runRate: number
  extras: { total: number }
  batters: Batter[]
  bowlers: Bowler[]
}

interface Match {
  id: string
  name: string
  teamA: string
  teamB: string
  status: string
  oversPerInnings: number
}

type Tab = 'summary' | 'scorecard' | 'commentary'

function initials(name: string) {
  return name.split(/\s+/).map((part) => part[0]).join('').slice(0, 3).toUpperCase()
}

function formatDelivery(ball: Ball) {
  if (ball.wicket) return 'Wicket'
  if (ball.extraType === 'wide') return `Wide${ball.totalRuns > 1 ? ` +${ball.totalRuns - 1}` : ''}`
  if (ball.extraType === 'noball') return `No-ball${ball.totalRuns > 1 ? ` +${ball.totalRuns - 1}` : ''}`
  if (ball.extraType === 'bye') return `${ball.extras} bye${ball.extras === 1 ? '' : 's'}`
  if (ball.extraType === 'legbye') return `${ball.extras} leg bye${ball.extras === 1 ? '' : 's'}`
  if (ball.runs === 0) return 'No run'
  if (ball.runs === 4) return 'FOUR'
  if (ball.runs === 6) return 'SIX'
  return `${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}`
}

function App() {
  const [match, setMatch] = useState<Match | null>(null)
  const [innings, setInnings] = useState<Innings[]>([])
  const [balls, setBalls] = useState<Ball[]>([])
  const [tab, setTab] = useState<Tab>('summary')
  const [status, setStatus] = useState<'connecting' | 'live' | 'reconnecting'>('connecting')
  const [error, setError] = useState('')
  const lastSeq = useRef(0)

  const loadMatch = useCallback(async () => {
    const response = await fetch('/api/matches/demo')
    if (!response.ok) throw new Error('Unable to load match details')
    const data = await response.json()
    setMatch(data)
  }, [])

  const loadScorecard = useCallback(async () => {
    const response = await fetch('/api/matches/demo/scorecard')
    if (!response.ok) throw new Error('Unable to load the scorecard')
    const data = await response.json()
    setInnings(data.innings ?? [])
  }, [])

  useEffect(() => {
    let cancelled = false
    let socket: WebSocket | null = null
    let reconnectTimer: number | undefined
    let refreshTimer: number | undefined

    const loadHistory = async () => {
      const matchResponse = await fetch('/api/matches/demo')
      if (!matchResponse.ok) throw new Error('Unable to load current match sequence')
      const matchData = await matchResponse.json()
      const since = Math.max(0, Number(matchData.lastSeq) - 100)
      const response = await fetch(`/api/matches/demo/balls?since=${since}&limit=100`)
      if (!response.ok) throw new Error('Unable to load ball-by-ball history')
      const data = await response.json()
      if (!cancelled && data.balls?.length) {
        const history = data.balls as Ball[]
        setBalls(history.slice().reverse())
        lastSeq.current = history.at(-1)!.seq
      }
    }

    const connect = () => {
      if (cancelled) return
      setStatus(lastSeq.current ? 'reconnecting' : 'connecting')
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(`${protocol}//${window.location.host}/ws?matchId=demo&since=${lastSeq.current}`)
      socket.onopen = () => setStatus('live')
      socket.onmessage = (event) => {
        const ball = JSON.parse(event.data) as Ball
        if (ball.type !== 'ball' || ball.seq <= lastSeq.current) return
        lastSeq.current = ball.seq
        setBalls((current) => [ball, ...current].slice(0, 100))
        window.clearTimeout(refreshTimer)
        refreshTimer = window.setTimeout(() => {
          void Promise.all([loadMatch(), loadScorecard()])
            .then(() => setError(''))
            .catch((caught: unknown) => {
              setError(caught instanceof Error ? caught.message : 'Unable to refresh match data')
            })
        }, 120)
      }
      socket.onclose = () => {
        if (cancelled) return
        setStatus('reconnecting')
        reconnectTimer = window.setTimeout(connect, 1000)
      }
      socket.onerror = () => socket?.close()
    }

    const bootstrap = () => {
      void Promise.all([loadMatch(), loadScorecard(), loadHistory()])
        .then(() => {
          if (cancelled) return
          setError('')
          connect()
        })
        .catch((caught: unknown) => {
          if (cancelled) return
          setError(caught instanceof Error ? caught.message : 'Unable to connect')
          setStatus('reconnecting')
          reconnectTimer = window.setTimeout(bootstrap, 2000)
        })
    }
    bootstrap()

    return () => {
      cancelled = true
      if (reconnectTimer) window.clearTimeout(reconnectTimer)
      window.clearTimeout(refreshTimer)
      socket?.close()
    }
  }, [loadMatch, loadScorecard])

  const currentInnings = innings.at(-1) ?? null
  const previousInnings = innings.length > 1 ? innings.at(-2)! : null
  const battingTeam = currentInnings && match
    ? currentInnings.innings % 2 === 1 ? match.teamA : match.teamB
    : null
  const latestBall = balls[0]

  return (
    <main className="page-shell">
      <header className="site-header">
        <a className="brand" href="/" aria-label="Krikbuzz Live home">
          <span className="brand-mark">K</span>
          <span>Krikbuzz <b>Live</b></span>
        </a>
        <span className={`connection ${status}`} role="status" aria-live="polite">
          <i aria-hidden="true" />
          {status === 'live' ? 'Live updates' : status === 'reconnecting' ? 'Reconnecting' : 'Connecting'}
        </span>
      </header>

      <section className="match-card" aria-label="Live cricket match">
        <div className="match-heading">
          <div>
            <p className="eyebrow">CRICKET · DEMO MATCH</p>
            <h1>{match?.name ?? 'Live match centre'}</h1>
          </div>
          <span className={`live-tag ${match?.status === 'live' ? '' : 'not-live'}`}>
            {match?.status === 'live' && <i aria-hidden="true" />}
            {match?.status === 'live' ? 'LIVE' : match?.status.toUpperCase() ?? 'MATCH'}
          </span>
        </div>

        <div className="scoreboard" aria-label="Match score">
          {[match?.teamA, match?.teamB].map((team, index) => {
            if (!team) return null
            const score = innings.find((item) => item.innings % 2 === (index === 0 ? 1 : 0))
            const isBatting = team === battingTeam
            return (
              <div className={`team-score ${isBatting ? 'batting' : ''}`} key={team}>
                <span className={`team-crest crest-${index}`}>{initials(team)}</span>
                <div className="team-details">
                  <strong>{team}</strong>
                  {isBatting && <small>Batting</small>}
                </div>
                <div className="score-value">
                  <b>{score ? `${score.runs}/${score.wickets}` : '—'}</b>
                  {score && <small>{score.overs} overs</small>}
                </div>
              </div>
            )
          })}
        </div>

        <div className="match-summary">
          {currentInnings ? (
            <span>Innings {currentInnings.innings} · {currentInnings.overs} of {match?.oversPerInnings ?? 10} overs</span>
          ) : <span>Waiting for the first delivery</span>}
          {currentInnings && <span>Run rate <b>{currentInnings.runRate.toFixed(2)}</b></span>}
        </div>

        <nav className="tabs" role="tablist" aria-label="Match details">
          {([
            ['summary', 'Summary'],
            ['scorecard', 'Scorecard'],
            ['commentary', 'Commentary'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              id={`tab-${id}`}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls="match-tabpanel"
              className={tab === id ? 'active' : ''}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>

        {error && <p className="error" role="alert">{error}</p>}

        <div className="tab-content" id="match-tabpanel" role="tabpanel" aria-labelledby={`tab-${tab}`} aria-live="polite">
          {tab === 'summary' && (
            <div className="summary-view">
              <div className="innings-strip">
                <div className="section-title">
                  <h2>Innings scores</h2>
                  <span>{match?.oversPerInnings ?? 10} overs per innings</span>
                </div>
                {[previousInnings, currentInnings].filter((item): item is Innings => item !== null).map((item) => {
                  const team = match && item.innings % 2 === 1 ? match.teamA : match?.teamB
                  return (
                    <div className="innings-row" key={item.innings}>
                      <span className="mini-crest">{team ? initials(team) : '—'}</span>
                      <div><b>{team}</b><small>Innings {item.innings}</small></div>
                      <strong>{item.runs}/{item.wickets}</strong>
                      <small>{item.overs} ov</small>
                    </div>
                  )
                })}
                {!currentInnings && <p className="empty-state">The live score will appear here as the simulator delivers balls.</p>}
              </div>

              <div className="recent-over">
                <div className="section-title">
                  <h2>Latest delivery</h2>
                  {latestBall && <span>Over {latestBall.over}</span>}
                </div>
                {latestBall ? (
                  <div className="latest-delivery">
                    <span className={`delivery-chip ${latestBall.wicket ? 'wicket' : latestBall.totalRuns >= 4 ? 'boundary' : ''}`}>
                      {latestBall.wicket ? 'W' : latestBall.totalRuns}
                    </span>
                    <div>
                      <b>{formatDelivery(latestBall)}</b>
                      <p>{latestBall.batter} · {latestBall.bowler}</p>
                    </div>
                    <small>#{latestBall.seq}</small>
                  </div>
                ) : <p className="empty-state">No deliveries yet.</p>}
              </div>
            </div>
          )}

          {tab === 'scorecard' && (
            <div className="scorecard-view">
              {!currentInnings ? <p className="empty-state">Scorecard will appear after the first delivery.</p> : (
                <>
                  <div className="section-title scorecard-heading">
                    <h2>{battingTeam} batting</h2>
                    <span>{currentInnings.runs}/{currentInnings.wickets} · {currentInnings.overs} overs</span>
                  </div>
                  <div className="table-scroll">
                    <table>
                      <thead><tr><th>Batter</th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr></thead>
                      <tbody>
                        {currentInnings.batters.map((batter) => (
                          <tr key={batter.name}>
                            <td><b>{batter.name}</b><small>{batter.howOut ?? (batter.out ? 'Out' : 'not out')}</small></td>
                            <td>{batter.runs}</td><td>{batter.balls}</td><td>{batter.fours}</td><td>{batter.sixes}</td><td>{batter.strikeRate.toFixed(1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="extras-line">Extras <b>{currentInnings.extras.total}</b></div>
                  <div className="section-title bowling-heading"><h2>Bowling</h2></div>
                  <div className="table-scroll">
                    <table>
                      <thead><tr><th>Bowler</th><th>O</th><th>R</th><th>W</th><th>Eco</th></tr></thead>
                      <tbody>
                        {currentInnings.bowlers.map((bowler) => (
                          <tr key={bowler.name}>
                            <td><b>{bowler.name}</b></td><td>{bowler.overs}</td><td>{bowler.runs}</td><td>{bowler.wickets}</td><td>{bowler.economy.toFixed(1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'commentary' && (
            <div className="commentary-view">
              <div className="section-title"><h2>Ball-by-ball</h2><span>Newest first</span></div>
              {balls.length === 0 ? <p className="empty-state">Waiting for the first delivery.</p> : (
                <ol className="commentary-list">
                  {balls.map((ball) => (
                    <li key={ball.seq}>
                      <span className={`delivery-chip ${ball.wicket ? 'wicket' : ball.totalRuns >= 4 ? 'boundary' : ''}`}>
                        {ball.wicket ? 'W' : ball.totalRuns}
                      </span>
                      <div>
                        <b>{ball.over}.{ball.ball} · {formatDelivery(ball)}</b>
                        <p>{ball.batter} facing {ball.bowler}</p>
                        {ball.commentary && <p>{ball.commentary}</p>}
                      </div>
                      <small>#{ball.seq}</small>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      </section>
      <footer>Live scores powered by the Krikbuzz demo simulator</footer>
    </main>
  )
}

export default App
