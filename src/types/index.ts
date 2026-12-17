export type Role = 'sender' | 'runner' | 'admin'

export type OrderType = 'express' | 'print' | 'medicine' | 'procedure' | 'queue'

export type OrderStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'PICKED'
  | 'DELIVERING'
  | 'DELIVERED'
  | 'CONFIRMING'
  | 'COMPLETED'
  | 'ABNORMAL'

export type AbnormalKind = 'timeout' | 'no_show' | 'damaged' | 'lost' | 'disputed'

export type Severity = 'blocker' | 'major' | 'minor' | 'info'

export type ClockMode = 'day' | 'night'

export interface TimelineItem {
  id: string
  at: number
  title: string
  detail?: string
  actor: string
  tone?: 'normal' | 'warn' | 'danger' | 'success'
}

export interface EvidenceItem {
  id: string
  label: string
  note: string
  tint: number
  at: number
}

export interface Rating {
  stars: number
  tags: string[]
  comment: string
  at: number
  flagged?: boolean
}

export interface Dispute {
  id: string
  orderId: string
  orderNo: string
  kind: AbnormalKind
  claim: string
  claimedBy: Role
  status: 'open' | 'resolved'
  fault?: 'runner' | 'sender' | 'both' | 'none'
  creditDelta: number
  compensation: number
  resolution?: string
  createdAt: number
  resolvedAt?: number
}

export interface Order {
  id: string
  no: string
  type: OrderType
  title: string
  desc: string
  fromWhere: string
  address: string
  senderName: string
  runnerId?: string
  runnerName?: string
  bounty: number
  createdAt: number
  deadlineAt: number
  acceptedAt?: number
  pickedAt?: number
  deliveredAt?: number
  completedAt?: number
  status: OrderStatus
  abnormalKind?: AbnormalKind
  evidence: EvidenceItem[]
  timeline: TimelineItem[]
  rating?: Rating
  disputeId?: string
  needPhoto: boolean
  redlineFlags: string[]
  source: 'seed' | 'scenario' | 'user'
  cancellation?: {
    by: Role
    reason: string
    fee: number
  }
  lateMinutes?: number
}

export interface RunnerProfile {
  id: string
  name: string
  college: string
  credit: number
  done: number
  onTimeRate: number
  complaints: number
  frozen: boolean
  avatarTint: number
}

export interface ProblemEntry {
  id: string
  at: number
  scene: string
  severity: Severity
  text: string
  role: string
  orderNo?: string
}

export interface ScenarioStep {
  label: string
  expect: string
}

export interface ScenarioDef {
  key: string
  title: string
  tag: string
  desc: string
  finding: string
  steps: ScenarioStep[]
  apply: (draft: AppState, stepIndex: number) => void
}

export interface ScenarioRuntime {
  key: string
  cursor: number
  running: boolean
}

export interface ToastState {
  id: string
  text: string
  tone: 'normal' | 'success' | 'danger'
}

export interface AppState {
  version: number
  role: Role
  clockMode: ClockMode
  senderName: string
  currentRunnerId: string
  orders: Order[]
  runners: RunnerProfile[]
  disputes: Dispute[]
  problems: ProblemEntry[]
  scenario: ScenarioRuntime | null
  toast: ToastState | null
}
