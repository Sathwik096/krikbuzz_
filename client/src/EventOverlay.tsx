import type { CSSProperties } from 'react'

export type MatchEventKind = 'four' | 'six' | 'wicket'

export interface MatchEvent {
  seq: number
  kind: MatchEventKind
  batter: string
  bowler: string
  detail: string
}

interface Props {
  event: MatchEvent | null
}

const SPARKS = [
  { angle: '-150deg', dist: '56px', color: '#f9ab00', delay: '0.08s' },
  { angle: '-115deg', dist: '64px', color: '#188038', delay: '0.04s' },
  { angle: '-65deg', dist: '66px', color: '#185abc', delay: '0.06s' },
  { angle: '-28deg', dist: '58px', color: '#f9ab00', delay: '0.1s' },
  { angle: '26deg', dist: '54px', color: '#188038', delay: '0.08s' },
  { angle: '154deg', dist: '56px', color: '#4285f4', delay: '0.05s' },
]

export function EventOverlay({ event }: Props) {
  if (!event) return null

  const badge = event.kind === 'four' ? '4' : event.kind === 'six' ? '6' : 'W'
  const headline = event.kind === 'four' ? 'FOUR' : event.kind === 'six' ? 'SIX' : 'OUT'

  return (
    <div
      key={event.seq}
      className={`event-overlay event-${event.kind}`}
      role="status"
      aria-live="assertive"
      aria-label={`${headline}: ${event.detail}`}
    >
      <div className="event-backdrop" aria-hidden="true" />

      {event.kind === 'four' && (
        <div className="event-track" aria-hidden="true">
          <div className="four-sweep" />
          <div className="four-ball" />
          <div className="four-rope" />
        </div>
      )}

      {event.kind === 'six' && (
        <div className="event-arc-stage" aria-hidden="true">
          <svg className="six-arc-svg" viewBox="0 0 320 96" preserveAspectRatio="none">
            <path
              className="six-arc-path"
              d="M 28 84 Q 160 -20 292 66"
              fill="none"
              stroke="url(#sixArcGrad)"
              strokeWidth="3"
              strokeDasharray="6 6"
              strokeLinecap="round"
            />
            <defs>
              <linearGradient id="sixArcGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#188038" stopOpacity="0.2" />
                <stop offset="55%" stopColor="#188038" />
                <stop offset="100%" stopColor="#f9ab00" />
              </linearGradient>
            </defs>
          </svg>
          <div className="six-ball" />
          {SPARKS.map((spark, index) => (
            <span
              key={index}
              className="six-spark"
              style={{
                '--spark-angle': spark.angle,
                '--spark-dist': spark.dist,
                '--spark-color': spark.color,
                animationDelay: spark.delay,
              } as CSSProperties}
            />
          ))}
        </div>
      )}

      {event.kind === 'wicket' && (
        <div className="wicket-stumps" aria-hidden="true">
          <svg viewBox="0 0 72 68" width="54" height="50">
            <rect className="bail bail-left" x="15" y="10" width="19" height="4.5" rx="2.25" fill="#b3261e" />
            <rect className="bail bail-right" x="38" y="10" width="19" height="4.5" rx="2.25" fill="#b3261e" />
            <rect className="stump stump-left" x="19" y="16" width="5.5" height="44" rx="2.75" fill="#d93025" />
            <rect className="stump stump-mid" x="33.25" y="16" width="5.5" height="44" rx="2.75" fill="#b3261e" />
            <rect className="stump stump-right" x="47.5" y="16" width="5.5" height="44" rx="2.75" fill="#d93025" />
            <rect x="12" y="59" width="48" height="3" rx="1.5" fill="#e8eaed" />
          </svg>
        </div>
      )}

      <div className="event-content">
        <span className="event-badge">{badge}</span>
        <div className="event-text">
          <strong>{headline}</strong>
          <small>{event.detail}</small>
        </div>
      </div>
    </div>
  )
}
