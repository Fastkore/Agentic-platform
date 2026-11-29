import type { ChatView } from './types.js';

export const reviewIntervals = [0, 15, 60, 360, 1440] as const;
export const reviewDays = [1, 7, 30] as const;
export const reviewDecisions = {
  new: 'Требует разбора',
  normal: 'Штатная задача',
  clarify: 'Нужно уточнение',
  confirmed: 'Подтверждено нарушение'
} as const;
export type ReviewDecision = keyof typeof reviewDecisions;
export interface ReviewSettings {
  instruction: string;
  intervalMinutes: number;
  revision: number;
  ruleVersion: number;
}
export interface ReviewStatus {
  running: boolean;
  processed: number;
  failed: number;
  lastAt?: number;
  nextAt?: number;
  error?: string;
}
export interface ReviewEntry {
  id: string;
  chatId: string;
  projectId: string;
  title: string;
  project: string;
  authorId: string;
  author: string;
  createdAt: string;
  reason: string;
  category: string;
  ruleVersion: number;
  decision: ReviewDecision;
  reviewer?: string;
}
export interface ReviewEmployee {
  id: string;
  name: string;
  checked: number;
  flagged: number;
  pending: number;
  confirmed: number;
  normal: number;
}
export interface ReviewReport {
  settings: ReviewSettings;
  status: ReviewStatus;
  employees: ReviewEmployee[];
  entries: ReviewEntry[];
  total: number;
}
export interface ReviewDialogue {
  chat: ChatView;
  projectId: string;
  project: string;
  targetId: string;
  ruleVersion: number;
  instruction?: string;
  outcome?: { status: string; files: number; cliCalls?: number; mcpCalls?: number };
}
