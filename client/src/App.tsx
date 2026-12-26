import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import './App.css'
import { EventOverlay } from './EventOverlay'
import type { MatchEvent } from './EventOverlay'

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
  commentaryPending?: boolean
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

interface InningsSummary {
  matchId: string
  innings: number
  teamName: string
  runs: number
  wickets: number
  overs: string
  highlights: string[]
  createdAt: string
}

interface Match {
  id: string
  name: string
  teamA: string
  teamB: string
  status: string
  oversPerInnings: number
}

interface AuthUser {
  id: number
  email: string
  name: string
  role: 'fan' | 'admin'
}

interface ChatMessage {
  id: number
  userId: number
  userName: string
  text: string
  ts: string
}

interface Prediction {
  innings: number
  over: number
  bucket: '0-5' | '6-10' | '11+'
  points: number | null
}

interface PredictionStatus {
  target: { innings: number; over: number }
  prediction: Prediction | null
}

interface LeaderboardEntry {
  userId: number
  name: string
  points: number
  predictions: number
}

type Tab = 'summary' | 'scorecard' | 'commentary' | 'predictions' | 'chat' | 'ask'
type Bucket = Prediction['bucket']

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  0: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike extends Event {
  results: ArrayLike<SpeechRecognitionResultLike>
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string
}

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

interface OfflineSnapshot {
  match: Match | null
  innings: Innings[]
  balls: Ball[]
  inningsSummaries: InningsSummary[]
  savedAt: string
}

const OFFLINE_CACHE_KEY = 'krikbuzz-offline-snapshot'
const ALERTS_STORAGE_KEY = 'krikbuzz-wicket-alerts'

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null
}

