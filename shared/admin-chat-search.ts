export interface AdminChatFilter {
  query: string;
  mode: 'text' | 'meaning';
  project: string;
  role: '' | 'user' | 'assistant';
  since: string;
  until: string;
}
export interface AdminQuote {
  id: string;
  chatId: string;
  title: string;
  project: string;
  role: 'user' | 'assistant';
  date: string;
  excerpt: string;
}
export interface AdminSearchPage {
  hits: AdminQuote[];
  themes: { label: string; ids: string[] }[];
  scanned: number;
  scannedChats: string[];
  next: number | null;
  through: number;
}
export interface AdminSearchInput extends AdminChatFilter {
  chatIds?: string[];
  after?: number;
  through?: number;
  question?: string;
  model?: string;
  labels?: string[];
}
