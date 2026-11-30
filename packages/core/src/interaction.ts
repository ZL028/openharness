export interface PlanReview {
  approved: boolean
  feedback?: string
}

export interface UserQuestion {
  question: string
  /** Suggested answers; the user may always answer freely. */
  options?: string[]
}

/**
 * Human-facing capabilities a UI provides to the agent. Implementations may
 * throw or reject on cancellation; callers treat that as "no answer".
 */
export interface Interaction {
  reviewPlan(plan: string, signal: AbortSignal): Promise<PlanReview>
  askQuestions(questions: UserQuestion[], signal: AbortSignal): Promise<string[]>
}