function readOfflineSnapshot(): OfflineSnapshot | null {
  try {
    const raw = window.localStorage.getItem(OFFLINE_CACHE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as OfflineSnapshot
  } catch {
    return null
  }
}

function writeOfflineSnapshot(snapshot: OfflineSnapshot) {
  try {
    window.localStorage.setItem(OFFLINE_CACHE_KEY, JSON.stringify(snapshot))
  } catch {
    // Ignore storage quota errors.
  }
}

function formatBallLabel(ball: Pick<Ball, 'over' | 'ball'>) {
  // API `over` is 1-based (over 1 = first over). Display standard cricket notation: 0.1..0.6, 1.1..1.6.
  return `${Math.max(0, ball.over - 1)}.${ball.ball}`
}

function mergeBalls(current: Ball[], incoming: Ball[], limit = 100): Ball[] {
  const bySeq = new Map<number, Ball>()
  for (const ball of current) bySeq.set(ball.seq, ball)
  for (const ball of incoming) {
    const existing = bySeq.get(ball.seq)
    if (existing && existing.commentary && !ball.commentary) {
      bySeq.set(ball.seq, { ...ball, commentary: existing.commentary, commentaryPending: false })
    } else {
      bySeq.set(ball.seq, ball)
    }
  }
  return [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, limit)
}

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

async function readJsonResponse<T = Record<string, unknown>>(response: Response): Promise<T | null> {
  try {
    return await response.json() as T
  } catch {
    return null
  }
}

function App() {
  const [match, setMatch] = useState<Match | null>(() => readOfflineSnapshot()?.match ?? null)
  const [innings, setInnings] = useState<Innings[]>(() => readOfflineSnapshot()?.innings ?? [])
  const [balls, setBalls] = useState<Ball[]>(() => readOfflineSnapshot()?.balls ?? [])
  const [tab, setTab] = useState<Tab>('summary')
  const [status, setStatus] = useState<'connecting' | 'live' | 'reconnecting'>('connecting')
  const [isOffline, setIsOffline] = useState(() => !navigator.onLine)
  const [error, setError] = useState('')
  const [token, setToken] = useState(() => window.localStorage.getItem('krikbuzz-token') ?? '')
  const [user, setUser] = useState<AuthUser | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login')
  const [authName, setAuthName] = useState('')
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [predictionStatus, setPredictionStatus] = useState<PredictionStatus | null>(null)
  const [selectedBucket, setSelectedBucket] = useState<Bucket | null>(null)
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([])
  const [inningsSummaries, setInningsSummaries] = useState<InningsSummary[]>(() => readOfflineSnapshot()?.inningsSummaries ?? [])
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [chatText, setChatText] = useState('')
  const [askQuestion, setAskQuestion] = useState('')
  const [askAnswer, setAskAnswer] = useState('')
  const [askError, setAskError] = useState('')
  const [askBusy, setAskBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [engagementError, setEngagementError] = useState('')
  const [engagementBusy, setEngagementBusy] = useState(false)
  const [matchEvent, setMatchEvent] = useState<MatchEvent | null>(null)
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [alertsEnabled, setAlertsEnabled] = useState(() => (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'granted' &&
    window.localStorage.getItem(ALERTS_STORAGE_KEY) === 'true'
  ))
  const [alertsNotice, setAlertsNotice] = useState('')
  const lastSeq = useRef(0)
  const predictionKey = useRef('')
  const eventTimer = useRef<number | undefined>(undefined)
  const alertsEnabledRef = useRef(alertsEnabled)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const speechSupported = typeof window !== 'undefined' && Boolean(getSpeechRecognitionCtor())
  const notificationsSupported = typeof window !== 'undefined' && 'Notification' in window

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled
  }, [alertsEnabled])

  useEffect(() => {
    const onOnline = () => setIsOffline(false)
    const onOffline = () => setIsOffline(true)
    const onInstallPrompt = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as BeforeInstallPromptEvent)
    }
    const onInstalled = () => setInstallPrompt(null)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('beforeinstallprompt', onInstallPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('beforeinstallprompt', onInstallPrompt)
      window.removeEventListener('appinstalled', onInstalled)
      recognitionRef.current?.stop()
    }
  }, [])

  useEffect(() => {
    if (!match && innings.length === 0) return
    writeOfflineSnapshot({
      match,
      innings,
      balls: balls.slice(0, 50),
      inningsSummaries: inningsSummaries.slice(0, 5),
      savedAt: new Date().toISOString(),
    })
  }, [match, innings, balls, inningsSummaries])

  const loadMatch = useCallback(async () => {
    const response = await fetch('/api/matches/demo', { cache: 'no-store' })
    if (!response.ok) throw new Error('Unable to load match details')
    const data = await response.json()
    setMatch(data)
  }, [])

  const loadScorecard = useCallback(async () => {
    const response = await fetch('/api/matches/demo/scorecard', { cache: 'no-store' })
    if (!response.ok) throw new Error('Unable to load the scorecard')
    const data = await response.json()
    setInnings(data.innings ?? [])
  }, [])

  const loadChat = useCallback(async () => {
    const response = await fetch('/api/matches/demo/chat?limit=50', { cache: 'no-store' })
    if (!response.ok) throw new Error('Unable to load match chat')
    const data = await response.json()
    setChatMessages(data.messages ?? [])
  }, [])

  const loadLeaderboard = useCallback(async () => {
    const response = await fetch('/api/matches/demo/leaderboard', { cache: 'no-store' })
    if (!response.ok) throw new Error('Unable to load leaderboard')
    const data = await response.json()
    setLeaderboard(data.leaderboard ?? [])
  }, [])

  const loadInningsSummaries = useCallback(async () => {
    const response = await fetch('/api/matches/demo/summaries?limit=5', { cache: 'no-store' })
    if (!response.ok) throw new Error('Unable to load innings highlights')
    const data = await response.json()
    setInningsSummaries(data.summaries ?? [])
  }, [])

  useEffect(() => {
    let cancelled = false
    let socket: WebSocket | null = null
    let reconnectTimer: number | undefined
    let refreshTimer: number | undefined
    let watchdogTimer: number | undefined
    let reconnectAttempts = 0
    let lastActivityAt = Date.now()
    let catchingUp = false

    const nextReconnectDelay = () => {
      const base = Math.min(15_000, 1000 * 2 ** Math.min(reconnectAttempts, 4))
      reconnectAttempts += 1
      return base + Math.floor(Math.random() * 500)
    }

    const scheduleRefresh = () => {
      window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        void Promise.all([loadMatch(), loadScorecard()])
          .then(() => { if (!cancelled) setError('') })
          .catch((caught: unknown) => {
            if (!cancelled) setError(caught instanceof Error ? caught.message : 'Unable to refresh match data')
          })
      }, 120)
    }

    const handleLiveBallEffects = (ball: Ball) => {
      const nextEvent: MatchEvent | null = ball.wicket
        ? {
            seq: ball.seq,
            kind: 'wicket',
            batter: ball.wicket.playerOut,
            bowler: ball.bowler,
            detail: `${ball.wicket.playerOut} · ${ball.wicket.kind} (${ball.bowler})`,
          }
        : ball.runs === 6
          ? {
              seq: ball.seq,
              kind: 'six',
              batter: ball.batter,
              bowler: ball.bowler,
              detail: `${ball.batter} clears the rope off ${ball.bowler}`,
            }
          : ball.runs === 4
            ? {
                seq: ball.seq,
                kind: 'four',
                batter: ball.batter,
                bowler: ball.bowler,
                detail: `${ball.batter} finds the boundary off ${ball.bowler}`,
              }
            : null
      if (nextEvent) {
        setMatchEvent(nextEvent)
        window.clearTimeout(eventTimer.current)
        eventTimer.current = window.setTimeout(() => setMatchEvent(null), 2400)
      }
      if (ball.wicket && alertsEnabledRef.current && 'Notification' in window && Notification.permission === 'granted') {
        const title = `WICKET! ${ball.wicket.playerOut}`
        const options: NotificationOptions = {
          body: `${ball.wicket.kind} b ${ball.bowler} · Over ${formatBallLabel(ball)}`,
          icon: '/icon-192.png',
          tag: `wicket-${ball.seq}`,
        }
        if ('serviceWorker' in navigator) {
          void navigator.serviceWorker.ready
            .then((registration) => registration.showNotification(title, options))
            .catch(() => {
              try { new Notification(title, options) } catch { /* ignore */ }
            })
        } else {
          try { new Notification(title, options) } catch { /* ignore */ }
        }
      }
    }

    const catchUpMissedBalls = async () => {
      if (cancelled || catchingUp || !navigator.onLine) return
      catchingUp = true
      try {
        const response = await fetch(`/api/matches/demo/balls?since=${lastSeq.current}&limit=100`, { cache: 'no-store' })
        if (!response.ok) return
        const data = await readJsonResponse<{ balls?: Ball[] }>(response)
        const missed = data?.balls ?? []
        if (!cancelled && missed.length > 0) {
          lastActivityAt = Date.now()
          const latestMissed = missed.at(-1)!
          if (latestMissed.seq > lastSeq.current) lastSeq.current = latestMissed.seq
          setBalls((current) => mergeBalls(current, missed))
          scheduleRefresh()
        }
      } catch {
        // Watchdog will retry on next tick or reconnect.
      } finally {
        catchingUp = false
      }
    }

    const loadHistory = async () => {
      const matchResponse = await fetch('/api/matches/demo', { cache: 'no-store' })
      if (!matchResponse.ok) throw new Error('Unable to load current match sequence')
      const matchData = await matchResponse.json()
      const since = Math.max(0, Number(matchData.lastSeq) - 100)
      const response = await fetch(`/api/matches/demo/balls?since=${since}&limit=100`, { cache: 'no-store' })
      if (!response.ok) throw new Error('Unable to load ball-by-ball history')
      const data = await response.json()
      if (!cancelled && data.balls?.length) {
        const history = data.balls as Ball[]
        setBalls((current) => mergeBalls(current, history))
        lastSeq.current = Math.max(lastSeq.current, history.at(-1)!.seq)
      }
    }

    const connect = () => {
      if (cancelled) return
      if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
        return
      }
      setStatus(lastSeq.current ? 'reconnecting' : 'connecting')
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const currentSocket = new WebSocket(`${protocol}//${window.location.host}/ws?matchId=demo&since=${lastSeq.current}`)
      socket = currentSocket
      currentSocket.onopen = () => {
        if (cancelled || socket !== currentSocket) return
        reconnectAttempts = 0
        lastActivityAt = Date.now()
        setStatus('live')
      }
      currentSocket.onmessage = (event) => {
        if (cancelled || socket !== currentSocket) return
        lastActivityAt = Date.now()
        let message:
          | Ball
          | (ChatMessage & { type: 'chat' })
          | { type: 'leaderboard'; leaderboard: LeaderboardEntry[] }
          | { type: 'commentary'; seq: number; commentary: string }
          | { type: 'inningsSummary'; summary: InningsSummary }
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }
        if (message.type === 'ball' && message.seq && message.seq > lastSeq.current) {
          const ball = message as Ball
          const isGap = lastSeq.current > 0 && ball.seq > lastSeq.current + 1
          lastSeq.current = ball.seq
          const incomingBall: Ball = ball.commentary ? ball : { ...ball, commentaryPending: true }
          setBalls((current) => mergeBalls(current, [incomingBall]))
          if (isGap) void catchUpMissedBalls()
          handleLiveBallEffects(ball)
          scheduleRefresh()
        } else if (message.type === 'chat' && message.id && message.userName) {
          const chat = message as ChatMessage & { type: 'chat' }
          setChatMessages((current) => current.some((item) => item.id === chat.id)
            ? current
            : [...current, chat].slice(-50))
        } else if (message.type === 'leaderboard' && message.leaderboard) {
          setLeaderboard(message.leaderboard)
        } else if (message.type === 'commentary' && message.seq && message.commentary) {
          setBalls((current) => current.map((ball) =>
            ball.seq === message.seq ? { ...ball, commentary: message.commentary, commentaryPending: false } : ball))
        } else if (message.type === 'inningsSummary' && message.summary) {
          setInningsSummaries((current) => [
            message.summary,
            ...current.filter((summary) => summary.innings !== message.summary.innings),
          ].slice(0, 5))
        }
      }
      currentSocket.onclose = () => {
        if (cancelled || socket !== currentSocket) return
        socket = null
        setStatus('reconnecting')
        window.clearTimeout(reconnectTimer)
        reconnectTimer = window.setTimeout(connect, nextReconnectDelay())
      }
      currentSocket.onerror = () => currentSocket.close()
    }

    const forceReconnect = () => {
      if (cancelled || !navigator.onLine) return
      const stale = socket
      socket = null
      stale?.close()
      window.clearTimeout(reconnectTimer)
      reconnectAttempts = 0
      void catchUpMissedBalls().finally(() => {
        if (!cancelled) connect()
      })
    }

    const onVisibilityOrOnline = () => {
      if (cancelled || document.hidden || !navigator.onLine) return
      const idleMs = Date.now() - lastActivityAt
      if (!socket || socket.readyState !== WebSocket.OPEN || idleMs > 6000) {
        forceReconnect()
      } else {
        void catchUpMissedBalls()
      }
    }

    const bootstrap = () => {
      void Promise.all([loadMatch(), loadScorecard(), loadHistory(), loadChat(), loadLeaderboard(), loadInningsSummaries()])
        .then(() => {
          if (cancelled) return
          setError('')
          lastActivityAt = Date.now()
          connect()
        })
        .catch((caught: unknown) => {
          if (cancelled) return
          setError(caught instanceof Error ? caught.message : 'Unable to connect')
          setStatus('reconnecting')
          window.clearTimeout(reconnectTimer)
          reconnectTimer = window.setTimeout(bootstrap, nextReconnectDelay())
        })
    }
    bootstrap()

    // Stall watchdog: detects silent/half-open proxy WebSockets and catches up missed balls.
    watchdogTimer = window.setInterval(() => {
      if (cancelled || document.hidden || !navigator.onLine) return
      const idleMs = Date.now() - lastActivityAt
      if (idleMs > 6000) void catchUpMissedBalls()
      if (idleMs > 12_000) forceReconnect()
    }, 4000)

    document.addEventListener('visibilitychange', onVisibilityOrOnline)
    window.addEventListener('online', onVisibilityOrOnline)

    return () => {
      cancelled = true
      if (reconnectTimer) window.clearTimeout(reconnectTimer)
      if (watchdogTimer) window.clearInterval(watchdogTimer)
      window.clearTimeout(refreshTimer)
      window.clearTimeout(eventTimer.current)
      document.removeEventListener('visibilitychange', onVisibilityOrOnline)
      window.removeEventListener('online', onVisibilityOrOnline)
      const current = socket
      socket = null
      current?.close()
    }
  }, [loadChat, loadInningsSummaries, loadLeaderboard, loadMatch, loadScorecard])

  useEffect(() => {
    if (!token) return
    let cancelled = false
    void fetch('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })
      .then(async (response) => {
        if (!response.ok) throw new Error('Session expired. Please sign in again.')
        const data = await readJsonResponse<{ user: AuthUser }>(response)
        if (!data?.user) throw new Error('Unable to verify your session')
        if (!cancelled) {
          setUser(data.user)
          setAuthError('')
        }
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        setToken('')
        setUser(null)
        setPredictionStatus(null)
        window.localStorage.removeItem('krikbuzz-token')
        setAuthError(caught instanceof Error ? caught.message : 'Unable to verify your session')
      })
    return () => {
      cancelled = true
    }
  }, [token])

  useEffect(() => {
    if (!token) return
    void fetch('/api/matches/demo/predictions', { headers: { Authorization: `Bearer ${token}` } })
      .then(async (response) => {
        if (!response.ok) throw new Error('Unable to load your prediction')
        const data = await response.json() as PredictionStatus
        setPredictionStatus(data)
        const key = `${data.target.innings}:${data.target.over}`
        setSelectedBucket((current) => key === predictionKey.current
          ? current
          : data.prediction?.bucket ?? null)
        predictionKey.current = key
      })
      .catch((caught: unknown) => setEngagementError(caught instanceof Error ? caught.message : 'Unable to load prediction'))
  }, [token, innings])

  const submitAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setAuthError('')
    setEngagementBusy(true)
    try {
      const body = authMode === 'signup'
        ? { email: authEmail, password: authPassword, name: authName }
        : { email: authEmail, password: authPassword }
      const response = await fetch(`/api/auth/${authMode === 'signup' ? 'signup' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await readJsonResponse<{ token?: string; user?: AuthUser; error?: string }>(response)
      if (!response.ok || !data?.token || !data.user) throw new Error(data?.error ?? 'Unable to sign in')
      window.localStorage.setItem('krikbuzz-token', data.token)
      setUser(data.user)
      setToken(data.token)
      setAuthPassword('')
    } catch (caught) {
      setAuthError(caught instanceof Error ? caught.message : 'Unable to sign in')
    } finally {
      setEngagementBusy(false)
    }
  }

  const submitPrediction = async () => {
    if (!token || !predictionStatus || !selectedBucket || predictionStatus.prediction) return
    setEngagementBusy(true)
    setEngagementError('')
    try {
      const response = await fetch('/api/matches/demo/predictions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...predictionStatus.target, bucket: selectedBucket }),
      })
      const data = await readJsonResponse<{ prediction?: Prediction; error?: string }>(response)
      if (!response.ok || !data?.prediction) throw new Error(data?.error ?? 'Unable to submit prediction')
      setPredictionStatus((current) => current ? { ...current, prediction: data.prediction! } : current)
    } catch (caught) {
      setEngagementError(caught instanceof Error ? caught.message : 'Unable to submit prediction')
    } finally {
      setEngagementBusy(false)
    }
  }

  const submitChat = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!token || !chatText.trim()) return
    setEngagementBusy(true)
    setEngagementError('')
    try {
      const response = await fetch('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: chatText }),
      })
      const data = await readJsonResponse<{ message?: ChatMessage; error?: string }>(response)
      if (!response.ok || !data?.message) throw new Error(data?.error ?? 'Unable to send message')
      setChatMessages((current) => current.some((item) => item.id === data.message!.id)
        ? current
        : [...current, data.message!].slice(-50))
      setChatText('')
    } catch (caught) {
      setEngagementError(caught instanceof Error ? caught.message : 'Unable to send message')
    } finally {
      setEngagementBusy(false)
    }
  }

  const runAsk = useCallback(async (rawQuestion: string) => {
    const question = rawQuestion.trim()
    if (!question || askBusy) return
    setAskBusy(true)
    setAskError('')
    setAskAnswer('')
    try {
      const response = await fetch('/api/matches/demo/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      })
      const data = await readJsonResponse<{ answer?: string; error?: string }>(response)
      if (!response.ok || !data?.answer) throw new Error(data?.error ?? 'Unable to answer that question')
      setAskAnswer(data.answer)
    } catch (caught) {
      setAskError(caught instanceof Error ? caught.message : 'Unable to ask about the match')
    } finally {
      setAskBusy(false)
    }
  }, [askBusy])

  const submitAsk = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    await runAsk(askQuestion)
  }

  const toggleVoiceAsk = () => {
    if (listening) {
      recognitionRef.current?.stop()
      setListening(false)
      return
    }
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) {
      setAskError('Voice input is not supported in this browser. Try Chrome or Edge.')
      return
    }
    setAskError('')
    const recognition = new Ctor()
    recognition.lang = 'en-IN'
    recognition.continuous = false
    recognition.interimResults = true
    let finalTranscript = ''
    recognition.onresult = (event) => {
      let combined = ''
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i]
        combined += result[0].transcript
        if (result.isFinal) finalTranscript += result[0].transcript
      }
      setAskQuestion(combined.trim().slice(0, 300))
    }
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed') setAskError('Microphone permission denied.')
      else if (event.error === 'no-speech') setAskError('No speech detected. Try speaking again.')
      else if (event.error !== 'aborted') setAskError('Voice input failed. Please type your question.')
      setListening(false)
    }
    recognition.onend = () => {
      setListening(false)
      recognitionRef.current = null
      const spoken = finalTranscript.trim().slice(0, 300)
      if (spoken) void runAsk(spoken)
    }
    recognitionRef.current = recognition
    try {
      recognition.start()
      setListening(true)
    } catch {
      setAskError('Unable to start microphone input.')
      setListening(false)
    }
  }

  const toggleWicketAlerts = async () => {
    if (!notificationsSupported) return
    setAlertsNotice('')
    if (alertsEnabled) {
      setAlertsEnabled(false)
      window.localStorage.setItem(ALERTS_STORAGE_KEY, 'false')
      return
    }
    if (Notification.permission === 'denied') {
      setAlertsNotice('Notifications are blocked in your browser settings.')
      return
    }
    const permission = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission()
    if (permission === 'granted') {
      setAlertsEnabled(true)
      window.localStorage.setItem(ALERTS_STORAGE_KEY, 'true')
      setAlertsNotice('Wicket alerts enabled.')
    } else {
      setAlertsEnabled(false)
      window.localStorage.setItem(ALERTS_STORAGE_KEY, 'false')
      setAlertsNotice('Wicket alerts were not enabled.')
    }
  }

  const triggerInstall = async () => {
    if (!installPrompt) return
    await installPrompt.prompt()
    const choice = await installPrompt.userChoice
    if (choice.outcome === 'accepted') setInstallPrompt(null)
  }

  const signOut = () => {
    window.localStorage.removeItem('krikbuzz-token')
    setToken('')
    setUser(null)
    setPredictionStatus(null)
  }

  const authForm = (
    <form className="auth-form" onSubmit={submitAuth}>
      <h3>{authMode === 'signup' ? 'Create a fan account' : 'Sign in to participate'}</h3>
      {authMode === 'signup' && (
        <label>
          Name
          <input autoComplete="name" value={authName} onChange={(event) => setAuthName(event.target.value)} required maxLength={100} />
        </label>
      )}
      <label>
        Email
        <input type="email" autoComplete="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} required />
      </label>
      <label>
        Password
        <input type="password" autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} required minLength={authMode === 'signup' ? 6 : 1} />
      </label>
      {authError && <p className="inline-error" role="alert">{authError}</p>}
      <button className="primary-button" disabled={engagementBusy} type="submit">
        {engagementBusy ? 'Please wait…' : authMode === 'signup' ? 'Create account' : 'Sign in'}
      </button>
      <button className="text-button" type="button" onClick={() => {
        setAuthMode((mode) => mode === 'signup' ? 'login' : 'signup')
        setAuthError('')
      }}>
        {authMode === 'signup' ? 'Already registered? Sign in' : 'New fan? Create an account'}
      </button>
    </form>
  )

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
        <span className={`connection ${isOffline ? 'offline' : status}`} role="status" aria-live="polite">
          <i aria-hidden="true" />
          {isOffline ? 'Offline' : status === 'live' ? 'Live updates' : status === 'reconnecting' ? 'Reconnecting' : 'Connecting'}
        </span>
        {notificationsSupported && (
          <button
            className={`icon-pill ${alertsEnabled ? 'active' : ''}`}
            type="button"
            aria-pressed={alertsEnabled}
            onClick={() => void toggleWicketAlerts()}
            title={alertsEnabled ? 'Disable wicket notifications' : 'Enable wicket notifications'}
          >
            {alertsEnabled ? 'Alerts on' : 'Wicket alerts'}
          </button>
        )}
        {installPrompt && (
          <button className="icon-pill install-pill" type="button" onClick={() => void triggerInstall()}>
            Install
          </button>
        )}
        {user && (
          <button className="account-button" type="button" onClick={signOut} title="Sign out">
            {user.name} · Sign out
          </button>
        )}
      </header>
      {alertsNotice && <p className="header-notice" role="status">{alertsNotice}</p>}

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

        <div className="scoreboard-stage">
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
          <EventOverlay event={matchEvent} />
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
            ['predictions', 'Predictions'],
            ['chat', 'Fan chat'],
            ['ask', 'Ask match'],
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

        {isOffline && (
          <p className="offline-banner" role="status">
            Offline mode — showing the last saved scorecard. Live updates resume automatically when you reconnect.
          </p>
        )}
        {error && !isOffline && <p className="error" role="alert">{error}</p>}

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
                  {latestBall && <span>{formatBallLabel(latestBall)}</span>}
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

              <section className="innings-highlights" aria-label="AI innings highlights" aria-live="polite">
                <div className="section-title">
                  <h2>Innings highlights</h2>
                  {inningsSummaries[0] && <span>Innings {inningsSummaries[0].innings}</span>}
                </div>
                {inningsSummaries[0] ? (
                  <>
                    <p className="highlights-score">
                      {inningsSummaries[0].teamName} · {inningsSummaries[0].runs}/{inningsSummaries[0].wickets} ({inningsSummaries[0].overs} ov)
                    </p>
                    <ol>
                      {inningsSummaries[0].highlights.map((highlight, index) => <li key={`${inningsSummaries[0].innings}-${index}`}>{highlight}</li>)}
                    </ol>
                  </>
                ) : <p className="empty-state">Three highlights will appear when an innings ends.</p>}
              </section>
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
                        <b>{formatBallLabel(ball)} · {formatDelivery(ball)}</b>
                        <p>{ball.batter} facing {ball.bowler}</p>
                        {ball.commentary && <p>{ball.commentary}</p>}
                        {!ball.commentary && ball.commentaryPending && <p>Generating commentary…</p>}
                      </div>
                      <small>#{ball.seq}</small>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {tab === 'predictions' && (
            <div className="engagement-view">
              {!user ? authForm : (
                <>
                  <div className="section-title">
                    <div>
                      <h2>Predict the next over</h2>
                      {predictionStatus && (
                        <p className="panel-subtitle">
                          Innings {predictionStatus.target.innings} · Over {predictionStatus.target.over}
                        </p>
                      )}
                    </div>
                    <span>10 / 3 / 0 points</span>
                  </div>
                  {predictionStatus?.prediction ? (
                    <div className="submitted-prediction">
                      Your pick: <b>{predictionStatus.prediction.bucket} runs</b>
                      {predictionStatus.prediction.points !== null && <span> · {predictionStatus.prediction.points} points</span>}
                    </div>
                  ) : (
                    <>
                      <div className="bucket-options" role="group" aria-label="Predicted runs">
                        {(['0-5', '6-10', '11+'] as const).map((bucket) => (
                          <button
                            key={bucket}
                            className={selectedBucket === bucket ? 'selected' : ''}
                            type="button"
                            aria-pressed={selectedBucket === bucket}
                            onClick={() => setSelectedBucket(bucket)}
                          >
                            {bucket}
                          </button>
                        ))}
                      </div>
                      <button className="primary-button" disabled={!selectedBucket || engagementBusy || !predictionStatus} type="button" onClick={() => void submitPrediction()}>
                        {engagementBusy ? 'Submitting…' : 'Submit prediction'}
                      </button>
                    </>
                  )}
                  {engagementError && <p className="inline-error" role="alert">{engagementError}</p>}
                  <section className="leaderboard">
                    <div className="section-title"><h2>Leaderboard</h2><span>Top fans</span></div>
                    {leaderboard.length ? (
                      <ol>
                        {leaderboard.map((entry, index) => (
                          <li key={entry.userId}>
                            <span className="rank">{index + 1}</span>
                            <b>{entry.name}{entry.userId === user.id ? ' (you)' : ''}</b>
                            <span>{entry.predictions} scored</span>
                            <strong>{entry.points} pts</strong>
                          </li>
                        ))}
                      </ol>
                    ) : <p className="empty-state">Leaderboard points appear after an over is completed.</p>}
                  </section>
                </>
              )}
            </div>
          )}

          {tab === 'chat' && (
            <div className="engagement-view chat-view">
              <div className="section-title">
                <div><h2>Fan chat</h2><p className="panel-subtitle">Keep it friendly. Messages are moderated.</p></div>
              </div>
              <ol className="chat-list" aria-live="polite">
                {chatMessages.length ? chatMessages.map((message) => (
                  <li key={message.id}>
                    <span className="chat-avatar">{initials(message.userName)}</span>
                    <div><b>{message.userName}</b><p>{message.text}</p></div>
                    <time dateTime={message.ts}>{new Date(message.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                  </li>
                )) : <li className="empty-state">No messages yet. Start the conversation.</li>}
              </ol>
              {user ? (
                <form className="chat-form" onSubmit={submitChat}>
                  <label className="visually-hidden" htmlFor="chat-message">Write a chat message</label>
                  <input id="chat-message" value={chatText} onChange={(event) => setChatText(event.target.value)} maxLength={500} placeholder="Say something about the match…" />
                  <button className="primary-button" type="submit" disabled={!chatText.trim() || engagementBusy}>
                    {engagementBusy ? 'Sending…' : 'Send'}
                  </button>
                  <small>{chatText.length}/500 · 5 messages per 10 seconds</small>
                </form>
              ) : authForm}
              {engagementError && <p className="inline-error" role="alert">{engagementError}</p>}
            </div>
          )}

          {tab === 'ask' && (
            <div className="engagement-view ask-view">
              <div className="section-title">
                <div>
                  <h2>Ask the match</h2>
                  <p className="panel-subtitle">Answers use the stored scorecard. Unsupported questions are declined.</p>
                </div>
              </div>
              <form className="ask-form" onSubmit={submitAsk}>
                <label htmlFor="match-question">Your question</label>
                <textarea
                  id="match-question"
                  value={askQuestion}
                  onChange={(event) => setAskQuestion(event.target.value)}
                  maxLength={300}
                  placeholder="Who is the top scorer?"
                  rows={3}
                />
                <div className="ask-actions">
                  <button className="primary-button" type="submit" disabled={!askQuestion.trim() || askBusy}>
                    {askBusy ? 'Checking scorecard…' : 'Ask'}
                  </button>
                  <button
                    className={`voice-button ${listening ? 'listening' : ''}`}
                    type="button"
                    aria-pressed={listening}
                    aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
                    disabled={!speechSupported || askBusy}
                    onClick={toggleVoiceAsk}
                    title={speechSupported ? 'Speak your question' : 'Voice input not supported in this browser'}
                  >
                    <i aria-hidden="true" />
                    {listening ? 'Listening…' : 'Speak'}
                  </button>
                </div>
                <small>{askQuestion.length}/300 · Try asking for the score, who is batting/bowling, top scorer, top bowler, run rate, or wickets.</small>
              </form>
              {askAnswer && <p className="ask-answer" role="status">{askAnswer}</p>}
              {askError && <p className="inline-error" role="alert">{askError}</p>}
            </div>
          )}
        </div>
      </section>
      <footer>Live scores powered by the Krikbuzz demo simulator</footer>
    </main>
  )
}

export default App
