import type { OutputPolicy } from './library.js';

export interface PreviewChoice { id: string; name: string; reason?: string }
export type PreviewSettings = 'roles' | 'fastkore' | 'server' | 'library' | 'profiles' | 'projectAgents' | 'projectRoles';
export interface PreviewTool { name: string; reason?: string; note?: string; settings?: PreviewSettings }
export interface PreviewFolder {
  id: string; name: string; reasons: string[]; outputPolicy?: OutputPolicy;
  files: number; indexed: number; assignedFiles?: number; publicLinks?: boolean; publicLinkReason?: string;
}
export interface AccessPreview {
  identities: PreviewChoice[]; identityId: string; roles: string[]; observedAt?: string; live: boolean;
  projects: PreviewChoice[]; projectId?: string; agents: PreviewChoice[]; agentId?: string;
  projectReason?: string; runReason?: string; model?: string; folders: PreviewFolder[]; tools: PreviewTool[];
}
export interface PreviewSelection { identity?: string; project?: string; agent?: string }
