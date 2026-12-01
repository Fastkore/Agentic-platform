export interface ConversationTopic {
  title: string;
  summary: string;
  status: 'confirmed' | 'proposed' | 'open';
  nextStep: string;
  messageId: string;
  contextIds: string[];
}

export interface ConversationHit {
  projectId: string;
  chatId: string;
  messageId: string;
  title: string;
  occurredAt: string;
  excerpt: string;
  role: 'user' | 'assistant';
  contextIds: string[];
  context: string[];
  topic?: ConversationTopic;
}

export interface ConversationReference {
  chatId: string;
  messageId: string;
  contextIds?: string[];
  query?: string;
}
export interface ConversationEvidence {
  refs: ConversationReference[];
  answer?: string;
  fingerprint?: string;
}
