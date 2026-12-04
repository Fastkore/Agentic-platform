import './webview-compat';
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ExternalProvider } from '../shared/library';
import { Archive, ArrowUp, BarChart3, Bot, Box, Camera, Check, ChevronDown, ChevronRight, ClipboardList, Copy, Database, Download, EllipsisVertical, Eraser, FileText, Folder, History, Link2, LoaderCircle, LockKeyhole, LogOut, Menu, Moon, Network, PanelLeftClose, PanelLeftOpen, Pencil, Pin, Plus, RefreshCw, Save, Search, Settings2, ShieldCheck, Square, SquarePen, Sun, Terminal, Trash2, Users, X } from 'lucide-react';
import { assistantAvatarSrc, assistantName, assistantProjectId, maxProjectInstructions, interfaceScales, sharedChatWaitMessage, unassignedChatsLabel, type AgentSummary, type Attachment, type Chat, type ChatView, type ChatSummary, type CodexLimits, type FastkoreAuthentication, type FastkoreNavigationTarget, type FileStorageStatus, type InterfaceScale, type ModelCatalog, type ProjectSummary, type ProjectInstructionField, type RelatedChatSummary, type Run, type Settings, type Status, type UnassignedChatSummary, type User } from '../shared/types';
import './style.css';
import './workspace.css';
import './phone.css';
import { usePhoneLayout } from './phone-layout';
import { ChatFileDrop } from './ChatFileDrop';
import { ChatFilesDialog } from './ChatFilesDialog';
import { ExecutionConcurrencySettings } from './ExecutionConcurrencySettings';
import { ServerSettingsTabs } from './SettingsTabs';
import { SettingsSpinner } from './SettingsSpinner';
import { ChatArchiveDialog } from './ChatArchiveDialog';
import { ChatVisuals } from './ChatVisuals';
import { shortUserName } from './user-name';
import { chatTooltip, dateTooltip, shortDate } from './chat-date';
import { ChatMarkdown } from './ChatMarkdown';
import { androidChannel, hostRequestId, openFastkoreBrowser, openFastkoreTarget, parseHostScreenshotCapability, parseHostScreenshotResult, parseHostTheme, webViewHost, type Theme } from './fastkore';
import { Settings as SettingsIcon } from 'lucide-react';
import { Select, type SelectHandle } from './Select';
import { ExecutionAccountsPanel } from './ExecutionAccountsPanel';
import { executionConnected, hasAdjustableEffort, providerForModel } from '../shared/execution-accounts';
import { SidebarResizeHandle } from './SidebarResizeHandle';
import { ComposerInput } from './ComposerInput';
import { ChatAccessPopover } from './ChatAccessPopover';
import { ChatModelControls, reasoningOptions } from './ChatModelControls';
import { forgetResume, saveResume, takeResume, type ChatResume } from './fastkoreResume';
import { runToolLabel } from './run-tool-label';
import { WorkspaceDialog } from './WorkspaceDialog';
import type { MatrixTarget } from './AccessPreviewDialog';
import { ProjectSettingsDialog } from './ProjectSpecialistsDialog';
import { ProjectInstructions, projectInstructionsHint } from './ProjectInstructions';
import { ProjectSettingsCard } from './ProjectSettingsCard';
import { VoiceDictation } from './VoiceDictation';
import { DictationModelSettings } from './DictationModelSettings';
import { PersonalInstructionsPanel } from './PersonalInstructionsPanel';
import { DEFAULT_AGENT_INSTRUCTIONS } from '../shared/agent-instructions';
import { concreteModel, groupModelOptions, isAutomaticModel, modelEffort } from '../shared/model-selection';
import { canReadChatAttachment, previewModelFormat, type PreviewModelFormat } from '../shared/chat-attachments';
import { fastkoreChatContextKey, fastkoreChatTitle, fastkoreContextProblem, isFastkoreContextMessage, isFastkoreTileList, parseFastkoreContext, type FastkoreContext } from '../shared/fastkore-context';
import { formatFilterNode, type FastkoreFilterDisplay } from '../shared/fastkore-filter-display';

const AccountPanel = lazy(() => import('./AccessPanel').then(module => ({ default: module.AccountPanel })));
const TeamPanel = lazy(() => import('./AccessPanel').then(module => ({ default: module.TeamPanel })));
const AdminChatSearch = lazy(() => import('./AdminChatSearch'));
const AuditPanel = lazy(() => import('./AuditPanel').then(module => ({ default: module.AuditPanel })));
const ErpRolesPanel = lazy(() => import('./ErpRolesPanel').then(module => ({ default: module.ErpRolesPanel })));
const SpecialistsPanel = lazy(() => import('./SpecialistsPanel').then(module => ({ default: module.SpecialistsPanel })));
const UsagePanel = lazy(() => import('./UsagePanel').then(module => ({ default: module.UsagePanel })));
const FastkorePanel = lazy(() => import('./FastkorePanel').then(module => ({ default: module.FastkorePanel })));
const KnowledgePanel = lazy(() => import('./KnowledgePanel').then(module => ({ default: module.KnowledgePanel })));
const ChatModelPreview = lazy(() => import('./ChatModelPreview').then(module => ({ default: module.ChatModelPreview })));
const LibraryPanel = lazy(() => import('./LibraryPanel').then(module => ({ default: module.LibraryPanel })));
const AssistantSettingsPanel = lazy(() => import('./AssistantSettingsPanel').then(module => ({ default: module.AssistantSettingsPanel })));

let settingsPreloaded = false;
function preloadSettingsPanels() {
  if (settingsPreloaded) return;
  settingsPreloaded = true;
  void Promise.allSettled([
    import('./AccessPanel'),
    import('./AuditPanel'),
    import('./ErpRolesPanel'),
    import('./SpecialistsPanel'),
    import('./UsagePanel'),
    import('./FastkorePanel'),
    import('./KnowledgePanel'),
    import('./LibraryPanel'),
    import('./ProjectLibraryDialog'),
    import('./AssistantSettingsPanel'),
  ]);
}

let accessKey = sessionStorage.getItem('bridge-key') ?? '';
const agentsUrl = (projectId: string) => projectId && projectId !== assistantProjectId ? '/api/projects/' + encodeURIComponent(projectId) + '/agents' : '/api/agents';
const chatApiBase = (projectId: string, chatId?: string) => projectId === assistantProjectId
  ? (chatId ? '/api/assistant/chats/' + encodeURIComponent(chatId) : '/api/assistant/chats')
  : (chatId ? '/api/projects/' + encodeURIComponent(projectId) + '/chats/' + encodeURIComponent(chatId) : '/api/projects/' + encodeURIComponent(projectId) + '/chats');
const unassignedChatsUrl = '/api/chats/without-project';
const unassignedGroupId = 'without-project';
async function loadSourceChat(hit: Pick<ConversationHit,'chatId'|'messageId'|'projectId'>, signal: AbortSignal) {
  const source = await api<ConversationHit>('/api/conversations/' + encodeURIComponent(hit.chatId) + '/messages/' + encodeURIComponent(hit.messageId), {signal});
  const chat = await api<ChatView>(chatApiBase(source.projectId,source.chatId), {signal});
  if (!chat.messages.some(m => m.id === hit.messageId && m.status === 'complete')) throw new Error('Реплика больше недоступна.');
  return chat;
}
const settingsSections = {
  team: { label: 'Команда', icon: Users },
  projects: { label: 'Проекты', icon: Folder },
  personal: { label: 'Мои инструкции', icon: FileText },
  employeeInstructions: { label: 'Инструкции сотрудников', icon: FileText },
  roles: { label: 'Роли', icon: ShieldCheck },
  profiles: { label: 'Агенты', icon: Bot },
  assistant: { label: assistantName, icon: Bot },
  library: { label: 'Библиотеки', icon: Database },
  agent: { label: 'Общие инструкции', icon: FileText },
  knowledgeFastkore: { label: 'Справка по Fastkore', icon: FileText },
  knowledgeCompany: { label: 'База знаний о компании', icon: Folder },
  chatSearch: { label: 'Поиск по чатам', icon: Search },
  audit: { label: 'Журнал доступа', icon: ClipboardList },
  usage: { label: 'Использование', icon: BarChart3 },
  fastkore: { label: 'Вход из Fastkore', icon: Link2 },
  server: { label: 'Сервер и AI', icon: Network },
  account: { label: 'Учётная запись', icon: LockKeyhole },
};
type SettingsSection = keyof typeof settingsSections;
let browserSession = false, csrfToken = '', sessionUserId = '', authEpoch = 0;
class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly transient = false) { super(message); }
}
const transientStatus = (status: number) => [408, 502, 503, 504].includes(status);
async function readApiJson(response: Response) {
  let value;
  try { value = await response.json(); }
  catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    if (response.ok) throw new ApiError('Сервер вернул неполный ответ.', 502, true);
  }
  if (!response.ok) {
    const temporary = transientStatus(response.status);
    const message = typeof value?.error === 'string' && value.error.trim() ? value.error : temporary ? 'Сервер временно недоступен.' : 'Не удалось выполнить запрос.';
    throw new ApiError(message, response.status, temporary);
  }
  return value;
}
async function fetchApi(url: string, init: RequestInit) {
  try { return await fetch(url, init); }
  catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError('Не удалось связаться с сервером.', 0, true);
  }
}
type JsonSnapshot<T> = { entry?: { url: string; epoch: number; etag: string; value: T } };
async function api<T>(url: string, { revalidate, ...init }: RequestInit & { revalidate?: JsonSnapshot<T> } = {}, responseType: 'json' | 'blob' = 'json'): Promise<T> {
  const epoch = authEpoch;
  const headers = new Headers(init.headers);
  if (browserSession && androidChannel() && (url === '/api/status' || url.endsWith('/messages'))) {
    let windowId = sessionStorage.getItem('fastkore-run-window');
    if (!windowId) {
      windowId = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem('fastkore-run-window', windowId);
    }
    headers.set('X-Fastkore-Window', windowId);
  }
  const cached = revalidate?.entry;
  const matching = cached?.url === url && cached.epoch === epoch ? cached : undefined;
  if (matching) headers.set('If-None-Match', matching.etag);
  if (browserSession && !['GET', 'HEAD'].includes(init.method ?? 'GET')) headers.set('X-CSRF-Token', csrfToken);
  if (!browserSession && accessKey) headers.set('Authorization', `Bearer ${accessKey}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  try {
    const response = await fetchApi(url, { ...init, headers });
    const blob = response.ok && responseType === 'blob';
    const result = response.status === 304 && matching ? matching.value : await (blob ? response.blob() : readApiJson(response));
    if (epoch !== authEpoch) throw new DOMException('Сеанс изменился.', 'AbortError');
    if (!blob && browserSession && sessionUserId && result?.user?.id && result.user.id !== sessionUserId) {
      throw new ApiError('Пользователь Fastkore изменился. Откройте помощника заново.', 401);
    }
    if (revalidate && response.ok) {
      const etag = response.headers.get('ETag');
      revalidate.entry = etag ? { url, epoch, etag, value: result as T } : undefined;
    }
    return result as T;
  } catch (error) {
    if (epoch !== authEpoch) throw new DOMException('Сеанс изменился.', 'AbortError');
    throw error;
  }
}
const post = <T,>(url: string, body: unknown = {}) => api<T>(url, { method: 'POST', body: JSON.stringify(body) });
async function downloadChatFile(url: string, name: string) {
  // Android's DownloadListener needs the authenticated HTTPS URL, not a renderer-local blob URL.
  const objectUrl = browserSession && androidChannel() ? undefined : URL.createObjectURL(await api<Blob>(url, {}, 'blob'));
  const link = document.createElement('a');
  link.href = objectUrl ?? url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
async function copy(text: string) {
  if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return; }
  // Clipboard API is unavailable on plain LAN HTTP. Keep copying usable there too.
  const area = document.createElement('textarea'); area.value = text; area.style.position = 'fixed'; area.style.opacity = '0'; document.body.append(area); area.select();
  const ok = document.execCommand('copy'); area.remove(); if (!ok) throw new Error('Выделите и скопируйте текст вручную.');
}
const requestId = () => globalThis.crypto?.randomUUID?.() ?? `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const focusControls = 'a, button, input, textarea, select, label, summary, dialog, [contenteditable], [tabindex], [role="button"], [role="option"]';
type DraftAttachment = Attachment & { previewFile?: File; local?: { file: File; preview?: string; uploaded?: { projectId: string; id: string } } };
type ScreenshotRequest = { id: string; slot: string; timer: ReturnType<typeof setTimeout> };
const maxDraftAttachments = 8;
const draftAttachmentLimit = 'К вопросу можно прикрепить до 8 файлов.';
const clipboardImageExtensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

type ImagePreview = { name: string; preview: string };

function DraftImageThumb({ name, file, sourceUrl, preview, open }: {
  name: string; file?: File; sourceUrl?: string; preview?: string; open: (image: ImagePreview) => void;
}) {
  const [loaded, setLoaded] = useState<string>();
  useEffect(() => {
    setLoaded(undefined);
    if (preview || (!file && !sourceUrl)) return;
    const controller = new AbortController();
    const reader = new FileReader();
    reader.onload = () => { if (!controller.signal.aborted && typeof reader.result === 'string') setLoaded(reader.result); };
    async function read() {
      const blob = file ?? await api<Blob>(sourceUrl!, { signal: controller.signal }, 'blob');
      const ext = name.split('.').pop()?.toLowerCase();
      const mime = Object.hasOwn(clipboardImageExtensions, blob.type) ? blob.type :
        Object.keys(clipboardImageExtensions).find(type => clipboardImageExtensions[type] === (ext === 'jpeg' ? 'jpg' : ext));
      if (mime && !controller.signal.aborted) reader.readAsDataURL(blob.slice(0, blob.size, mime));
    }
    void read().catch(() => {});
    return () => { controller.abort(); reader.abort(); };
  }, [file, sourceUrl, name, preview]);
  const src = preview ?? loaded;
  if (!src) return <FileText size={14} />;
  return <button type="button" className="draft-screenshot-thumb" title={name}
    aria-label={'Просмотреть ' + name} onClick={() => open({ name, preview: src })}><img src={src} alt="" /></button>;
}

async function uploadChatAttachment(projectId: string, file: File, chatId?: string) {
  const form = new FormData();
  form.append('file', file);
  const uploadUrl = projectId === assistantProjectId ? '/api/assistant/attachments' : `/api/projects/${projectId}/attachments`;
  const uploaded = await api<Attachment>(uploadUrl, { method: 'POST', body: form });
  if (chatId) await api(`${chatApiBase(projectId, chatId)}/files`, { method: 'POST', body: JSON.stringify({ fileId: uploaded.id }) });
  return uploaded;
}

function App() {
  const phone = usePhoneLayout();
  const [embedded] = useState(() => new URLSearchParams(location.search).get('embedded') === 'fastkore');
  const [desktopScale, setDesktopScale] = useState<InterfaceScale>(100);
  const [phoneScale, setPhoneScale] = useState<InterfaceScale>(() => {
    const saved = Number(localStorage.getItem('bridge-phone-scale'));
    return interfaceScales.find(value => value === saved) ?? 100;
  });
  const interfaceScale = phone ? phoneScale : desktopScale;
  const [scalePendingEpoch, setScalePendingEpoch] = useState<number>();
  const savingScale = scalePendingEpoch === authEpoch;
  const [browserTheme, setBrowserTheme] = useState<Theme>(() => localStorage.getItem('bridge-theme') === 'light' ? 'light' : 'dark');
  const [initialErpTheme] = useState<Theme>(() => new URLSearchParams(location.search).get('theme') === 'dark' ? 'dark' : 'light');
  const [erpTheme, setErpTheme] = useState<{ theme: Theme } | null>(null);
  const [loggedIn, setLoggedIn] = useState(false), [passwordInput, setPasswordInput] = useState(''), [loginInput, setLoginInput] = useState('');
  const [checkingSession, setCheckingSession] = useState(true), [authSource, setAuthSource] = useState<'local' | 'fastkore'>('local');
  const [erpAuth, setErpAuth] = useState<FastkoreAuthentication | null>(null);
  const currentErpContext = useRef<{ snapshot?: FastkoreContext; problem?: string; key?: string; active?: boolean }>({});
  const contextNavigation = useRef(0);
  const [contextVersion, setContextVersion] = useState(0);
  const autoOpenRelated = useRef<string | undefined>(undefined);
  const homeAutoOpenedAssistant = useRef(false);
  const pendingHomeAssistant = useRef(false);
  const preferredRelatedChat = useRef('');
  const [erpChatKey, setErpChatKey] = useState<string>();
  const [relatedChats, setRelatedChats] = useState<{ key: string; list: RelatedChatSummary[] }>();
  const [contextProblem, setContextProblem] = useState<string>();
  const [erpFilter, setErpFilter] = useState<{ display: FastkoreFilterDisplay; folder?: string }>();
  const [readySession, setReadySession] = useState<FastkoreAuthentication | null>(null);
  const resumedChat = useRef<ChatResume | undefined>(undefined);
  const renewalRequested = useRef(false);
  const lastRecoverySignal = useRef<string | undefined>(undefined);
  const rememberChat = useRef(() => {});
  const [hostSupportsScreenshot, setHostSupportsScreenshot] = useState(false);
  const [screenshotSlot, setScreenshotSlot] = useState<string>();
  const screenshotRequest = useRef<ScreenshotRequest | null>(null);
  const [user, setUser] = useState<User | null>(null), [setupRequired, setSetupRequired] = useState(false), [setupName, setSetupName] = useState('Руководитель');
  const [status, setStatus] = useState<Status | null>(null), [projects, setProjects] = useState<ProjectSummary[]>([]), [chat, setChat] = useState<ChatView | null>(null);
  const [chatLists, setChatLists] = useState<Record<string, ChatSummary[]>>({});
  const [unassignedChats, setUnassignedChats] = useState<UnassignedChatSummary[]>([]);
  const [projectsExpanded, setProjectsExpanded] = useState(() => localStorage.getItem('bridge-projects-collapsed') !== '1');
  const [assistantExpanded, setAssistantExpanded] = useState(false);
  const [draftSettings, setDraftSettings] = useState<Record<string, Partial<Pick<Chat, 'model' | 'reasoningEffort'>>>>({});
  const [attachScreenContext, setAttachScreenContext] = useState(false);
  const [openProjects, setOpenProjects] = useState<Record<string, boolean>>({});
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});
  const [projectId, setProjectId] = useState(localStorage.getItem('bridge-project') ?? ''), [chatId, setChatId] = useState(embedded ? '' : localStorage.getItem('bridge-chat') ?? '');
  const projectPicker = useRef<SelectHandle>(null);
  const [projectRequested, setProjectRequested] = useState(false);
  useEffect(() => { setProjectRequested(false); }, [projectId, chatId, contextVersion]);
  const [voicePreview, setVoicePreview] = useState<{ slot: string; text: string }>();
  const [drafts, setDrafts] = useState<Record<string, string>>({}), [files, setFiles] = useState<Record<string, DraftAttachment[]>>({});
  const [specialists, setSpecialists] = useState<Record<string, string | undefined>>({});
  const [panel, setPanel] = useState<'settings' | 'project' | 'project-settings' | 'project-instructions' | 'search' | 'archive' | 'assistant-archive' | 'related' | 'rename-chat' | 'reset-chat' | 'share-chat' | 'chat-files' | 'chat-actions' | null>(null);
  const [renameDraft, setRenameDraft] = useState<{ projectId: string; chatId: string; title: string; destinationId?: string }>();
  const [modelPreview, setModelPreview] = useState<{ name: string; url: string; format: PreviewModelFormat }>();
  const [screenshotPreview, setScreenshotPreview] = useState<ImagePreview>();
  const projectFromComposer = useRef(false);
  const [previewProjectSection, setPreviewProjectSection] = useState<'specialists' | 'roles'>();
  const [matrixTarget, setMatrixTarget] = useState<MatrixTarget>();
  const [projectActionTarget, setProjectActionTarget] = useState<ProjectSummary | null>(null);
  const [settingsProjectSearch, setSettingsProjectSearch] = useState('');
  const projectActionFromSettings = useRef(false);
  const [initialSpecialistId, setInitialSpecialistId] = useState<string>();
  const [initialAccountsProvider, setInitialAccountsProvider] = useState<ExternalProvider>();
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('team');
  const [instructionsDraft, setInstructionsDraft] = useState<string>();
  const [knowledgeDirty, setKnowledgeDirty] = useState(false);
  const [personalDirty, setPersonalDirty] = useState(false);
  const savedInstructions = status?.settings.agentInstructions ?? DEFAULT_AGENT_INSTRUCTIONS;
  const agentInstructions = instructionsDraft ?? savedInstructions;
  const openedFastkoreSettings = useRef(false);
  const [sidebarOpen, setSidebarOpen] = useState(false), [searchQuery, setSearchQuery] = useState(''), [searchLoading, setSearchLoading] = useState(false);
  const [historyResults,setHistoryResults]=useState<ConversationHit[]>([]);
  const [historyLookup,setHistoryLookup]=useState<{query:string;userId:string;contextVersion:number}>();
  const [historyPending,setHistoryPending]=useState(false);
  const [sourceTarget,setSourceTarget]=useState<{chatId:string;messageId:string}>();
  const sourceRequest=useRef(0);
  const openedSource=useRef('');
  useEffect(() => {
    if (!phone) {
      setSidebarOpen(false);
      setPanel(current => current === 'chat-actions' ? null : current);
    }
  }, [phone]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem('bridge-sidebar-collapsed') === '1');
  const sidebarCollapseButton = useRef<HTMLButtonElement>(null), sidebarExpandButton = useRef<HTMLButtonElement>(null);
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const [error, setError] = useState(''), [pending, setPending] = useState(false), [copied, setCopied] = useState(''), [projectName, setProjectName] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const [agentCatalog, setAgentCatalog] = useState<{ projectId: string; list: AgentSummary[] }>();
  const agents = agentCatalog?.projectId === projectId ? agentCatalog.list : [];
  const availableAgents = agents.filter(agent => agent.available);
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null), [modelsLoading, setModelsLoading] = useState(false), [modelError, setModelError] = useState('');
  const modelLoads = useRef(0);
  const [cliPath, setCliPath] = useState(''), [diagnostics, setDiagnostics] = useState(''), [subscription, setSubscription] = useState<Run | null>(null);
  const input = useRef<HTMLTextAreaElement>(null), fileInput = useRef<HTMLInputElement>(null), end = useRef<HTMLDivElement>(null);
  const focusedComposer = useRef<HTMLTextAreaElement | null>(null);
  const scroll = useRef<HTMLDivElement>(null), stick = useRef(true), loadingSettings = useRef(false);
  const sending = useRef(false), uploadingAttachments = useRef(false);
  const sendAttempt = useRef<{ chatId: string; content: string; requestId: string } | null>(null);
  const isAssistant = projectId === assistantProjectId;
  const assistantAvailable = status?.assistantAvailable === true;
  const assistantIconSrc = assistantAvatarSrc(status?.assistantAvatar);
  const assistantChats = chatLists[assistantProjectId] ?? [];
  const assistantAvailableRef = useRef(false); assistantAvailableRef.current = assistantAvailable;
  const assistantChatsRef = useRef<ChatSummary[]>([]); assistantChatsRef.current = assistantChats;
  const statusLoadedRef = useRef(false); statusLoadedRef.current = status !== null;
  const relatedDraftKey = !isAssistant && currentErpContext.current.active && erpChatKey ? 'erp:' + erpChatKey : '';
  const draftSlot = chatId || (isAssistant ? 'assistant:new' : relatedDraftKey);
  const selectedProject = isAssistant ? undefined : projects.find(p => p.id === projectId), draft = drafts[draftSlot] ?? '', attachments = files[draftSlot] ?? [];
  const withoutProject = !isAssistant && unassignedChats.some(item => item.id === chatId && item.projectId === projectId);
  const dictating = voicePreview?.slot === draftSlot;
  const withSpokenText = (text: string) => draft + (text && draft && !/\s$/.test(draft) ? ' ' : '') + text;
  const specialistKey = draftSlot || 'new:' + projectId;
  const specialistId = isAssistant ? undefined : specialists[specialistKey];
  const activeRuns = status?.activeRuns ?? (status?.activeRun ? [status.activeRun] : []);
  const runningChats = new Set(activeRuns.filter(run => run.status === 'running').map(run => run.chatId));
  const busy = status?.busy ?? activeRuns.length > 0;
  const queuedRuns = status?.queuedRuns ?? [];
  const chatActiveRuns = activeRuns.filter(run => run.status === 'running' && run.projectId === projectId && run.chatId === chatId);
  const chatQueuedRuns = queuedRuns.filter(run => run.status === 'queued' && run.projectId === projectId && run.chatId === chatId);
  const chatBusy = chatActiveRuns.length > 0 || chatQueuedRuns.length > 0;
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const unreadReplyId = status?.unreadChatReplies?.[chatId];
  useEffect(() => {
    const updateVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);
  useEffect(() => {
    if (!pageVisible || !projectId || !unreadReplyId || chat?.id !== chatId || chat.lastCompletedReplyId !== unreadReplyId) return;
    let disposed = false;
    let retry: ReturnType<typeof setTimeout>;
    const replyId = unreadReplyId;
    async function acknowledge() {
      try {
        await api(`${chatApiBase(projectId, chatId)}/read`, { method: 'PATCH', body: JSON.stringify({ replyId }) });
        if (disposed) return;
        setStatus(old => {
          if (old?.unreadChatReplies?.[chatId] !== replyId) return old;
          const { [chatId]: read, ...unreadChatReplies } = old.unreadChatReplies;
          return { ...old, unreadChatReplies };
        });
      } catch (error) {
        if (!disposed && error instanceof ApiError && error.transient) retry = setTimeout(acknowledge, 1500);
      }
    }
    void acknowledge();
    return () => { disposed = true; clearTimeout(retry); };
  }, [pageVisible, projectId, chatId, chat?.id, chat?.lastCompletedReplyId, unreadReplyId]);
  const steerTarget = chatActiveRuns.find(run => run.canSteer && run.ownerId === user?.id);
  const isAdmin = user?.role === 'admin';
  const inFastkore = embedded || (authSource === 'fastkore' && !!webViewHost());
  const refreshDisabled = savingScale || pending;
  const otherUnsavedInput = knowledgeDirty || personalDirty || Object.values(files).some(items => items.length);
  const hasUnsavedInput = knowledgeDirty || personalDirty ||
    Object.values(drafts).some(value => value.trim()) || Object.values(files).some(items => items.length);
  const refreshPanel = useCallback(() => {
    if (!refreshDisabled) window.location.reload();
  }, [refreshDisabled]);
  useEffect(() => {
    if (!inFastkore || !hasUnsavedInput) return;
    const warnBeforeReload = (event: BeforeUnloadEvent) => {
      if (renewalRequested.current && !otherUnsavedInput) {
        try { rememberChat.current(); return; } catch { /* Keep the warning if saving failed. */ }
      }
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeReload);
    return () => window.removeEventListener('beforeunload', warnBeforeReload);
  }, [inFastkore, hasUnsavedInput, otherUnsavedInput]);
  useEffect(() => {
    if (!inFastkore || !loggedIn || !user) return;
    const onRefreshKey = (event: KeyboardEvent) => {
      if (event.key !== 'F5' || event.altKey || event.shiftKey || event.metaKey) return;
      event.preventDefault();
      if (!event.repeat) refreshPanel();
    };
    window.addEventListener('keydown', onRefreshKey, true);
    return () => window.removeEventListener('keydown', onRefreshKey, true);
  }, [inFastkore, loggedIn, user?.id, refreshPanel]);
  const matchesErpChat = !!erpChatKey && relatedChats?.key === erpChatKey && relatedChats.list.some(item => item.id === chatId && item.contextMatches !== false);
  const relatedLoading = !!erpChatKey && relatedChats?.key !== erpChatKey;
  const tileList = !!currentErpContext.current.snapshot && isFastkoreTileList(currentErpContext.current.snapshot);
  const sharedContextHistory = tileList || typeof currentErpContext.current.snapshot?.chat_key === 'string';
  const canReset = !withoutProject && matchesErpChat && chat?.ownerId === user?.id && !chat?.archivedAt && (chat?.messages.length ?? 0) > 0;
  const canEditChatDetails = !!chat && !chat.archivedAt && (isAdmin || chat.ownerId === user?.id);
  const canPostToChat = !!chat && !chat.archivedAt && (canEditChatDetails || chat.visibility === 'project');
  const sharedLocked = chat?.visibility === 'project' && [...chatActiveRuns, ...chatQueuedRuns].some(run => (run.ownerId ?? chat.ownerId) !== user?.id);
  const waitingForParticipant = chat?.visibility === 'project' && (sharedLocked || error === sharedChatWaitMessage);
  const canEdit = !withoutProject && !waitingForParticipant && canPostToChat && (!chat.linkedToFastkore || matchesErpChat || !inFastkore && !erpChatKey);
  useEffect(() => {
    if (!sharedLocked) setError(current => current === sharedChatWaitMessage ? '' : current);
  }, [status, sharedLocked]);
  const codexUnavailable = status?.isolatedCodex && !executionConnected(status.cli);
  const codexNotice = status?.executionDisabled ? 'Выполнение Codex отключено на сервере.' : codexUnavailable
    ? /активный аккаунт|Модель недоступна/.test(status.cli?.status ?? '') ? status.cli!.status
      : status.cli?.authentication === 'signed-out' ? 'Требуется вход в аккаунт на исполнителе.' : 'Исполнитель модели недоступен.'
    : '';
  const canCreateProject = status?.canCreateProject ?? (isAdmin && authSource === 'local');
  const currentAgent = !isAssistant && chat?.agentProfileId ? agents.find(agent => agent.id === chat.agentProfileId) : undefined;
  const assistantAgent: AgentSummary | undefined = isAssistant && assistantAvailable ? {
    id: assistantProjectId, name: assistantName, description: 'Общесистемный помощник по Fastkore и регламентам компании',
    available: true, model: status?.assistantModel ?? '', reasoningEffort: status?.assistantReasoningEffort ?? status?.settings.reasoningEffort,
    allowWrite: false, toolIds: ['fastkore', 'chat-files'],
  } : undefined;
  const projectChat = selectedProject?.chatCapabilities;
  const projectChatAvailable = isAssistant ? assistantAvailable : projectChat?.available === true;
  const leadAgent = isAssistant ? assistantAgent : (chat?.agentProfileId ? currentAgent : projectChat && { ...projectChat, id: '', name: 'Чат проекта' });
  const selectedSpecialist = isAssistant ? undefined : availableAgents.find(agent => agent.id === specialistId);
  const messageAgent = selectedSpecialist ?? leadAgent;
  const otherSpecialists = isAssistant ? [] : availableAgents.filter(agent => agent.id !== currentAgent?.id);
  const chatConsultants = isAssistant ? [] : otherSpecialists.filter(agent => chat?.consultantIds?.includes(agent.id));
  const availableConsultants = isAssistant ? [] : otherSpecialists.filter(agent => !chatConsultants.includes(agent));
  const unavailableConsultant = isAssistant ? undefined : agents.find(agent => agent.id !== currentAgent?.id && !agent.available && agent.unavailableReason);
  const canAttach = canEdit && messageAgent?.available === true && messageAgent.toolIds.includes('chat-files');
  const canAttachToDraft = chatId ? canAttach : !projectId || messageAgent?.toolIds.includes('chat-files') === true;
  const canPickFiles = canAttachToDraft && (!projectId || messageAgent?.available === true) && !pending;
  const showScreenshot = inFastkore && !!erpAuth && readySession === erpAuth && hostSupportsScreenshot;
  const canReadFastkore = !!projectId && messageAgent?.toolIds.includes('fastkore') === true;
  const canStartChat = !chatId && projectChatAvailable;
  const chatDraftSettings = canStartChat && !relatedDraftKey ? draftSettings[projectId] ?? {} : undefined;
  const canPromptForProject = !!status && !isAssistant && !chatId && !projectId && !(relatedLoading && currentErpContext.current.active);
  const canSend = !!status && screenshotSlot !== draftSlot && !(relatedLoading && currentErpContext.current.active && !isAssistant) && !status.executionDisabled && !codexUnavailable && (!attachments.length || canAttachToDraft)
    && !!messageAgent?.available && (!specialistId || otherSpecialists.some(agent => agent.id === specialistId)) && (chatId ? canEdit : canStartChat);
  const canManageSettings = isAdmin && !inFastkore && (authSource === 'local' || !!erpAuth?.browserSettings);
  const canManageProjects = canManageSettings;
  const canAttachProjectDirectory = canManageProjects && authSource === 'local';
  const visibleSettingsSections = (Object.keys(settingsSections) as SettingsSection[]).filter(section =>
    canManageSettings || section === 'personal');
  const instructionSettings = settingsSection === 'personal' || settingsSection === 'employeeInstructions';
  const standaloneInstructions = instructionSettings && !canManageSettings;
  const relatedPanelOpen = panel === 'related';
  useEffect(() => {
    if (!loggedIn || !canManageSettings || setupRequired || openedFastkoreSettings.current) return;
    const requested = new URLSearchParams(location.search).get('settings');
    if (requested !== 'chatSearch' && !(requested === 'fastkore' && authSource === 'local') && !(requested === 'team' && erpAuth?.browserSettings)) return;
    openedFastkoreSettings.current = true;
    setSettingsSection(requested === 'chatSearch' ? 'chatSearch' : requested === 'fastkore' ? 'fastkore' : 'team');
    setPanel('settings');
  }, [loggedIn, canManageSettings, authSource, erpAuth?.browserSettings, setupRequired]);
  const theme = inFastkore ? erpTheme?.theme ?? initialErpTheme : browserTheme;
  const modelName = (id?: string) => id ? (catalog?.models.find(m => m.id === id)?.name ?? id) : 'Модель';
  const selected = useRef({ projectId, chatId }); selected.current = { projectId, chatId };
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setBrowserTheme(next);
    localStorage.setItem('bridge-theme', next);
  }
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f2f4f7' : '#171717');
    if (inFastkore) document.documentElement.dataset.fastkoreTheme = theme;
  }, [theme, inFastkore]);
  rememberChat.current = () => {
    if (!inFastkore || !erpAuth || !user || erpAuth.browserSettings || webViewHost()?.platform !== 'android') return;
    saveResume(sessionStorage, erpAuth, user.id, {
      projectId, chatId, slot: draftSlot, text: draft, settings: chatDraftSettings,
      otherDrafts: Object.fromEntries(Object.entries(drafts).filter(([slot, text]) => slot !== draftSlot && text.length)),
      contextKey: currentErpContext.current.key, linked: !!currentErpContext.current.active,
    });
  };
  const fail = (e: unknown) => {
    const err = e as Error;
    if (err.name === 'AbortError') return;
    setError(err.message);
    if (e instanceof ApiError && e.status === 401) {
      try { rememberChat.current(); } catch { /* The expired session must still be closed. */ }
      if (inFastkore) webViewHost()?.postMessage({ type: 'fastkore.sso.required', version: 1, reason: 'session_expired' });
      clearLogin();
    }
  };
  async function action(work: () => Promise<void>) { setPending(true); setError(''); try { await work(); } catch (e) { fail(e); } finally { setPending(false); } }
  function saveToken(token: string) { accessKey = token; sessionStorage.setItem('bridge-key', token); }
  function finishScreenshotRequest(slot?: string) {
    const active = screenshotRequest.current;
    if (!active || (slot !== undefined && slot !== active.slot)) return;
    clearTimeout(active.timer);
    screenshotRequest.current = null;
    setScreenshotSlot(undefined);
  }
  function captureScreenshot() {
    const host = showScreenshot ? webViewHost() : undefined;
    if (!host || !canAttachToDraft || pending || sending.current || screenshotRequest.current) return;
    if (attachments.length >= maxDraftAttachments) { setError(draftAttachmentLimit); return; }
    setError('');
    try {
      const id = hostRequestId();
      const timer = setTimeout(() => {
        finishScreenshotRequest();
        setError('Fastkore не ответил на запрос скриншота.');
      }, 15_000);
      screenshotRequest.current = { id, slot: draftSlot, timer };
      setScreenshotSlot(draftSlot);
      host.postMessage({ type: 'fastkore.screenshot.request', version: 1, request_id: id });
    } catch {
      finishScreenshotRequest();
      setError('Не удалось запросить скриншот в Fastkore.');
    }
  }
  function moveDraftAttachments(from: string, to: string) {
    if (from === to) return;
    if (screenshotRequest.current?.slot === from) {
      screenshotRequest.current.slot = to;
      setScreenshotSlot(to);
    }
    setFiles(old => old[from]?.length ? { ...old, [to]: [...(old[to] ?? []), ...old[from]], [from]: [] } : old);
  }
  useEffect(() => () => { if (screenshotRequest.current) clearTimeout(screenshotRequest.current.timer); }, []);
  function clearLogin() {
    renewalRequested.current = false;
    resumedChat.current = undefined;
    setDraftSettings({});
    sourceRequest.current++; openedSource.current=''; setHistoryResults([]); setSourceTarget(undefined);
    finishScreenshotRequest(); setReadySession(null); setScreenshotPreview(undefined); setUnassignedChats([]);
    authEpoch++; browserSession = false; csrfToken = ''; sessionUserId = ''; sendAttempt.current = null; setErpAuth(null); currentErpContext.current = {}; autoOpenRelated.current = undefined; homeAutoOpenedAssistant.current = false; pendingHomeAssistant.current = false; setErpChatKey(undefined); setRelatedChats(undefined); setContextProblem(undefined); setAgentCatalog(undefined); setCatalog(null); setModelError(''); accessKey = ''; sessionStorage.removeItem('bridge-key'); localStorage.removeItem('bridge-project'); localStorage.removeItem('bridge-chat'); setLoggedIn(false); setUser(null); setStatus(null); setProjects([]); setChatLists({}); setOpenProjects({}); setShowAll({}); setSidebarOpen(false); setChat(null); setModelPreview(undefined); setDrafts({}); setFiles({}); setSpecialists({}); setSubscription(null); setPanel(null); setProjectId(''); setChatId(''); setDiagnostics(''); setPasswordInput('');
  }
  function logout() { void action(async () => { await post('/api/auth/logout'); clearLogin(); forgetResume(sessionStorage); }); }
  useEffect(() => {
    let alive = true;
    const endpoint = embedded ? '/api/auth/me' : '/api/auth/browser-session';
    void fetchApi(endpoint, { credentials: 'same-origin' }).then(readApiJson).then(value => {
      if (!alive) return;
      if (value?.authentication?.source === 'fastkore') {
        clearLogin();
        const resume = embedded && webViewHost()?.platform === 'android'
          ? takeResume(sessionStorage, value.authentication, value.user.id) : undefined;
        if (resume) {
          resumedChat.current = resume;
          selected.current = { projectId: resume.projectId, chatId: resume.chatId };
          setProjectId(resume.projectId);
          setChatId(resume.chatId);
          setDrafts({ ...resume.otherDrafts, [resume.slot]: resume.text });
          if (resume.settings) setDraftSettings({ [resume.projectId]: resume.settings });
          if (resume.projectId === assistantProjectId) setAssistantExpanded(true);
        }
        setErpFilter(undefined);
        setDesktopScale(value.interfaceScale ?? 100);
        browserSession = true; csrfToken = value.authentication.csrfToken; sessionUserId = value.user.id;
        setErpAuth(value.authentication); setAuthSource('fastkore'); setUser(value.user); setSetupRequired(false); setLoggedIn(true);
      } else if (!embedded) setLoggedIn(!!accessKey);
    }).catch(error => {
      if (!alive) return;
      if (embedded && error instanceof ApiError && error.status === 401) {
        fail(new ApiError('Сеанс Fastkore завершён. Откройте помощника из ERP заново.', 401));
      } else fail(error);
    }).finally(() => { if (alive) setCheckingSession(false); });
    return () => { alive = false; };
  }, []);
  async function login(local = false) {
    await action(async () => {
      const result = local ? await api<{ token: string; user: User }>('/api/local-login', { method: 'POST', headers: { 'X-Bridge-Local': '1' } }) : await post<{ token: string; user: User }>('/api/auth/login', { username: loginInput, password: passwordInput });
      saveToken(result.token); setAuthSource('local');
      const me = await api<{ user: User; setupRequired: boolean; interfaceScale: InterfaceScale }>('/api/auth/me');
      setDesktopScale(me.interfaceScale ?? 100); setUser(me.user); setSetupRequired(me.setupRequired); setLoggedIn(true); setPasswordInput('');
    });
  }
  useEffect(() => {
    if (!loggedIn || authSource === 'fastkore' || user) return;
    let alive = true;
    api<{ user: User; setupRequired: boolean; interfaceScale: InterfaceScale }>('/api/auth/me').then(me => {
      if (alive) { setDesktopScale(me.interfaceScale ?? 100); setUser(me.user); setSetupRequired(me.setupRequired); }
    }).catch(e => { if (alive) fail(e); });
    return () => { alive = false; };
  }, [loggedIn, authSource, user?.id]);
  useEffect(() => {
    const host = inFastkore ? webViewHost() : undefined;
    if (!host) return;
    const receive = (event: { data: unknown }) => {
      const nextTheme = parseHostTheme(event.data);
      if (nextTheme) setErpTheme({ theme: nextTheme });
      const screenshotCapability = parseHostScreenshotCapability(event.data);
      if (screenshotCapability !== undefined) setHostSupportsScreenshot(screenshotCapability);
      const active = screenshotRequest.current;
      const screenshot = active && parseHostScreenshotResult(event.data, active.id);
      if (active && screenshot) {
        finishScreenshotRequest();
        if ('error' in screenshot) { setError(screenshot.error); return; }
        const { name, size } = screenshot.file;
        setFiles(old => ({ ...old, [active.slot]: [...(old[active.slot] ?? []), { id: active.id, name, size, local: screenshot }] }));
        return;
      }
      if (erpAuth && isFastkoreContextMessage(event.data)) {
        const snapshot = parseFastkoreContext(event.data) ?? undefined;
        const problem = snapshot ? fastkoreContextProblem(snapshot) : 'Fastkore передал некорректный или неподдерживаемый снимок.';
        const key = snapshot && fastkoreChatContextKey(snapshot);
        const isHome = snapshot?.view === 'none';
        const previous = currentErpContext.current;
        const resume = resumedChat.current;
        if (snapshot && resume) {
          resumedChat.current = undefined;
          if (selected.current.projectId === resume.projectId && selected.current.chatId === resume.chatId &&
              (!resume.linked || key === resume.contextKey)) {
            currentErpContext.current = { snapshot, problem, key, active: resume.linked };
            setErpChatKey(key);
            setContextProblem(problem);
            setContextVersion(++contextNavigation.current);
            return;
          }
        }
        const saved = event.data;
        if (host.platform === 'android' && snapshot && !previous.snapshot && saved.android_resume_owner === sessionUserId &&
            typeof saved.android_resume_project === 'string' && typeof saved.android_resume_chat === 'string' &&
            /^[a-f0-9-]{36}$/.test(saved.android_resume_chat) &&
            (saved.android_resume_project === assistantProjectId || /^[a-f0-9-]{36}$/.test(saved.android_resume_project))) {
          currentErpContext.current = { snapshot, problem, key, active: false };
          setErpChatKey(key);
          setContextProblem(problem);
          setContextVersion(++contextNavigation.current);
          navigateWorkspace(saved.android_resume_project, saved.android_resume_chat);
          return;
        }
        const unbound = !key && (snapshot?.chat_key === null || snapshot?.view === 'card' || !snapshot);
        const changed = unbound || key !== previous.key || (!key && snapshot?.view !== previous.snapshot?.view);
        const autoReturnFromHome = !isHome && changed && selected.current.projectId === assistantProjectId && homeAutoOpenedAssistant.current;
        if (autoReturnFromHome) homeAutoOpenedAssistant.current = false;
        const inAssistantMode = selected.current.projectId === assistantProjectId && !autoReturnFromHome;
        if (isHome && changed && assistantAvailableRef.current) {
          currentErpContext.current = { snapshot, problem, key, active: false };
          contextNavigation.current++;
          setContextVersion(contextNavigation.current);
          setErpChatKey(undefined);
          setRelatedChats(undefined);
          autoOpenRelated.current = undefined;
          pendingHomeAssistant.current = false;
          homeAutoOpenedAssistant.current = !inAssistantMode || homeAutoOpenedAssistant.current;
          if (!inAssistantMode) {
            const latest = assistantChatsRef.current[0]?.id ?? '';
            if (latest) setAssistantExpanded(true);
            navigateTo(assistantProjectId, latest);
          }
          setPanel(panel => panel === 'reset-chat' || panel === 'related' ? null : panel);
          setContextProblem(problem);
          setErpFilter(undefined);
          return;
        }
        if (changed) pendingHomeAssistant.current = isHome && !statusLoadedRef.current;
        currentErpContext.current = { snapshot, problem, key, active: inAssistantMode ? false : (changed ? Boolean(key || unbound) : previous.active) };
        if (changed) {
          contextNavigation.current++;
          setContextVersion(contextNavigation.current);
          setErpChatKey(key);
          setRelatedChats(undefined);
          if (!inAssistantMode) {
            autoOpenRelated.current = key;
            preferredRelatedChat.current = selected.current.chatId;
            navigateTo(key ? '' : selected.current.projectId);
            if (!key) {
              finishScreenshotRequest('');
              setDrafts(old => ({ ...old, '': '' }));
              setFiles(old => ({ ...old, '': [] }));
              setSpecialists(old => ({ ...old, ['new:' + selected.current.projectId]: undefined }));
            }
          } else {
            autoOpenRelated.current = undefined;
          }
          setPanel(panel => panel === 'reset-chat' || (!key && panel === 'related') ? null : panel);
        }
        setContextProblem(problem);
        setErpFilter(snapshot && snapshot.view !== 'none' && snapshot.filter_display
          ? { display: snapshot.filter_display, folder: snapshot.folder_name } : undefined);
      }
    };
    host.addEventListener('message', receive);
    return () => host.removeEventListener('message', receive);
  }, [inFastkore, erpAuth]);
  useEffect(() => {
    if (inFastkore && erpTheme && erpAuth) webViewHost()?.postMessage({ type: 'fastkore.ui.applied', version: 1, theme: erpTheme.theme });
  }, [inFastkore, erpTheme, erpAuth]);
  useEffect(() => {
    const host = inFastkore ? webViewHost() : undefined;
    if (!host || !erpAuth || !loggedIn || !user || readySession === erpAuth) return;
    host.postMessage({
      type: 'fastkore.ready', version: 1, installation_id: erpAuth.installationId,
      ...(host.platform === 'android' && { reports_delegation: true }),
      fastkore_user_id: erpAuth.externalUserId, theme,
    });
    setReadySession(erpAuth);
  }, [inFastkore, erpAuth, loggedIn, user?.id, theme, readySession]);
  useEffect(() => {
    const host = inFastkore ? webViewHost() : undefined;
    if (host?.platform === 'android' && erpAuth && readySession === erpAuth && user && chatId && chat?.id === chatId &&
        currentErpContext.current.snapshot) {
      host.postMessage({ type: 'fastkore.chat.selected', version: 1, installation_id: erpAuth.installationId,
        fastkore_user_id: erpAuth.externalUserId, owner_id: user.id, project_id: projectId, chat_id: chatId });
    }
  }, [inFastkore, erpAuth, readySession, user?.id, projectId, chatId, chat?.id, contextVersion]);
  useEffect(() => {
    const host = inFastkore ? webViewHost() : undefined;
    if (host?.platform !== 'android' || !erpAuth || readySession !== erpAuth || erpAuth.browserSettings || !status) return;
    if (status.fastkoreToolsStatus !== 'reauth') {
      if (status.fastkoreToolsStatus === 'ready' && !renewalRequested.current) {
        host.postMessage({ type: 'fastkore.delegation.ready', version: 1,
          installation_id: erpAuth.installationId, fastkore_user_id: erpAuth.externalUserId });
      }
      if (renewalRequested.current) forgetResume(sessionStorage);
      renewalRequested.current = false;
      return;
    }
    if (!status.toolPermissions?.reconnectReason || status.recoveryInOtherWindow || pending) return;
    const save = () => rememberChat.current();
    if (!renewalRequested.current || (status.recoveryId && status.recoveryId !== lastRecoverySignal.current)) {
      try {
        save();
        host.postMessage({ type: 'fastkore.sso.required', version: 1, reason: 'delegation_lost', recovery_id: status.recoveryId,
          installation_id: erpAuth.installationId, fastkore_user_id: erpAuth.externalUserId });
        lastRecoverySignal.current = status.recoveryId;
        renewalRequested.current = true;
      } catch {
        setError('Не удалось подготовить повторный вход в ERP. Сохраните черновик и откройте чат из Fastkore заново.');
        return;
      }
    }
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [inFastkore, erpAuth, readySession, !!status, status?.fastkoreToolsStatus, status?.toolPermissions?.reconnectReason, status?.recoveryId, status?.recoveryInOtherWindow, pending]);
  useEffect(() => { const restored = (event: PageTransitionEvent) => { if (event.persisted && browserSession) location.reload(); }; window.addEventListener('pageshow', restored); return () => window.removeEventListener('pageshow', restored); }, []);
  function navigateTo(project: string, conversation = '') {
    if (selected.current.projectId !== project || selected.current.chatId !== conversation) {
      if(openedSource.current && openedSource.current!==conversation) {
        openedSource.current='';setSourceTarget(undefined);
        if(location.hash.startsWith('#conversation/')) history.replaceState(null,'',location.pathname+location.search);
      }
      selected.current = { projectId: project, chatId: conversation };
      setProjectId(project);
      setChatId(conversation);
      setChat(null);
      setModelPreview(undefined);
      setScreenshotPreview(undefined);
      setPanel(current => current === 'share-chat' || current === 'chat-files' ? null : current);
      setError(current => current === sharedChatWaitMessage ? '' : current);
    }
    if (project) setOpenProjects(old => ({ ...old, [project]: true }));
    setSidebarOpen(false);
    stick.current = true;
  }
  function navigateWorkspace(project: string, conversation = '') {
    currentErpContext.current.active = false;
    autoOpenRelated.current = undefined;
    homeAutoOpenedAssistant.current = false;
    pendingHomeAssistant.current = false;
    navigateTo(project, conversation);
  }
  function navigateToRelated(item: RelatedChatSummary) {
    currentErpContext.current.active = true;
    autoOpenRelated.current = undefined;
    homeAutoOpenedAssistant.current = false;
    pendingHomeAssistant.current = false;
    navigateTo(item.projectId, item.id);
  }
  useEffect(() => {
    const context = currentErpContext.current.snapshot;
    if (!erpChatKey || !context) return;
    const navigation = contextNavigation.current;
    const epoch = authEpoch;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const stillCurrent = () => !controller.signal.aborted && authEpoch === epoch && currentErpContext.current.key === erpChatKey && contextNavigation.current === navigation;
    async function refreshRelated() {
      if (!stillCurrent()) return;
      try {
        const list = await postRelated();
        if (!stillCurrent()) return;
        if (autoOpenRelated.current !== erpChatKey) { setRelatedChats({ key: erpChatKey!, list }); return; }
        const matching = list.find(item => item.id === preferredRelatedChat.current && item.contextMatches !== false)
          ?? list.find(item => item.ownerId === user?.id && item.contextMatches !== false && !item.legacyContext)
          ?? (context?.view === 'list' && !context.tile_id ? list.find(item => item.ownerId === user?.id && item.legacyContext) : undefined);
        if (matching) {
          setRelatedChats({ key: erpChatKey!, list });
          navigateToRelated(matching);
          return;
        }
        autoOpenRelated.current = undefined;
        setRelatedChats({ key: erpChatKey!, list });
      } catch (error) {
        if (!stillCurrent()) return;
        if (error instanceof ApiError && error.transient) {
          retry = setTimeout(() => void refreshRelated(), 1200);
          return;
        }
        autoOpenRelated.current = undefined;
        setRelatedChats({ key: erpChatKey!, list: [] });
        fail(error);
      }
    }
    const postRelated = () => api<RelatedChatSummary[]>('/api/fastkore/chats/related', {
      method: 'POST', body: JSON.stringify({ context }), signal: controller.signal,
    });
    void refreshRelated();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [erpChatKey, relatedPanelOpen, contextVersion, chatId, user?.id]);
  async function loadChats(project: string) {
    const credential = accessKey;
    const list = await api<ChatSummary[]>(chatApiBase(project));
    if (credential === accessKey) setChatLists(old => ({ ...old, [project]: list }));
    return list;
  }
  function openAssistant(conversation?: string) {
    if (!assistantAvailable) return;
    currentErpContext.current.active = false;
    autoOpenRelated.current = undefined;
    homeAutoOpenedAssistant.current = false;
    pendingHomeAssistant.current = false;
    if (conversation !== undefined) {
      setAssistantExpanded(true);
      navigateTo(assistantProjectId, conversation);
      return;
    }
    if (selected.current.projectId === assistantProjectId) {
      if (assistantChats.length) setAssistantExpanded(open => !open);
      return;
    }
    const latest = assistantChats[0]?.id ?? '';
    if (assistantChats.length) setAssistantExpanded(true);
    navigateTo(assistantProjectId, latest);
  }
  function startAssistantTopic() {
    if (!assistantAvailable) return;
    currentErpContext.current.active = false;
    autoOpenRelated.current = undefined;
    homeAutoOpenedAssistant.current = false;
    pendingHomeAssistant.current = false;
    setAttachScreenContext(false);
    navigateTo(assistantProjectId, '');
    requestAnimationFrame(() => input.current?.focus());
  }
  useEffect(() => {
    if (pendingHomeAssistant.current && status !== null) {
      pendingHomeAssistant.current = false;
      if (assistantAvailable && currentErpContext.current.snapshot?.view === 'none' && selected.current.projectId !== assistantProjectId) {
        currentErpContext.current.active = false;
        autoOpenRelated.current = undefined;
        setErpChatKey(undefined);
        setRelatedChats(undefined);
        homeAutoOpenedAssistant.current = true;
        const latest = assistantChats[0]?.id ?? '';
        if (latest) setAssistantExpanded(true);
        navigateTo(assistantProjectId, latest);
        return;
      }
    }
    if (homeAutoOpenedAssistant.current && assistantAvailable && selected.current.projectId === assistantProjectId && !selected.current.chatId && assistantChats.length && !(drafts['assistant:new'] ?? '').trim()) {
      setAssistantExpanded(true);
      navigateTo(assistantProjectId, assistantChats[0].id);
    }
  }, [status, assistantAvailable, chatLists[assistantProjectId]]);
  function toggleProject(project: string) {
    if (project === unassignedGroupId) {
      setOpenProjects(old => ({ ...old, [project]: !(old[project] ?? true) }));
      return;
    }
    const open = openProjects[project] ?? project === projectId;
    setOpenProjects(old => ({ ...old, [project]: !open }));
    if (!open) void loadChats(project).catch(fail);
  }
  function openSearch() {
    setSearchQuery('');
    setHistoryLookup(undefined);
    setPanel('search');
    setSearchLoading(true);
    void Promise.all([
      ...projects.map(project => loadChats(project.id)),
      ...(assistantAvailable ? [loadChats(assistantProjectId)] : []),
    ])
      .catch(fail)
      .finally(() => setSearchLoading(false));
  }
  useEffect(()=>{
    setHistoryResults([]);
    if(panel!=='search' || !historyLookup || historyLookup.userId!==user?.id || historyLookup.contextVersion!==contextVersion) {setHistoryPending(false);return;}
    let active=true;
    setHistoryPending(true);
    post<ConversationHit[]>('/api/conversations/search',{query:historyLookup.query,context:currentErpContext.current.snapshot})
        .then(rows=>{if(active)setHistoryResults(rows);}).catch(e=>{if(active)fail(e);})
        .finally(()=>{if(active)setHistoryPending(false);});
    return ()=>{active=false;};
  },[panel,historyLookup,user?.id,contextVersion]);
  async function openConversationSource(chatKey:string,messageKey:string) {
    const serial=++sourceRequest.current;
    try {
      const source=await api<ConversationHit>('/api/conversations/'+encodeURIComponent(chatKey)+'/messages/'+encodeURIComponent(messageKey));
      if(serial!==sourceRequest.current)return;
      openedSource.current=source.chatId;
      navigateWorkspace(source.projectId,source.chatId);
      setPanel(null);stick.current=false;setSourceTarget(source);
      history.replaceState(null,'','#conversation/'+encodeURIComponent(source.chatId)+'/'+encodeURIComponent(source.messageId));
    } catch(e) {if(serial===sourceRequest.current){setSourceTarget(undefined);fail(e);}}
  }
  useEffect(()=>{
    if(!loggedIn || !user || !status)return;
    const open=()=>{const match=/^#conversation\/([\w-]+)\/([\w-]+)$/.exec(location.hash);if(match)void openConversationSource(match[1],match[2]);};
    open();window.addEventListener('hashchange',open);
    return ()=>window.removeEventListener('hashchange',open);
  },[loggedIn,user?.id,!!status]);
  useEffect(()=>{
    if(sourceTarget?.chatId!==chat?.id || !sourceTarget)return;
    const target=scroll.current?.querySelector<HTMLElement>('[data-source-id="'+CSS.escape(sourceTarget.messageId)+'"]');
    target?.focus({preventScroll:true});target?.scrollIntoView({block:'center'});
  },[sourceTarget,chat?.id]);
  useEffect(() => {
    if (authSource === 'local' && !embedded && loggedIn) {
      localStorage.setItem('bridge-project', projectId);
      localStorage.setItem('bridge-chat', chatId);
    }
  }, [projectId, chatId, loggedIn, authSource, embedded]);
  useEffect(() => {
    if (!loggedIn || !user || setupRequired) { setReconnecting(false); return; }
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    let consecutiveFailures = 0;
    const projectSnapshot: JsonSnapshot<ProjectSummary[]> = {};
    const unassignedSnapshot: JsonSnapshot<UnassignedChatSummary[]> = {};
    const assistantListSnapshot: JsonSnapshot<ChatSummary[]> = {};
    const agentSnapshot: JsonSnapshot<AgentSummary[]> = {};
    const chatListSnapshot: JsonSnapshot<ChatSummary[]> = {};
    const chatSnapshot: JsonSnapshot<ChatView> = {};
    async function refresh() {
      try {
        const projectAtStart = selected.current.projectId;
        const [state, list, unassigned] = await Promise.all([
          api<Status>('/api/status'),
          api<ProjectSummary[]>('/api/projects', { revalidate: projectSnapshot }),
          api<UnassignedChatSummary[]>(unassignedChatsUrl, { revalidate: unassignedSnapshot }),
        ]);
        if (disposed) return;
        setStatus(state); setUser(state.user); setUnassignedChats(unassigned);
        let assistantConversations: ChatSummary[] = [];
        if (state.assistantAvailable) {
          assistantConversations = await api<ChatSummary[]>('/api/assistant/chats', { revalidate: assistantListSnapshot });
          if (disposed) return;
          setChatLists(old => old[assistantProjectId] === assistantConversations ? old : { ...old, [assistantProjectId]: assistantConversations });
        } else {
          setChatLists(old => assistantProjectId in old ? { ...old, [assistantProjectId]: [] } : old);
        }
        const selectedAssistant = selected.current.projectId === assistantProjectId && state.assistantAvailable === true;
        const activeProjectExists = list.some(p => p.id === selected.current.projectId);
        const selectedUnassigned = unassigned.some(item => item.id === selected.current.chatId && item.projectId === selected.current.projectId);
        if (activeProjectExists || projectAtStart === selected.current.projectId) setProjects(list);
        if (!selectedAssistant && !activeProjectExists && !selectedUnassigned && projectAtStart === selected.current.projectId) {
          const awaitingContextProject = currentErpContext.current.active && !!currentErpContext.current.key;
          if (awaitingContextProject ? projectAtStart : projectAtStart || list.length) {
            navigateTo(awaitingContextProject ? '' : list[0]?.id ?? '');
          }
        }
        const p = selected.current.projectId;
        if (p !== assistantProjectId && (!p || list.some(project => project.id === p))) {
          const allowedAgents = await api<AgentSummary[]>(agentsUrl(p), { revalidate: agentSnapshot });
          if (disposed || selected.current.projectId !== p) return;
          setAgentCatalog(old => old?.projectId === p && old.list === allowedAgents ? old : { projectId: p, list: allowedAgents });
        }
        const previousChat = selected.current.chatId;
        if (p === assistantProjectId && state.assistantAvailable) {
          if (previousChat && openedSource.current!==previousChat && !assistantConversations.some(c => c.id === previousChat)) navigateTo(assistantProjectId, assistantConversations[0]?.id ?? '');
          const c = selected.current.chatId;
          if (c && (openedSource.current===c || assistantConversations.some(item => item.id === c))) {
            const detail = await api<ChatView>(chatApiBase(assistantProjectId, c), { revalidate: chatSnapshot });
            if (!disposed && selected.current.projectId === assistantProjectId && selected.current.chatId === c) setChat(detail);
          }
        } else if (p && list.some(project => project.id === p)) {
          const conversations = await api<ChatSummary[]>(`/api/projects/${p}/chats`, { revalidate: chatListSnapshot });
          if (disposed || selected.current.projectId !== p) return;
          if (selected.current.chatId !== previousChat) return;
          setChatLists(old => old[p] === conversations ? old : { ...old, [p]: conversations });
          const fallback = currentErpContext.current.active ? undefined : conversations.find(item => !item.linkedToFastkore);
          if ((previousChat || fallback) && (!previousChat || openedSource.current!==previousChat) && !conversations.some(c => c.id === previousChat)) navigateTo(p, fallback?.id ?? '');
          const c = selected.current.chatId;
          if (c && (openedSource.current===c || conversations.some(item => item.id === c))) {
            const detail = await api<ChatView>(`/api/projects/${p}/chats/${c}`, { revalidate: chatSnapshot });
            if (!disposed && selected.current.projectId === p && selected.current.chatId === c) setChat(detail);
          }
        }
        if (!disposed) { consecutiveFailures = 0; setReconnecting(false); }
      } catch (e) {
        if (!disposed) {
          if (e instanceof ApiError && e.transient) {
            if (++consecutiveFailures >= 3) setReconnecting(true);
          } else {
            if(e instanceof ApiError && [403,404].includes(e.status) && openedSource.current===selected.current.chatId && openedSource.current) {
              openedSource.current='';setSourceTarget(undefined);setChat(null);
            }
            fail(e);
          }
        }
      }
      finally { if (!disposed) timer = setTimeout(refresh, 1200); }
    }
    void refresh();
    if (user.role === 'admin') void post('/api/cli/check').catch(() => {});
    return () => { disposed = true; clearTimeout(timer); };
  }, [loggedIn, !!user, setupRequired]);
  useEffect(() => {
    if (!loggedIn || !user || setupRequired || !projectId || !selectedProject) return;
    let disposed = false;
    const previousChat = selected.current.chatId;
    loadChats(projectId).then(list => {
      const fallback = currentErpContext.current.active ? undefined : list.find(item => !item.linkedToFastkore);
      if (!disposed && selected.current.projectId === projectId && selected.current.chatId === previousChat &&
        (previousChat || fallback) && (!previousChat || openedSource.current!==previousChat) && !list.some(c => c.id === previousChat)) {
        navigateTo(projectId, fallback?.id ?? '');
      }
    }).catch(e => { if (!disposed && !(e instanceof ApiError && e.transient)) fail(e); });
    return () => { disposed = true; };
  }, [projectId, loggedIn, !!selectedProject]);
  useEffect(() => {
    if (!loggedIn || !user || setupRequired || !projectId || !chatId || (!selectedProject && !withoutProject && !(isAssistant && assistantAvailable))) return;
    let disposed = false;
    const stillSelected = () => !disposed && selected.current.projectId === projectId && selected.current.chatId === chatId;
    api<Chat>(chatApiBase(projectId, chatId)).then(detail => { if (stillSelected()) setChat(detail); }).catch(error => {
      if (stillSelected() && !(error instanceof ApiError && error.transient)) fail(error);
    });
    return () => { disposed = true; };
  }, [chatId, projectId, loggedIn, !!selectedProject, withoutProject, isAssistant, assistantAvailable]);
  useEffect(() => { if (stick.current) end.current?.scrollIntoView({ behavior: 'smooth' }); },
    [chat?.messages.length, chat?.messages.at(-1)?.text, chat?.messages.at(-1)?.visuals?.length, chatId]);
  useEffect(() => {
    if (!subscription || subscription.status !== 'running') return;
    const timer = setInterval(() => { api<Run>(`/api/runs/${subscription.id}`).then(setSubscription).catch(fail); }, 1200);
    return () => clearInterval(timer);
  }, [subscription?.id, subscription?.status]);
  async function loadModels(refresh = false, signal?: AbortSignal) {
    const load = ++modelLoads.current;
    setModelsLoading(true); setModelError('');
    try {
      const models = await (refresh ? post<ModelCatalog>('/api/models/refresh') : api<ModelCatalog>('/api/models', { signal }));
      if (!signal?.aborted && modelLoads.current === load) setCatalog(models);
    } catch (error) {
      if (signal?.aborted || modelLoads.current !== load || (error as Error).name === 'AbortError') return;
      setModelError((error as Error).message);
      return error instanceof ApiError && error.transient;
    } finally { if (modelLoads.current === load) setModelsLoading(false); }
  }
  useEffect(() => {
    if (!loggedIn || !user || setupRequired || !status || codexUnavailable) {
      modelLoads.current++;
      setModelsLoading(false);
      if (codexUnavailable) setCatalog(null);
      return;
    }
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function refresh(attempt = 0) {
      const retryable = await loadModels(false, controller.signal);
      if (retryable && !controller.signal.aborted && attempt < 2) retry = setTimeout(() => void refresh(attempt + 1), 1200);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [loggedIn, !!user, setupRequired, !!status, codexUnavailable, status?.cli?.catalogRevision]);
  async function changeChatSettings(settings: (typeof draftSettings)[string]) {
    if (chatDraftSettings) {
      homeAutoOpenedAssistant.current = false;
      setDraftSettings(old => ({ ...old, [projectId]: { ...old[projectId], ...settings } }));
      return;
    }
    const p = projectId, c = chatId;
    await action(async () => {
      const updated = await api<Chat>(chatApiBase(p, c), { method: 'PATCH', body: JSON.stringify(settings) });
      if (selected.current.projectId === p && selected.current.chatId === c) setChat(updated);
    });
  }
  useEffect(() => {
    if (!loggedIn || !user || setupRequired || panel || isAssistant || (projectId && !selectedProject)) return;
    let alive = true;
    api<AgentSummary[]>(agentsUrl(projectId)).then(list => {
      if (alive) setAgentCatalog({ projectId, list });
    }).catch(error => { if (alive) fail(error); });
    return () => { alive = false; };
  }, [loggedIn, !!user, setupRequired, user?.roleId, panel, projectId, !!selectedProject, isAssistant]);
  async function createChat(project: string, context?: FastkoreContext, fresh = false, profileId?: string) {
    const settings = project === projectId && !context && !profileId ? chatDraftSettings : undefined;
    const result = project === assistantProjectId
      ? { projectId: assistantProjectId, chat: await post<Chat>('/api/assistant/chats', settings ?? {}) }
      : context ? await post<{ projectId: string; chat: Chat }>('/api/fastkore/chats', { projectId: project, context, fresh, agentProfileId: profileId })
        : { projectId: project, chat: await post<Chat>(`/api/projects/${project}/chats`, { ...settings, agentProfileId: profileId }) };
    const { id, title, updatedAt, ownerId, ownerName, visibility, messages, linkedToFastkore } = result.chat;
    const summary: ChatSummary = { id, title, updatedAt, ownerId, ownerName, visibility, linkedToFastkore, messageCount: messages.length };
    const p = result.projectId;
    if (settings) setDraftSettings(({ [p]: used, ...rest }) => rest);
    setChatLists(old => ({ ...old, [p]: [summary, ...(old[p] ?? []).filter(item => item.id !== id)] }));
    const key = context && fastkoreChatContextKey(context);
    if (key && currentErpContext.current.key === key) {
      const entry = { ...summary, projectId: p, projectName: projects.find(item => item.id === p)?.name ?? '' };
      setRelatedChats(old => ({ key, list: [entry, ...(old?.key === key ? old.list.filter(item => item.id !== id) : [])] }));
    }
    return result;
  }
  async function newChat(project = projectId, linked = !!relatedDraftKey, profileId?: string) {
    const navigation = contextNavigation.current;
    const context = linked ? currentErpContext.current.snapshot : undefined;
    const key = context && currentErpContext.current.key;
    if (!project || pending || relatedLoading && linked || (!profileId && project === projectId && !projectChatAvailable)) return;
    await action(async () => {
      const { chat: created, projectId: p } = await createChat(project, context, true, profileId);
      if (contextNavigation.current !== navigation || key && currentErpContext.current.key !== key) return;
      if (!chatId && !selected.current.chatId) {
        setDrafts(old => old[draftSlot] ? { ...old, [created.id]: old[draftSlot], [draftSlot]: '' } : old);
        moveDraftAttachments(draftSlot, created.id);
        if (project === projectId) setSpecialists(old => ({ ...old,
          [created.id]: old[specialistKey] === created.agentProfileId ? undefined : old[specialistKey], [specialistKey]: undefined }));
      }
      currentErpContext.current.active = !!key;
      if (!key) autoOpenRelated.current = undefined;
      navigateTo(p, created.id);
      setChat(created);
      setPanel(current => current === 'related' ? null : current);
      input.current?.focus();
    });
  }
  async function selectComposerProject(project: string) {
    if (chat && project !== projectId) {
      await moveChatToProject(projectId, chat.id, project);
      return;
    }
    const { active, key, snapshot } = currentErpContext.current;
    const context = active && key ? snapshot : undefined;
    if (!context && !projectRequested) {
      if (active) navigateTo(project);
      else navigateWorkspace(project);
      return;
    }
    const navigation = contextNavigation.current, epoch = authEpoch, previous = selected.current;
    const { chat: created, projectId: destination } = await createChat(project, context);
    if (authEpoch !== epoch || contextNavigation.current !== navigation || selected.current.projectId !== previous.projectId ||
      selected.current.chatId !== previous.chatId ||
      (context && (!currentErpContext.current.active || currentErpContext.current.key !== key))) return;
    setDrafts(old => ({ ...old, [created.id]: old[draftSlot] || old[created.id] || '', [draftSlot]: '' }));
    moveDraftAttachments(draftSlot, created.id);
    setSpecialists(old => ({ ...old, [created.id]: old[specialistKey] ?? old[created.id], [specialistKey]: undefined }));
    navigateTo(destination, created.id);
    setChat(created);
  }
  async function changeVisibility(visibility: 'private' | 'project') {
    if (!canEditChatDetails || withoutProject || chatBusy || pending) return;
    if ((chat.visibility ?? 'private') === visibility) { setPanel(current => current === 'share-chat' ? null : current); return; }
    const p = projectId, c = chatId;
    await action(async () => {
      const updated = await api<Chat>(`/api/projects/${p}/chats/${c}/visibility`, { method: 'PATCH', body: JSON.stringify({ visibility }) });
      if (selected.current.projectId === p && selected.current.chatId === c) setChat(updated);
      setChatLists(old => ({ ...old, [p]: (old[p] ?? []).map(item => item.id === c ? { ...item, visibility } : item) }));
      if (visibility === 'project' && selected.current.projectId === p && selected.current.chatId === c) {
        setPanel(current => current === 'share-chat' ? null : current);
      }
      await loadChats(p);
    });
  }
  function dismissChatShare() {
    if (pending) return;
    setError('');
    setPanel(current => current === 'share-chat' ? null : current);
  }
  function changeSidebarCollapsed(collapsed: boolean) {
    setSidebarCollapsed(collapsed);
    localStorage.setItem('bridge-sidebar-collapsed', collapsed ? '1' : '0');
    requestAnimationFrame(() => (collapsed ? sidebarExpandButton : sidebarCollapseButton).current?.focus());
  }
  async function moveChatToProject(source: string, conversation: string, destination: string, title?: string) {
    if (files[conversation]?.length) throw new Error('Перед переносом отправьте или уберите файлы из черновика.');
    const moved = await api<Chat>(`${chatApiBase(source, conversation)}/move`, {
      method: 'PATCH', body: JSON.stringify({ projectId: destination, title }),
    });
    const { id, title: newTitle, updatedAt, messages, ownerId, ownerName, visibility, linkedToFastkore } = moved;
    const summary = { id, title: newTitle, updatedAt, messageCount: messages.length, ownerId, ownerName, visibility, linkedToFastkore };
    const projectName = projects.find(project => project.id === destination)?.name ?? '';
    setChatLists(old => ({
      ...old,
      [source]: (old[source] ?? []).filter(item => item.id !== conversation),
      [destination]: [{ ...summary, pinned: (old[source] ?? unassignedChats).find(item => item.id === conversation)?.pinned },
        ...(old[destination] ?? []).filter(item => item.id !== conversation)],
    }));
    setUnassignedChats(old => old.filter(item => item.id !== conversation));
    setRelatedChats(old => old && { ...old, list: old.list.map(item => item.id === conversation
      ? { ...item, title: newTitle, projectId: destination, projectName: projectName || item.projectName } : item) });
    if (selected.current.projectId === source && selected.current.chatId === conversation) {
      navigateTo(destination, conversation);
      setChat(moved);
    }
    void Promise.all([loadChats(destination), (source === assistantProjectId || projects.some(project => project.id === source)) ? loadChats(source) : undefined]).catch(fail);
  }
  async function renameChat() {
    if (!renameDraft || pending) return;
    const { projectId: p, chatId: c, title, destinationId = p } = renameDraft;
    if (!title.trim()) return;
    await action(async () => {
      if (destinationId !== p) {
        await moveChatToProject(p, c, destinationId, title.trim());
        setPanel(current => current === 'rename-chat' ? null : current);
        setRenameDraft(undefined);
        return;
      }
      const updated = await api<{ title: string }>(`${chatApiBase(p, c)}/title`, {
        method: 'PATCH', body: JSON.stringify({ title: title.trim() }),
      });
      setChat(old => old?.id === c ? { ...old, title: updated.title } : old);
      setChatLists(old => ({ ...old, [p]: (old[p] ?? []).map(item => item.id === c ? { ...item, title: updated.title } : item) }));
      setUnassignedChats(old => old.map(item => item.id === c ? { ...item, title: updated.title } : item));
      setRelatedChats(old => old && { ...old, list: old.list.map(item => item.id === c ? { ...item, title: updated.title } : item) });
      setPanel(current => current === 'rename-chat' ? null : current);
      setRenameDraft(undefined);
    });
  }
  async function changeChatConsultants(consultantIds: string[]) {
    const p = projectId, c = chatId;
    await action(async () => {
      const saved = await api<{ consultantIds: string[] }>(`/api/projects/${p}/chats/${c}/specialists`, {
        method: 'PATCH', body: JSON.stringify({ consultantIds }),
      });
      if (selected.current.projectId === p && selected.current.chatId === c) {
        setChat(old => old?.id === c ? { ...old, consultantIds: saved.consultantIds } : old);
      }
    });
  }
  async function toggleChatPin(project: string, summary: ChatSummary) {
    if (pending) return;
    const conversation = summary.id;
    await action(async () => {
      const { pinned } = await api<{ pinned: boolean }>(`${chatApiBase(project, conversation)}/pin`, {
        method: 'PATCH', body: JSON.stringify({ pinned: !summary.pinned }),
      });
      setChatLists(old => ({ ...old, [project]: (old[project] ?? []).map(item => item.id === conversation ? { ...item, pinned } : item) }));
      setUnassignedChats(old => old.map(item => item.id === conversation ? { ...item, pinned } : item));
    });
  }
  async function archiveChat(p = projectId, c = chatId) {
    await action(async () => {
      await api(`${chatApiBase(p, c)}/archive`, { method: 'PATCH', body: JSON.stringify({ archived: true }) });
      setChatLists(old => ({ ...old, [p]: (old[p] ?? []).filter(item => item.id !== c) }));
      setUnassignedChats(old => old.filter(item => item.id !== c));
      setRelatedChats(old => old && { ...old, list: old.list.filter(item => item.id !== c) });
      const projectExists = p === assistantProjectId || projects.some(project => project.id === p);
      if (selected.current.projectId === p && selected.current.chatId === c) navigateTo(projectExists ? p : '');
      if (projectExists) await loadChats(p);
    });
  }
  async function deleteEmptyChat(p = projectId, c = chatId) {
    await action(async () => {
      await api(chatApiBase(p, c), { method: 'DELETE' });
      finishScreenshotRequest(c);
      setFiles(old => ({ ...old, [c]: [] }));
      setChatLists(old => ({ ...old, [p]: (old[p] ?? []).filter(item => item.id !== c) }));
      setUnassignedChats(old => old.filter(item => item.id !== c));
      setRelatedChats(old => old && { ...old, list: old.list.filter(item => item.id !== c) });
      const projectExists = p === assistantProjectId || projects.some(project => project.id === p);
      if (selected.current.projectId === p && selected.current.chatId === c) navigateTo(projectExists ? p : '');
      if (projectExists) await loadChats(p);
    });
  }
  async function resetChat() {
    const { key, snapshot } = currentErpContext.current;
    if (!canReset || chatBusy || pending || !key || !snapshot) return;
    const p = projectId, c = chatId, epoch = authEpoch, navigation = contextNavigation.current;
    await action(async () => {
      const replacement = await post<Chat>(`/api/projects/${p}/chats/${c}/reset`, { context: snapshot });
      if (epoch !== authEpoch) return;
      const { id, title, updatedAt, ownerId, ownerName, visibility, linkedToFastkore } = replacement;
      const summary = { id, title, updatedAt, ownerId, ownerName, visibility, linkedToFastkore, messageCount: replacement.messages.length };
      setChatLists(old => ({ ...old, [p]: [summary, ...(old[p] ?? []).filter(item => item.id !== c && item.id !== id)] }));
      const entry = { ...summary, projectId: p, projectName: selectedProject?.name ?? 'Личные чаты' };
      setRelatedChats(old => old?.key === key ? { key, list: [entry, ...old.list.filter(item => item.id !== c && item.id !== id)] } : old);
      setDrafts(old => ({ ...old, [c]: '' }));
      setSpecialists(old => ({ ...old, [c]: undefined }));
      finishScreenshotRequest(c);
      setFiles(old => ({ ...old, [c]: [] }));
      if (sendAttempt.current?.chatId === c) sendAttempt.current = null;
      if (contextNavigation.current === navigation && currentErpContext.current.key === key && selected.current.projectId === p && (selected.current.chatId === c || !selected.current.chatId)) {
        navigateToRelated(entry);
        setChat(replacement);
      }
      setPanel(panel => panel === 'reset-chat' ? null : panel);
    });
  }
  async function send(override?: string) {
    if (dictating && override === undefined) return;
    const navigation = contextNavigation.current;
    const text = (override ?? draft).trim();
    if (!text || pending || sending.current || uploadingAttachments.current || screenshotRequest.current?.slot === draftSlot) return;
    if (canPromptForProject) {
      setProjectRequested(true);
      projectPicker.current?.open();
      return;
    }
    const link = !isAssistant && relatedDraftKey ? currentErpContext.current : undefined;
    const screen = currentErpContext.current.snapshot;
    const includeAssistantScreen = screen?.view === 'none' ? screen.chat_key === 'home' : attachScreenContext;
    const { snapshot } = isAssistant
      ? { snapshot: includeAssistantScreen ? screen : undefined }
      : (currentErpContext.current.active || matchesErpChat || (!chat?.linkedToFastkore &&
          (canReadFastkore || otherSpecialists.some(agent => agent.toolIds.includes('fastkore')))) ? currentErpContext.current : {});
    if (!canSend) return;
    if (attachments.length > maxDraftAttachments) { setError(draftAttachmentLimit); return; }
    sending.current = true;
    try {
      await action(async () => {
        const targetProject = projectId;
        let project = targetProject, conversation = chatId, attachmentSlot = draftSlot;
        if (!conversation) {
          const { chat: created, projectId: p } = await createChat(project, link?.snapshot);
          project = p;
          conversation = created.id;
          const pSelected = selected.current.projectId;
          const shouldOpen = (project === assistantProjectId || contextNavigation.current === navigation) && (pSelected === projectId || pSelected === targetProject) && !selected.current.chatId
            && (!link || currentErpContext.current.key === link.key && currentErpContext.current.active);
          setDrafts(old => ({
            ...old,
            [conversation]: shouldOpen ? old[draftSlot] ?? draft : draft,
            ...(shouldOpen ? { [draftSlot]: '' } : {}),
          }));
          setSpecialists(old => ({ ...old, [conversation]: specialistId, ...(shouldOpen ? { [specialistKey]: undefined } : {}) }));
          if (shouldOpen) {
            moveDraftAttachments(draftSlot, conversation);
            attachmentSlot = conversation;
            if (project === assistantProjectId) setAssistantExpanded(true);
            navigateTo(project, conversation);
            setChat(created);
          }
        }
        const attachmentIds: string[] = [];
        for (const { id, local } of attachments) {
          if (!local) { attachmentIds.push(id); continue; }
          if (local.uploaded?.projectId === project) { attachmentIds.push(local.uploaded.id); continue; }
          const uploaded = await uploadChatAttachment(project, local.file, conversation);
          attachmentIds.push(uploaded.id);
          const uploadedRef = { projectId: project, id: uploaded.id };
          setFiles(old => ({ ...old, [attachmentSlot]: (old[attachmentSlot] ?? []).map(item => item.id === id
            ? { ...item, local: { ...local, uploaded: uploadedRef } } : item) }));
        }
        const message = project === assistantProjectId
          ? { text, attachmentIds, fastkoreContext: snapshot }
          : { text, attachmentIds, fastkoreContext: snapshot, requiredSpecialistId: specialistId };
        const content = JSON.stringify(message);
        const previous = sendAttempt.current;
        const id = previous?.chatId === conversation && previous.content === content ? previous.requestId : requestId();
        sendAttempt.current = { chatId: conversation, content, requestId: id };
        const run = await post<Run>(`${chatApiBase(project, conversation)}/messages`, { ...message, clientRequestId: id });
        sendAttempt.current = null;
        setDrafts(old => old[conversation]?.trim() === text ? { ...old, [conversation]: '' } : old);
        setSpecialists(old => old[conversation] === specialistId ? { ...old, [conversation]: undefined } : old);
        const sentAttachments = new Set(attachments.map(item => item.id));
        setFiles(old => ({ ...old, [attachmentSlot]: (old[attachmentSlot] ?? []).filter(item => !sentAttachments.has(item.id)) }));
        setStatus(old => old ? { ...old, ...(run.status === 'queued' ? { queuedRuns: [...(old.queuedRuns ?? []).filter(r => r.id !== run.id), { ...run, queuedText: text.slice(0, 240), queuedFiles: attachmentIds.length }] } : run.status === 'running' ? { activeRuns: [...(old.activeRuns ?? []).filter(r => r.id !== run.id), run], activeRun: run } : {}) } : old);
        stick.current = true;
      });
    } finally {
      sending.current = false;
    }
  }
  async function attachFiles(list: File[]) {
    if (!list.length || !canPickFiles || sending.current || uploadingAttachments.current) return;
    const reserved = screenshotRequest.current?.slot === draftSlot ? 1 : 0;
    if (attachments.length + list.length + reserved > maxDraftAttachments) { setError(draftAttachmentLimit); return; }
    if (list.some(file => file.size > 20 * 1024 * 1024)) { setError('Максимальный размер вложения — 20 МБ.'); return; }
    if (!chatId) {
      const staged: DraftAttachment[] = list.map(file => ({ id: requestId(), name: file.name, size: file.size, local: { file } }));
      setError('');
      setFiles(old => ({ ...old, [draftSlot]: [...(old[draftSlot] ?? []), ...staged] }));
      return;
    }
    const epoch = authEpoch;
    uploadingAttachments.current = true;
    try {
      await action(async () => {
        for (const file of list) {
          const uploaded = await uploadChatAttachment(projectId, file, chatId);
          if (epoch !== authEpoch) return;
          setFiles(old => ({ ...old, [draftSlot]: [...(old[draftSlot] ?? []), { ...uploaded, previewFile: file }] }));
        }
      });
    } finally { uploadingAttachments.current = false; }
  }
  async function copyItem(text: string, label: string) { try { await copy(text); setCopied(label); setTimeout(() => setCopied(''), 1800); } catch (e) { fail(e); } }
  async function changeInterfaceScale(scale: InterfaceScale) {
    if (savingScale || scale === interfaceScale) return;
    if (phone) {
      localStorage.setItem('bridge-phone-scale', String(scale));
      setPhoneScale(scale);
      return;
    }
    const epoch = authEpoch;
    setScalePendingEpoch(epoch);
    setDesktopScale(scale);
    try {
      await api('/api/me/preferences', { method: 'PATCH', body: JSON.stringify({ interfaceScale: scale }) });
    } catch (cause) {
      if (epoch === authEpoch) { setDesktopScale(desktopScale); fail(cause); }
    } finally {
      if (epoch === authEpoch) setScalePendingEpoch(undefined);
    }
  }
  useEffect(() => {
    if (!loggedIn || !user || setupRequired) return;
    const timer = window.setTimeout(preloadSettingsPanels, 250);
    return () => window.clearTimeout(timer);
  }, [loggedIn, user, setupRequired]);
  function showSettings() {
    setInitialAccountsProvider(undefined);
    preloadSettingsPanels();
    setInitialSpecialistId(undefined);
    if (accountMenu.current) accountMenu.current.open = false;
    setSidebarOpen(false);
    setSettingsSection(canManageSettings ? 'team' : 'personal');
    setInstructionsDraft(undefined);
    setPanel('settings');
  }
  async function showServerSettings() {
    setSettingsSection('server');
    setCliPath(status?.settings.cliPath || status?.cli?.path || '');
    if (!loadingSettings.current) { loadingSettings.current = true; try { const log = await api<{ text: string }>('/api/diagnostics'); setDiagnostics(log.text); } catch (e) { fail(e); } finally { loadingSettings.current = false; } }
  }
  function chooseSettingsSection(section: SettingsSection) {
    if (section === settingsSection) return;
    if ((knowledgeDirty || personalDirty) && !window.confirm('Перейти в другой раздел и удалить несохранённые изменения?')) return;
    setInitialSpecialistId(undefined);
    setInitialAccountsProvider(undefined);
    if (section === 'server') void showServerSettings();
    else setSettingsSection(section);
  }
  async function saveSettings(next: Partial<Settings>) { await action(async () => { const settings = await api<Settings>('/api/settings', { method: 'PATCH', body: JSON.stringify(next) }); setStatus(old => old ? { ...old, settings, dictationEnabled: !!old.dictationAvailable && settings.dictationEnabled !== false } : old); }); }

  const themeButton = !inFastkore && <button className="workspace-icon theme-toggle" onClick={toggleTheme}
    aria-label={theme === 'dark' ? 'Включить светлую тему' : 'Включить тёмную тему'}
    title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>;
  if (checkingSession) return <div className="bridge-signin" data-theme={theme} role="status"><LoaderCircle className="spin" size={24} /></div>;
  if (!loggedIn && inFastkore) return <div className="bridge-signin" data-theme={theme}><main className="login-card">
    <h1>Вход через Fastkore</h1>
    <p role="status">Откройте помощника из ERP.</p>
  </main></div>;
  if (!loggedIn) return <div className="bridge-signin" data-theme={theme}>{themeButton}<main className="login-card">
    <h1>Agentic Platform</h1>
    <form onSubmit={e => { e.preventDefault(); void login(); }}>
      <label htmlFor="login-name">Логин администратора</label><input id="login-name" autoComplete="username" value={loginInput} onChange={e => setLoginInput(e.target.value)} required />
      <label htmlFor="login-password">Пароль</label><input id="login-password" type="password" autoComplete="current-password" value={passwordInput} onChange={e => setPasswordInput(e.target.value)} required />
      <button className="primary w-full" disabled={pending}>{pending ? <LoaderCircle className="spin" size={17} /> : 'Войти'}</button>
    </form>
    {['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && <button className="secondary w-full local-setup" onClick={() => void login(true)} disabled={pending}>Первичная настройка руководителя</button>}
    {error && <div role="alert" className="inline-error">{error}</div>}
  </main></div>;

  if (!user) return <div className="bridge-signin" data-theme={theme} role="status"><LoaderCircle className="spin" size={24} /></div>;
  if (setupRequired) return <div className="bridge-signin" data-theme={theme}>{themeButton}<main className="login-card">
    <h1>Настройка руководителя</h1>
    <form onSubmit={e => { e.preventDefault(); void action(async () => {
      const result = await post<{ token: string; user: User }>('/api/auth/setup', { username: loginInput || 'admin', name: setupName, password: passwordInput });
      saveToken(result.token); setUser(result.user); setSetupRequired(false); setPasswordInput('');
    }); }}>
      <label htmlFor="setup-login">Логин</label><input id="setup-login" autoComplete="username" minLength={3} maxLength={48} value={loginInput || 'admin'} onChange={e => setLoginInput(e.target.value)} required />
      <label htmlFor="setup-name">Имя</label><input id="setup-name" maxLength={100} value={setupName} onChange={e => setSetupName(e.target.value)} required />
      <label htmlFor="setup-password">Пароль от 12 символов</label><input id="setup-password" type="password" autoComplete="new-password" minLength={12} maxLength={200} value={passwordInput} onChange={e => setPasswordInput(e.target.value)} required />
      <button className="primary w-full" disabled={pending}>Сохранить</button>
    </form>
    {error && <div className="inline-error" role="alert">{error}</div>}
  </main></div>;

  const latestMessage = chat?.id === chatId ? chat.messages.at(-1) : undefined;
  const nextQuestion = !chatBusy && latestMessage?.role === 'assistant' && latestMessage.status === 'complete'
    ? latestMessage.nextQuestion : undefined;
  const hasMessages = !!chat?.messages.length;
  const instructionsPanel = instructionSettings && <PersonalInstructionsPanel key={user.id + settingsSection} request={api} project={selectedProject}
    erp={authSource === 'fastkore'} context={currentErpContext.current.snapshot}
    administration={settingsSection === 'employeeInstructions'} dirtyChanged={setPersonalDirty} />;
  const navigationGroups: ProjectSummary[] = unassignedChats.length ? [...projects, {
    id: unassignedGroupId, name: unassignedChatsLabel, directory: '', chatCount: unassignedChats.length,
  }] : projects;
  const navigationChats = (group: string): UnassignedChatSummary[] => group === unassignedGroupId
    ? unassignedChats : (chatLists[group] ?? []).map(item => ({ ...item, projectId: group }));
  const query = searchQuery.trim().toLocaleLowerCase('ru-RU');
  const searchableGroups: ProjectSummary[] = [
    ...(assistantAvailable && assistantChats.length ? [{ id: assistantProjectId, name: assistantName, directory: '', chatCount: assistantChats.length }] : []),
    ...navigationGroups,
  ];
  const searchable = panel === 'search' ? searchableGroups.flatMap(project => {
    const matchesProject = project.name.toLocaleLowerCase('ru-RU').includes(query);
    const matchingChats = navigationChats(project.id).filter(item => matchesProject || item.title.toLocaleLowerCase('ru-RU').includes(query));
    return matchesProject || matchingChats.length ? [{ project, matchingChats }] : [];
  }) : [];
  const draftEditable = !chatId || canEdit;
  const canCreate = projectChatAvailable && !pending;
  const canDictate = status?.dictationEnabled && messageAgent?.available && (chatId ? canEdit : canStartChat);
  const canUseChatTools = !!status && !status.executionDisabled && !codexUnavailable && messageAgent?.available && (chatId ? canEdit : canStartChat);
  const writePermission = status?.isolatedCodex && authSource === 'fastkore'
    ? status.toolPermissions?.fileWrite === true : !!(status?.settings.allowWrite && messageAgent?.allowWrite);
  const writeMode = !!(canUseChatTools && writePermission &&
    (!status.isolatedCodex || status.workerFilesAvailable && messageAgent.toolIds.includes('chat-files')));
  function renderChatAccess() {
    if (!status) return <SettingsSpinner inline label="Загрузка…" />;
    if (!projectId) return <p className="help">Выберите проект, чтобы увидеть доступные инструменты чата.</p>;
    const fileWriteProblems = [
      !canUseChatTools && 'Инструменты текущего чата недоступны.',
      status.isolatedCodex && authSource === 'fastkore' && !writePermission && 'Запись файлов выключена разрешениями роли. Администратор может включить её в разделе «Роли → Запись файлов».',
      (!status.isolatedCodex || authSource !== 'fastkore') && !writePermission && 'Запись файлов выключена в настройках сервера или агента.',
      status.isolatedCodex && !status.workerFilesAvailable && 'Папка файлов исполнителя не подключена. Требуется настройка сервера платформы.',
      status.isolatedCodex && messageAgent && !messageAgent.toolIds.includes('chat-files') && 'В настройках агента отключён инструмент работы с файлами чата.',
    ].filter(Boolean);
    function erpRow(kind: 'cli' | 'mcp') {
      const tools = status?.toolPermissions;
      const name = kind.toUpperCase();
      const role = tools?.erpRoles?.[kind];
      const reason = kind === 'cli' ? tools?.cliUnavailableReason : tools?.mcpUnavailableReason;
      const problem = reason ?? (messageAgent?.closedAnalysis ? 'Агент работает с закрытыми материалами библиотеки. В этом режиме обращения к ERP отключены.' : undefined);
      return { name: 'Fastkore ' + name, enabled: tools?.[kind] && !problem,
        label: role === false ? 'Запрещено ролью' : undefined,
        description: role && problem ? 'Ваша роль разрешает ' + name + '. ' + problem : problem };
    }
    const permissions: { name: string; enabled?: boolean; label?: string; description?: string }[] = [
      { name: 'Запись файлов', enabled: writeMode, description: !writeMode ? fileWriteProblems.join(' ') : status.isolatedCodex
        ? 'Файлы сохраняются в папке задания.'
        : 'Файлы сохраняются в папке проекта.' },
      erpRow('cli'), erpRow('mcp'),
      { name: 'Веб-поиск', enabled: canUseChatTools && status.toolPermissions?.webSearch,
        description: 'Поиск в интернете.' },
      { name: 'Чтение страниц', enabled: canUseChatTools && status.toolPermissions?.webRead,
        description: 'Чтение публичных веб-страниц по ссылке.' },
    ];
    return <div className="chat-access-settings">
      <ul className="settings-records">{permissions.map(({ name, enabled, description, label }) => <li key={name}>
        <div><strong>{name}</strong>{description && <small>{description}</small>}</div>
        <span className="chat-permission-state" data-enabled={!!enabled}>
          {enabled ? <Check size={15} aria-hidden="true" /> : <X size={15} aria-hidden="true" />}
          {label ?? (enabled ? 'Разрешено' : 'Недоступно')}
        </span>
      </li>)}</ul>
      {status.requestReviewConfigured && !isAssistant && <p className="help">Обращения в проекте могут проверяться по правилам организации.</p>}
    </div>;
  }
  const catalogOptions = catalog?.models.filter(model => !isAutomaticModel(model.id)).map(model => ({ value: model.id, label: model.name })) ?? [];
  const chatModel = concreteModel(catalog, selectedSpecialist?.model || chatDraftSettings?.model || chat?.model || leadAgent?.model || status?.settings.model);
  const chatReasoning = modelEffort(chatModel) ?? chatDraftSettings?.reasoningEffort ?? chat?.reasoningEffort ?? messageAgent?.reasoningEffort ?? status?.settings.reasoningEffort ?? 'high';
  const chatChoices = groupModelOptions(catalogOptions, chatModel, chatReasoning);
  const chatReasoningOptions = reasoningOptions.filter(option => (!chatChoices.variants.size || chatChoices.variants.has(option.value))
    && (!chatModel.startsWith('glm') || option.value !== 'medium'));
  const chatModels = [
    ...(chatModel && !catalogOptions.some(model => model.value === chatModel) ? [{ value: chatModel, label: modelName(chatModel) }] : []),
    ...chatChoices.rows,
  ];
  const serverModel = concreteModel(catalog, status?.settings.model);
  const serverChoices = groupModelOptions(catalogOptions, serverModel, status?.settings.reasoningEffort);
  const serverModels = [
    ...(serverModel && !catalogOptions.some(model => model.value === serverModel) ? [{ value: serverModel, label: modelName(serverModel) }] : []),
    ...serverChoices.rows,
  ];
  async function saveProjectName(id: string, draft: string) {
    const { name } = await api<{ name: string }>('/api/projects/' + encodeURIComponent(id), {
      method: 'PATCH', body: JSON.stringify({ name: draft.trim() }),
    });
    setProjects(items => items.map(project => project.id === id ? { ...project, name } : project));
    setRelatedChats(chats => chats && { ...chats, list: chats.list.map(chat => chat.projectId === id ? { ...chat, projectName: name } : chat) });
    return name;
  }
  async function saveProjectInstructions(id: string, previous: string, draft: string, field: ProjectInstructionField) {
    const { instructions } = await api<{ instructions: string }>('/api/projects/' + encodeURIComponent(id) + '/instructions', {
      method: 'PUT', body: JSON.stringify({ field, previous, instructions: draft.trim() }),
    });
    setProjects(items => items.map(project => project.id === id ? { ...project, [field]: instructions } : project));
    setProjectActionTarget(project => project?.id === id ? { ...project, [field]: instructions } : project);
    return instructions;
  }
  const settingsProjects = projects.filter(project => project.name.toLocaleLowerCase('ru').includes(settingsProjectSearch.trim().toLocaleLowerCase('ru')));
  function openProjectSettings(project: ProjectSummary, trigger?: HTMLButtonElement, matrix?: MatrixTarget, section?: 'specialists' | 'roles') {
    setPreviewProjectSection(section);
    setMatrixTarget(matrix);
    preloadSettingsPanels();
    trigger?.closest('details')?.removeAttribute('open');
    setError('');
    projectActionFromSettings.current = panel === 'settings';
    setProjectActionTarget(project);
    setPanel('project-settings');
  }
  const closeProjectPanel = () => {
    const toSettings = projectActionFromSettings.current;
    setPanel(toSettings ? 'settings' : null);
    if (toSettings) void api<ProjectSummary[]>('/api/projects').then(setProjects).catch(() => {});
  };
  async function deleteProject(project: ProjectSummary) {
    await api(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
    setProjects(old => old.filter(item => item.id !== project.id));
    setOpenProjects(old => ({ ...old, [unassignedGroupId]: true }));
    if (selected.current.projectId === project.id && !selected.current.chatId) navigateTo('');
    void api<UnassignedChatSummary[]>(unassignedChatsUrl).then(setUnassignedChats).catch(fail);
    closeProjectPanel();
  }
  const closePanel = () => {
    if ((knowledgeDirty || personalDirty) && !window.confirm('Закрыть настройки и удалить несохранённые изменения?')) return;
    projectFromComposer.current = false;
    setPanel(null);
  };
  const renderHistory = (conversation: Chat, project: string, markedId?: string, previewId?: string): React.ReactNode => <>
      {conversation.messages.filter(message => message.status !== 'running' || message.text.trim() || message.attachments.length)
        .map(message => <article key={message.id} className={'conversation-message is-' + message.role}
          data-source-id={message.id} data-source-target={(previewId ?? sourceTarget?.messageId)===message.id || undefined}
          data-review-target={message.id === markedId || undefined} tabIndex={message.id === markedId || (previewId ?? sourceTarget?.messageId)===message.id ? -1 : undefined}>
        {message.id === markedId && <small className="review-mark">Отмеченный запрос</small>}
        {message.role === 'assistant' ? message.text && <ChatMarkdown text={message.text} origin={location.origin}
          fastkoreInstallationId={inFastkore && message.status === 'complete' ? erpAuth?.installationId : undefined}
          files={inFastkore && message.status === 'complete' && message.attachments.length ? message.attachments : undefined} /> :
          <div className="question-bubble">
            {conversation.visibility !== 'project' && message.authorId && message.authorId !== user.id && <small title={dateTooltip(message.createdAt, message.authorName ?? conversation.ownerName)}>{shortUserName(message.authorName ?? conversation.ownerName)}</small>}
            {message.specialistName && <small title="Консультант для этого запроса">@{message.specialistName.toLocaleLowerCase('ru')}</small>}
            {message.text}
          </div>}
        {!previewId && message.historyAnswer && <p className="conversation-history-answer">{message.historyAnswer}</p>}
        {!previewId && message.historyHits && (message.historyHits.length ? <ConversationMatches hits={message.historyHits}
          load={loadSourceChat} renderChat={(source,project,id)=>renderHistory(source,project,undefined,id)} />
          : <p>В доступной переписке совпадений не найдено.</p>)}
        {message.status === 'complete' && !!message.visuals?.length && <ChatVisuals visuals={message.visuals} />}
        {message.attachments.length > 0 && <div className="conversation-files">{message.attachments.map(file => {
          if (!canReadChatAttachment(file, message, conversation.ownerId, user)) {
            return <span key={file.id}><FileText size={16} />{file.name}</span>;
          }
          const url = `${chatApiBase(project, conversation.id)}/messages/${encodeURIComponent(message.id)}/files/${encodeURIComponent(file.id)}`;
          const format = previewModelFormat(file.name);
          const download = () => void action(() => downloadChatFile(url, file.name));
          if (format) return <React.Fragment key={file.id}>
            <button type="button" title="Просмотреть 3D-модель" aria-label={'Просмотреть модель ' + file.name}
              onClick={() => setModelPreview({ name: file.name, url, format })}><Box size={16} />{file.name}</button>
            <button type="button" aria-label={'Скачать ' + file.name} title={'Скачать ' + file.name}
              onClick={download}><Download size={16} /></button>
          </React.Fragment>;
          return <button type="button" key={file.id} title={'Скачать ' + file.name} onClick={download}><FileText size={16} />{file.name}</button>;
        })}</div>}
        {['error', 'cancelled', 'interrupted'].includes(message.status) && <div className="message-note">{message.status === 'error' ? 'Ошибка задания' : message.status === 'cancelled' ? 'Задание остановлено' : message.role === 'user' ? 'Доставка уточнения не подтверждена' : 'Задание прервано'}</div>}
        {message.consultedSpecialists?.length
          ? <div className="message-specialists">Консультировали · {message.consultedSpecialists.join(', ')}</div>
          : message.role === 'assistant' && message.specialistName
            ? <div className="message-specialists">Ответил · {message.specialistName}</div>
            : null}
        {message.instructionSave && <p className="instruction-save-status" data-saved={message.instructionSave !== 'not-saved'}>
          {message.instructionSave === 'saved' ? 'Сохранено в «Мои инструкции»' : message.instructionSave === 'already-saved'
            ? 'Уже есть в «Моих инструкциях»' : 'Инструкция не сохранена'}
        </p>}
        <div className="message-actions">
          {message.role === 'user' && conversation.visibility === 'project' && <span className="message-author">{message.authorName ?? (message.authorId === user.id ? user.name : conversation.ownerName) ?? 'Участник чата'}</span>}
          {message.text && <button className="workspace-icon" aria-label="Копировать сообщение" title="Копировать сообщение" onClick={() => void copyItem(message.text, message.id)}>{copied === message.id ? <Check size={14} /> : <Copy size={14} />}</button>}
          <time dateTime={message.createdAt} title={[
            dateTooltip(message.createdAt, message.role === 'user' ? message.authorName ?? (message.authorId === user.id ? user.name : conversation.ownerName) : 'Codex'),
            message.usage && 'Вход: ' + message.usage.inputTokens.toLocaleString('ru-RU') +
              ' · Кеш: ' + message.usage.cachedInputTokens.toLocaleString('ru-RU') +
              (message.usage.cachedInputTokens <= message.usage.inputTokens
                ? ' · Без кеша: ' + (message.usage.inputTokens - message.usage.cachedInputTokens).toLocaleString('ru-RU')
                : ' (данные провайдера расходятся)') +
              ' · Выход: ' + message.usage.outputTokens.toLocaleString('ru-RU'),
          ].filter(Boolean).join('\n')}>{shortDate(message.createdAt)}</time>
        </div>
      </article>)}
  </>;
  const createProjectOption = '+project';
  const showChatConsultants = !!chat && (canEdit && canEditChatDetails && (otherSpecialists.length > 0 || !!unavailableConsultant) || chatConsultants.length > 0);
  function rememberComposerFocus(event: React.MouseEvent) {
    const field = input.current;
    focusedComposer.current = event.button === 0 && field === document.activeElement &&
      event.target instanceof Element && !event.target.closest(focusControls) ? field : null;
  }
  function restoreComposerFocus(event: React.MouseEvent) {
    const field = focusedComposer.current;
    focusedComposer.current = null;
    if (!field || field !== input.current || field.disabled || event.detail === 0 || event.defaultPrevented ||
        !(event.target instanceof Element) || event.target.closest(focusControls) || window.getSelection()?.isCollapsed === false) return;
    const active = document.activeElement;
    if (active !== field && active?.contains(event.target) && !active.closest(focusControls)) field.focus({ preventScroll: true });
  }
  const linkedTarget = inFastkore && erpAuth && chat?.id === chatId && chat.fastkoreNavigation?.installationId === erpAuth.installationId
    ? chat.fastkoreNavigation : undefined;
  const linkedElsewhere = chat?.linkedToFastkore && canPostToChat && !relatedLoading && !matchesErpChat && (inFastkore || !!erpChatKey);
  const showLinkedNotice = linkedElsewhere || (chatBusy && linkedTarget && !matchesErpChat);
  const composer = <div className="bridge-composer">
    {withoutProject && <p className="composer-status">Выберите проект, чтобы продолжить чат.</p>}
    {chat && showLinkedNotice && <LinkedFastkoreNotice key={chat.id} target={linkedTarget} elsewhere={!!linkedElsewhere} />}
    {chat && !canEdit && !waitingForParticipant && !showLinkedNotice && (relatedLoading
      ? <p className="composer-status" role="status">Проверяем связь чата с открытым окном Fastkore…</p>
      : <p className="composer-status" role="alert">Чат доступен для чтения</p>)}
    {codexNotice && draftEditable && <p className="composer-status" role="status">{codexNotice} Можно подготовить черновик.</p>}
    {canReadFastkore && contextProblem && <p className="composer-status" role="alert">{contextProblem}</p>}
    {canReadFastkore && erpAuth && erpFilter && (isAssistant ? attachScreenContext : (currentErpContext.current.active || matchesErpChat || !chat?.linkedToFastkore)) &&
      <details className="composer-status">
        <summary>{erpFilter.display.complete ? 'Фильтр Fastkore' : 'Фильтр Fastkore · частично'}{erpFilter.folder && ' · ' + erpFilter.folder}</summary>
        <div style={{ overflowWrap: 'anywhere', maxHeight: '8em', overflow: 'auto' }}>{formatFilterNode(erpFilter.display.root)}</div>
      </details>}
    {!!attachments.length && !canAttachToDraft && <p className="composer-status" role="status">Удалите вложения из черновика. Агенту сейчас не разрешено их читать.</p>}
    {canReadFastkore && !messageAgent?.closedAnalysis && inFastkore && status?.toolPermissions?.reconnectReason && <p className="composer-status" role="status">{status.toolPermissions.reconnectReason}</p>}
    {canPromptForProject && projectRequested ? <p className="composer-status" role="alert">
      {projects.length || canCreateProject ? 'Выберите проект, чтобы отправить сообщение.' : 'Нет доступных проектов. Попросите администратора дать доступ к проекту.'}
    </p> : !projectId && status && !canCreateProject && !projects.length && <p className="composer-status">Для отправки администратор должен дать вам доступ к проекту.</p>}
    {agentCatalog?.projectId === projectId && chat?.agentProfileId && canEdit && !currentAgent?.available && <p className="composer-status">{currentAgent?.unavailableReason ?? 'Агент этого чата вам сейчас недоступен.'}</p>}
    {!chat?.agentProfileId && projectChat?.unavailableReason && <p className="composer-status">{projectChat.unavailableReason}</p>}
    {chatQueuedRuns.map(run => <div className="bridge-progress queued-message" key={run.id}>
      <span>{run.steeringTo ? 'Отправляется…' : 'В очереди'}</span>
      {run.queuedText && <span className="queued-message-text" title={run.queuedText}>{run.queuedText}</span>}
      {canEdit && steerTarget && run.ownerId === user.id && !run.queuedFiles && run.model === steerTarget.model &&
        <button type="button" className="workspace-icon" aria-label="Отправить сейчас" title="Отправить сейчас" disabled={pending || !!run.steeringTo} onClick={() => void action(async () => {
          const result = await post<{ result: 'accepted' | 'rejected' | 'unknown' }>('/api/runs/' + run.id + '/send-now', { targetRunId: steerTarget.id });
          if (result.result === 'rejected') throw new Error('Текущий ход не принял уточнение. Сообщение осталось в очереди.');
          setStatus(old => old && { ...old, queuedRuns: old.queuedRuns.filter(item => item.id !== run.id) });
        })}><ArrowUp size={16} aria-hidden="true" /></button>}
      {(isAdmin || canPostToChat && (chat?.visibility !== 'project' || run.ownerId === user.id)) && <button type="button" className="workspace-icon" aria-label="Отменить отправку" title="Отменить отправку" disabled={pending || !!run.steeringTo} onClick={() => void action(async () => {
        const cancelled = await post<Run>('/api/runs/' + run.id + '/cancel');
        if (cancelled.status === 'cancelled') setStatus(old => old && { ...old, queuedRuns: old.queuedRuns.filter(item => item.id !== run.id) });
      })}><X size={16} aria-hidden="true" /></button>}
    </div>)}
    {chatActiveRuns.map(run => <div className="bridge-progress" key={run.id}>
      <span role="status"><LoaderCircle size={14} className="spin" aria-hidden="true" />{run.tool
        ? <span title={run.tool}>{runToolLabel(run.tool, run.toolContext)}</span>
        : <span className="sr-only">Ответ готовится</span>}</span>
      {(isAdmin || canPostToChat && (chat?.visibility !== 'project' || run.ownerId === user.id)) && <button onClick={() => void action(async () => { await post('/api/runs/' + run.id + '/cancel'); })}><Square size={12} />Остановить</button>}
    </div>)}
    {isAssistant && inFastkore && erpAuth && currentErpContext.current.snapshot && currentErpContext.current.snapshot.view !== 'none' && <div className="composer-project fastis-context-bar">
      <button type="button" className={'fastis-screen-chip' + (attachScreenContext ? ' is-active' : '')}
        aria-pressed={attachScreenContext} disabled={pending}
        title={attachScreenContext ? 'Убрать контекст открытого экрана Fastkore' : 'Приложить открытый экран Fastkore как справочный контекст'}
        onClick={() => setAttachScreenContext(current => !current)}>
        {attachScreenContext ? <Check size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
        <span>{attachScreenContext ? 'Экран: ' : 'Приложить экран: '}{fastkoreChatTitle(currentErpContext.current.snapshot) ?? 'Открытое окно Fastkore'}</span>
        {attachScreenContext && <X size={13} aria-hidden="true" />}
      </button>
    </div>}
    {!isAssistant && (!hasMessages || withoutProject || currentAgent || availableAgents.length > 0 || showChatConsultants) && <div className="composer-project">
      {(!hasMessages || withoutProject) && <div className="composer-project-picker">
        <Folder size={17} aria-hidden="true" />
        <Select ref={projectPicker} label="Проект" placeholder="Выберите проект" value={withoutProject ? '' : projectId}
          disabled={pending || (relatedLoading && !!relatedDraftKey) || (!!chatId && !canEditChatDetails)}
          onChange={project => {
            if (project === createProjectOption) {
              projectFromComposer.current = true;
              setPanel('project');
            } else void action(() => selectComposerProject(project));
          }}
          options={[
            ...projects.map(project => ({ value: project.id, label: project.name })),
            ...(canCreateProject ? [{ value: createProjectOption, label: '+ Создать проект' }] : []),
          ]} />
      </div>}
      {currentAgent && <span className="chat-lead"><Bot size={15} aria-hidden="true" />Чат ведёт {currentAgent.name}</span>}
      {selectedProject && availableAgents.length > 0 && <Select label="Начать отдельный чат в проекте с агентом" placeholder="Начать отдельный чат"
        title="Начать отдельный чат в этом проекте" value="" disabled={pending}
        onChange={id => void newChat(projectId, false, id)}
        options={availableAgents.map(agent => ({ value: agent.id, label: agent.name }))} />}
      {showChatConsultants && <div key={'consultants:' + chat.id} className="chat-consultants">
        {chatConsultants.map(agent => <span key={agent.id} className="chat-consultant">
          <Bot size={14} aria-hidden="true" />
          {agent.name}
          {canEdit && canEditChatDetails && <button type="button" className="workspace-icon" disabled={pending}
            aria-label={'Отключить агента ' + agent.name} title="Отключить агента"
            onClick={() => void changeChatConsultants(chatConsultants.filter(item => item.id !== agent.id).map(item => item.id))}>
            <X size={13} />
          </button>}
        </span>)}
        {canEdit && canEditChatDetails && (availableConsultants.length > 0
          ? <Select className="chat-consultants-select" label="Подключить консультанта к чату" placeholder="Подключить консультанта"
            value="" disabled={pending} onChange={id => void changeChatConsultants([...chatConsultants.map(item => item.id), id])}
            options={availableConsultants.map(agent => ({ value: agent.id, label: agent.name }))} />
          : agentCatalog?.projectId === projectId && (otherSpecialists.length > 0 || unavailableConsultant) && <span className="chat-consultant-notice">
            {otherSpecialists.length ? 'Все консультанты подключены' : unavailableConsultant?.name + ' · ' + unavailableConsultant?.unavailableReason}
          </span>)}
      </div>}
    </div>}
    {waitingForParticipant && <p className="composer-status" role="status">{sharedChatWaitMessage}</p>}
    <div className="bridge-editor">
      {attachments.length > 0 && <div className="attachment-chips">{attachments.map(attachment => {
        const local = attachment.local, file = local?.file ?? attachment.previewFile;
        const isImage = !!local?.preview || Object.hasOwn(clipboardImageExtensions, file?.type ?? '') || /\.(?:png|jpe?g|webp|gif)$/i.test(attachment.name);
        return <span key={attachment.id} className={isImage ? 'draft-image-tile' : undefined} title={isImage ? attachment.name : undefined}>
          {isImage ? <DraftImageThumb name={attachment.name} file={file} preview={local?.preview} open={setScreenshotPreview}
            sourceUrl={!file && chatId ? chatApiBase(projectId, chatId) + '/files/' + encodeURIComponent(attachment.id) : undefined} /> : <FileText size={14} />}
          {!isImage && attachment.name}<button type="button" className={isImage ? 'draft-image-remove' : undefined}
            title={isImage ? 'Убрать изображение' : undefined} aria-label={'Убрать ' + attachment.name} disabled={!!local && pending}
            onClick={() => setFiles(old => ({ ...old, [draftSlot]: (old[draftSlot] ?? []).filter(item => item.id !== attachment.id) }))}><X size={13} /></button>
        </span>;
      })}</div>}
      <ComposerInput key={specialistKey} input={input} draft={dictating ? withSpokenText(voicePreview.text) : draft} dictating={dictating} suggestion={dictating ? undefined : nextQuestion}
        placeholder={isAssistant ? (hasMessages ? 'Продолжить разговор с Финистом…' : 'Спросите Финиста о заказах, бухгалтерии, сотрудниках или регламентах…') : (hasMessages ? 'Продолжить разговор…' : 'Напишите сообщение…')}
        editable={draftEditable} pickerEnabled={!dictating && !isAssistant && draftEditable && !pending && (chatId ? canEdit : !!selectedProject)}
        agents={otherSpecialists} specialistId={specialistId}
        onDraft={text => setDrafts(old => ({ ...old, [draftSlot]: text }))}
        onSpecialist={id => setSpecialists(old => ({ ...old, [specialistKey]: id }))}
        onPaste={event => {
          const clipboard = event.clipboardData;
          const images = Array.from(clipboard.items)
            .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
            .flatMap(item => { const file = item.getAsFile(); return file ? [file] : []; });
          const list = images.length ? images : Array.from(clipboard.files).filter(file => file.type.startsWith('image/'));
          if (!list.length) return;
          event.preventDefault();
          if (!canPickFiles) { setError('Сейчас нельзя прикрепить изображение к этому сообщению.'); return; }
          if (list.some(file => !Object.hasOwn(clipboardImageExtensions, file.type))) {
            setError('Вставьте изображение в формате PNG, JPG, WebP или GIF.');
            return;
          }
          void attachFiles(list.map((file, index) => new File([file], `Скриншот-${requestId()}-${index + 1}.${clipboardImageExtensions[file.type]}`, { type: file.type })));
        }}
        phone={phone} onSend={() => void send()} controls={pickerButton => <div className="bridge-editor-controls">
        <input type="file" multiple ref={fileInput} onChange={e => {
          const list = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          void attachFiles(list);
        }} />
        <button type="button" className="workspace-icon" title={canAttachToDraft ? 'Прикрепить файл' : 'Агенту не разрешено читать вложения'} aria-label="Прикрепить файл" onClick={() => fileInput.current?.click()} disabled={!canPickFiles}><Plus size={19} /></button>
        {showScreenshot && <button type="button" className="workspace-icon" aria-label="Приложить скриншот" aria-busy={screenshotSlot === draftSlot}
          title={screenshotSlot !== undefined ? 'Fastkore делает скриншот…' : canAttachToDraft ? 'Приложить скриншот' : 'Агенту не разрешено читать вложения'}
          disabled={!canAttachToDraft || pending || screenshotSlot !== undefined} onClick={captureScreenshot}>
          {screenshotSlot === draftSlot ? <LoaderCircle size={18} className="spin" aria-hidden="true" /> : <Camera size={18} aria-hidden="true" />}
        </button>}
        {pickerButton}
        <ChatAccessPopover writable={writeMode} compact={phone}>{renderChatAccess()}</ChatAccessPopover>
        <div className="composer-actions">
          <ModelPicker key={status?.cli?.accountId} phone={phone} request={api} unavailableReason={codexNotice} revision={status?.codexLimitsRevision}
            model={chatModel} options={chatModels} effort={chatModel.startsWith('glm') && chatReasoning === 'medium' ? 'high' : chatReasoning}
            levels={chatReasoningOptions} disabled={(!chatDraftSettings && (!canEdit || !canEditChatDetails)) || chatBusy || pending || modelsLoading}
            onModel={model => void changeChatSettings({ model })} onEffort={reasoningEffort => {
              const model = chatChoices.variants.get(reasoningEffort);
              void changeChatSettings(model ? { model } : { reasoningEffort });
            }} />
          {canDictate && <VoiceDictation key={JSON.stringify([user.id, projectId, draftSlot, messageAgent?.id])} canSend={canSend && !pending}
            transcribe={async (wav, signal) => {
              const data = new FormData();
              data.append('file', wav, 'dictation.wav');
              const query = new URLSearchParams();
              if (projectId) query.set('projectId', projectId);
              if (chatId) query.set('chatId', chatId);
              return (await api<{ text: string }>('/api/dictation?' + query, { method: 'POST', body: data, signal })).text;
            }} onPreview={text => setVoicePreview(old => text === null
              ? (old?.slot === draftSlot ? undefined : old) : { slot: draftSlot, text })}
            onText={(text, shouldSend) => {
              const content = withSpokenText(text);
              setDrafts(old => ({ ...old, [draftSlot]: content }));
              if (shouldSend) void send(content);
              if (!shouldSend) requestAnimationFrame(() => input.current?.focus());
            }} onError={fail} />}
          <button className="bridge-send" aria-label={chatBusy ? 'Добавить в очередь' : 'Отправить вопрос'}
            title={codexNotice || (canPromptForProject ? 'Выбрать проект' : chatBusy ? 'В очередь' : 'Отправить') + (phone ? '' : ' · Enter')}
            onClick={() => void send()} disabled={dictating || (!canSend && !canPromptForProject) || !draft.trim() || pending || screenshotSlot === draftSlot}><ArrowUp size={18} /></button>
        </div>
      </div>} />
    </div>
    {!chatId && !isAssistant && canCreate && <button className="empty-new-chat" onClick={() => void newChat()}><SquarePen size={15} />Создать чат</button>}
  </div>;

  const renameAction = chat && canEditChatDetails && <button type="button" className="workspace-icon chat-rename-button"
    aria-label="Переименовать чат" title="Переименовать чат" disabled={pending} onClick={() => {
      setError('');
      setRenameDraft({ projectId, chatId: chat.id, title: chat.title });
      setPanel('rename-chat');
    }}><Pencil size={15} /></button>;
  const toolbar = <>
    {chat && !isAssistant && <div className="chat-access" title={dateTooltip(chat.updatedAt, chat.ownerName)}>
      {phone && <span className="phone-action-caption">Видимость чата</span>}
      {canEditChatDetails && !withoutProject ? <Select label="Видимость чата" value={chat.visibility ?? 'private'} disabled={pending || chatBusy}
        onChange={visibility => {
          if (visibility === 'project' && chat.visibility !== 'project') { setError(''); setPanel('share-chat'); }
          else if (visibility === 'private') void changeVisibility('private');
        }}
        options={[{ value: 'private', label: 'Личный' }, { value: 'project', label: 'Общий' }]} />
        : <span><LockKeyhole size={13} />{chat.visibility === 'project' ? 'Общий' : 'Личный'}</span>}
    </div>}
    {chat && isAdmin && !isAssistant && !matchesErpChat && !chat.archivedAt && <button type="button" className="workspace-icon chat-archive-button" aria-label="Перенести чат в архив" title="Перенести чат в архив"
      disabled={pending || chatBusy} onClick={() => void archiveChat()}><Archive size={17} /></button>}
    {chat && !isAssistant && <button type="button" className="workspace-icon" title="Файлы чата" aria-label="Файлы чата"
      onClick={() => setPanel('chat-files')}><Folder size={18} /></button>}
    {isAssistant && <div className="related-chat-actions">
      <button type="button" className="workspace-icon" title="Закрытые чаты Финиста" aria-label="Закрытые чаты Финиста"
        disabled={pending} onClick={() => { setError(''); setPanel('assistant-archive'); }}><History size={18} /></button>
      {chat && <button type="button" className="workspace-icon" aria-label="Новая тема с Финистом" title="Новая тема с Финистом"
        disabled={pending} onClick={startAssistantTopic}><SquarePen size={17} /></button>}
      {chat && !chat.archivedAt && <button type="button" className="workspace-icon chat-archive-button" aria-label="Перенести чат в архив" title="Перенести чат в архив"
        disabled={pending || chatBusy} onClick={() => void archiveChat()}><Archive size={17} /></button>}
      {chat && <button type="button" className="workspace-icon" title="Файлы чата" aria-label="Файлы чата"
        onClick={() => setPanel('chat-files')}><Folder size={18} /></button>}
    </div>}
    {erpChatKey && !isAssistant && <div className="related-chat-actions">
      <button type="button" className="workspace-icon" title="Связанные чаты" aria-label="Связанные чаты" onClick={() => { setError(''); setPanel('related'); }}><History size={18} /></button>
      {canReset && <button type="button" className="workspace-icon" title="Очистить чат" aria-label="Очистить чат"
        disabled={pending || chatBusy} onClick={() => { setError(''); setPanel('reset-chat'); }}><Eraser size={17} /></button>}
      {!sharedContextHistory && <button type="button" className="workspace-icon" title="Создать новый чат по этому контексту" aria-label="Создать новый чат по этому контексту"
        disabled={pending || relatedLoading || !projectChatAvailable || (!projectId && !canCreateProject)} onClick={() => void newChat(projectId, true)}><SquarePen size={17} /></button>}
    </div>}
    {phone && <span className="phone-scale-label">Масштаб интерфейса</span>}
    <Select className="workspace-scale" label="Масштаб интерфейса" title="Масштаб интерфейса"
      value={String(interfaceScale)} disabled={savingScale} onChange={value => void changeInterfaceScale(Number(value) as InterfaceScale)}
      options={interfaceScales.map(scale => ({ value: String(scale), label: scale + '%' }))} />
    {inFastkore && <button type="button" className="workspace-icon" aria-label="Обновить панель"
      title="Обновить панель (F5)" aria-keyshortcuts="F5 Control+F5" disabled={refreshDisabled} onClick={refreshPanel}>
      <RefreshCw size={16} aria-hidden="true" />
    </button>}
    {themeButton}
  </>;
  const sidebar = (!phone || sidebarOpen) && <aside id="workspace-sidebar" className={'workspace-sidebar' + (sidebarOpen ? ' is-open' : '') + (sidebarCollapsed ? ' is-collapsed' : '')} aria-label="Боковая панель">
      {!phone && <div className="workspace-brand"><span className="workspace-mark"><Terminal size={16} /></span><b>Agentic Platform</b>
        <button ref={sidebarCollapseButton} type="button" className="workspace-icon workspace-sidebar-toggle workspace-sidebar-collapse"
          aria-label="Свернуть боковую панель" title="Свернуть боковую панель" aria-controls="workspace-sidebar" aria-expanded="true"
          onClick={() => changeSidebarCollapsed(true)}><PanelLeftClose size={18} /></button>
        <button type="button" className="workspace-icon workspace-mobile-close" aria-label="Закрыть боковую панель" onClick={() => setSidebarOpen(false)}><X size={18} /></button>
      </div>}
      {assistantAvailable && (() => {
        const pinnedAssistant = assistantChats.filter(item => item.pinned);
        const recentAssistant = assistantChats.filter(item => !item.pinned);
        const visibleAssistant = [...pinnedAssistant, ...(showAll[assistantProjectId] ? recentAssistant : recentAssistant.slice(0, 5))];
        const assistantRunning = assistantChats.some(item => runningChats.has(item.id));
        const assistantUnread = assistantChats.some(item => !!status?.unreadChatReplies?.[item.id] && (!pageVisible || item.id !== chatId));
        return <div className="fastis-nav">
          <div className="project-line fastis-line">
            <button type="button" className="workspace-row fastis-entry"
              aria-current={isAssistant && !chatId ? 'page' : undefined}
              aria-expanded={assistantChats.length ? assistantExpanded : undefined}
              aria-controls={assistantChats.length ? 'chats-fastis' : undefined}
              onClick={() => openAssistant()}>
              <img src={assistantIconSrc} alt="" className="fastis-avatar-sm" />
              <span>{assistantName}</span>
              {(assistantRunning || assistantUnread) && <span className="fastis-entry-state" aria-hidden="true">
                {assistantRunning ? <LoaderCircle size={13} className="spin" /> : <span className="chat-row-unread-dot" />}
              </span>}
              {assistantChats.length > 0 && (assistantExpanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />)}
            </button>
            <button type="button" className="workspace-icon fastis-new-chat" title="Закрытые чаты Финиста" aria-label="Закрытые чаты Финиста"
              disabled={pending} onClick={() => { setError(''); setSidebarOpen(false); setPanel('assistant-archive'); }}><History size={16} /></button>
            <button type="button" className="workspace-icon fastis-new-chat" title="Новая тема с Финистом" aria-label="Новая тема с Финистом"
              disabled={pending} onClick={startAssistantTopic}><SquarePen size={16} /></button>
          </div>
          {assistantExpanded && assistantChats.length > 0 && <div className="project-chat-list fastis-chat-list" id="chats-fastis">
            {visibleAssistant.map((item, index) => {
              const running = runningChats.has(item.id);
              const unread = !!status?.unreadChatReplies?.[item.id] && (!pageVisible || item.id !== chatId);
              return <React.Fragment key={item.id}>
                {pinnedAssistant.length > 0 && index === pinnedAssistant.length && <hr className="project-chat-divider" />}
                <div className="chat-row-container">
                  <button type="button" className="workspace-row chat-row" aria-current={isAssistant && item.id === chatId ? 'page' : undefined}
                    aria-description={running ? 'Выполняется' : unread ? 'Непрочитанный ответ' : undefined}
                    onClick={() => openAssistant(item.id)} title={chatTooltip(item)}>
                    {(running || unread) && <span className="chat-row-state" aria-hidden="true">
                      {running ? <LoaderCircle size={13} className="spin" /> : <span className="chat-row-unread-dot" />}
                    </span>}
                    <span>{item.title}</span>
                    {item.pinned && <Pin size={13} className="chat-row-pin" aria-label="Закреплённый чат" />}
                    <span className="chat-row-time"><time dateTime={item.updatedAt}>{shortDate(item.updatedAt)}</time></span>
                  </button>
                  <div className="chat-row-actions">
                    <button type="button" className="workspace-icon" title={item.pinned ? 'Открепить чат' : 'Закрепить чат'}
                      aria-label={(item.pinned ? 'Открепить чат «' : 'Закрепить чат «') + item.title + '»'} aria-pressed={!!item.pinned}
                      disabled={pending} onClick={() => void toggleChatPin(assistantProjectId, item)}><Pin size={14} /></button>
                    <button type="button" className="workspace-icon" title={item.messageCount === 0 ? 'Удалить пустой чат' : 'Архивировать чат'}
                      aria-label={(item.messageCount === 0 ? 'Удалить пустой чат «' : 'Архивировать чат «') + item.title + '»'}
                      disabled={pending || [...activeRuns, ...queuedRuns].some(run => run.projectId === assistantProjectId && run.chatId === item.id)}
                      onClick={() => void (item.messageCount === 0 ? deleteEmptyChat(assistantProjectId, item.id) : archiveChat(assistantProjectId, item.id))}>
                      {item.messageCount === 0 ? <Trash2 size={14} /> : <Archive size={14} />}</button>
                  </div>
                </div>
              </React.Fragment>;
            })}
            {recentAssistant.length > 5 && <button className="workspace-row show-chats" onClick={() => setShowAll(old => ({ ...old, [assistantProjectId]: !old[assistantProjectId] }))}>{showAll[assistantProjectId] ? 'Свернуть' : 'Показать ещё'}</button>}
            <button type="button" className="workspace-row show-chats" onClick={() => { setError(''); setSidebarOpen(false); setPanel('assistant-archive'); }}><Archive size={13} aria-hidden="true" />Закрытые чаты</button>
          </div>}
        </div>;
      })()}
      <div className="projects-heading">
        <button type="button" className="workspace-row projects-toggle" aria-expanded={projectsExpanded} aria-controls="workspace-projects" onClick={() => {
          const expanded = !projectsExpanded;
          setProjectsExpanded(expanded);
          localStorage.setItem('bridge-projects-collapsed', expanded ? '0' : '1');
        }}>
          {projectsExpanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
          <span>Проекты</span>
        </button>
        <button className="workspace-icon" onClick={openSearch} aria-label="Найти проект или чат" title="Поиск"><Search size={16} /></button>
        {canCreateProject && <button className="workspace-icon" onClick={() => setPanel('project')} aria-label="Добавить проект" title="Добавить проект"><Plus size={18} /></button>}
      </div>
      <nav id="workspace-projects" className="project-tree" aria-label="Проекты и чаты" hidden={!projectsExpanded}>
        {navigationGroups.map(project => {
          const unassignedGroup = project.id === unassignedGroupId;
          const open = openProjects[project.id] ?? (unassignedGroup || project.id === projectId);
          const list = open ? navigationChats(project.id) : [];
          const pinned = list.filter(item => item.pinned);
          const recent = list.filter(item => !item.pinned);
          const visible = [...pinned, ...(showAll[project.id] ? recent : recent.slice(0, 5))];
          const canManageProject = canManageProjects && !unassignedGroup;
          const newChatDisabled = pending || (project.id === projectId && !projectChatAvailable);
          const projectRow = <button className="workspace-row project-row" onClick={() => toggleProject(project.id)} aria-expanded={open}
            aria-controls={'chats-' + project.id} title={project.name}>
            <Folder size={14} /><span>{project.name}</span>{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>;
          return <div key={project.id} className="project-group">
            <div className="project-line">
              {inFastkore && project.canRename ? <FastkoreProjectRename name={project.name} save={name => saveProjectName(project.id, name)}>
                {projectRow}
              </FastkoreProjectRename> : projectRow}
              {!canManageProject && !unassignedGroup && (project.canRename || project.instructions) && <button type="button" className="workspace-icon"
                title="Инструкция проекта" aria-label={'Инструкция проекта ' + project.name}
                onClick={() => { setProjectActionTarget(project); setPanel('project-instructions'); }}><FileText size={15} /></button>}
              {!canManageProject && !unassignedGroup && <button className="workspace-icon project-new-chat" title="Новый чат в проекте" aria-label={'Новый чат в проекте ' + project.name} disabled={newChatDisabled} onClick={() => void newChat(project.id, false)}><SquarePen size={17} /></button>}
              {canManageProject && <details className="project-actions" onBlur={e => {
                if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
              }} onKeyDown={e => {
                if (e.key === 'Escape') {
                  e.currentTarget.open = false;
                  e.currentTarget.querySelector('summary')?.focus();
                }
              }}>
                <summary className="workspace-icon" aria-label={'Действия проекта ' + project.name} title="Действия проекта"><EllipsisVertical size={16} /></summary>
                <div className="project-actions-menu">
                  <button type="button" className="workspace-row" disabled={newChatDisabled} onClick={event => {
                    event.currentTarget.closest('details')?.removeAttribute('open');
                    void newChat(project.id, false);
                  }}><SquarePen size={15} />Новый чат</button>
                  <button type="button" className="workspace-row" onClick={event => openProjectSettings(project, event.currentTarget)}><Settings2 size={15} />Настроить проект</button>
                </div>
              </details>}
            </div>
            {open && <div className="project-chat-list" id={'chats-' + project.id}>
              {visible.map((item, index) => {
                const running = runningChats.has(item.id);
                const unread = !!status?.unreadChatReplies?.[item.id] && (!pageVisible || item.id !== chatId);
                return <React.Fragment key={item.id}>
                {pinned.length > 0 && index === pinned.length && <hr className="project-chat-divider" />}
                <div className="chat-row-container">
                  <button type="button" className="workspace-row chat-row" aria-current={item.id === chatId ? 'page' : undefined}
                    aria-description={running ? 'Выполняется' : unread ? 'Непрочитанный ответ' : undefined}
                    onClick={() => navigateWorkspace(item.projectId, item.id)} title={chatTooltip(item)}>
                    {(running || unread) && <span className="chat-row-state" aria-hidden="true">
                      {running ? <LoaderCircle size={13} className="spin" /> : <span className="chat-row-unread-dot" />}
                    </span>}
                    <span>{item.title}</span>
                    {item.pinned && <Pin size={13} className="chat-row-pin" aria-label="Закреплённый чат" />}
                    <span className="chat-row-time"><time dateTime={item.updatedAt}>{shortDate(item.updatedAt)}</time></span>
                  </button>
                  <div className="chat-row-actions">
                    <button type="button" className="workspace-icon" title={item.pinned ? 'Открепить чат' : 'Закрепить чат'}
                      aria-label={(item.pinned ? 'Открепить чат «' : 'Закрепить чат «') + item.title + '»'} aria-pressed={!!item.pinned}
                      disabled={pending} onClick={() => void toggleChatPin(item.projectId, item)}><Pin size={14} /></button>
                    {(isAdmin || item.ownerId === user.id && item.messageCount === 0) && <button type="button" className="workspace-icon" title={item.messageCount === 0 ? 'Удалить пустой чат' : 'Архивировать чат'} aria-label={(item.messageCount === 0 ? 'Удалить пустой чат «' : 'Архивировать чат «') + item.title + '»'}
                      disabled={pending || [...activeRuns, ...queuedRuns].some(run => run.projectId === item.projectId && run.chatId === item.id)}
                      onClick={() => void (item.messageCount === 0 ? deleteEmptyChat(item.projectId, item.id) : archiveChat(item.projectId, item.id))}>
                      {item.messageCount === 0 ? <Trash2 size={14} /> : <Archive size={14} />}</button>}
                  </div>
                </div>
                </React.Fragment>;
              })}
              {recent.length > 5 && <button className="workspace-row show-chats" onClick={() => setShowAll(old => ({ ...old, [project.id]: !old[project.id] }))}>{showAll[project.id] ? 'Свернуть' : 'Показать ещё'}</button>}
            </div>}
          </div>;
        })}
      </nav>
      {(isAdmin || erpAuth) && <div className="archive-nav"><button type="button" className="workspace-row" onClick={() => { setSidebarOpen(false); setPanel('archive'); }}>
        <Archive size={17} aria-hidden="true" />Архив чатов
      </button></div>}
      <div className="workspace-account">
        {canManageSettings ? <details ref={accountMenu} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
          onKeyDown={e => { if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary')?.focus(); } }}>
          <summary className="workspace-row account-row" title={user.name}><span className="account-initial">{user.name.trim()[0]?.toUpperCase()}</span><span>{shortUserName(user.name)}</span><ChevronDown size={14} /></summary>
          <div className="account-actions">
            <button className="workspace-row" onClick={showSettings}><Settings2 size={17} />Настройки</button>
            <button className="workspace-row" onClick={logout}><LogOut size={17} />Выйти</button>
          </div>
        </details> : inFastkore && erpAuth?.canOpenBrowserSettings && isAdmin ? <div className="workspace-row account-row fastkore-account-actions">
          <span className="account-initial">{user.name.trim()[0]?.toUpperCase()}</span><span className="fastkore-account-name">{shortUserName(user.name)}</span>
          <FastkoreBrowserSettingsButton />
          <button type="button" className="workspace-icon" aria-label="Личные настройки" title="Личные настройки" onClick={showSettings}><Settings2 size={16} aria-hidden="true" /></button>
        </div> : <button type="button" className="workspace-row account-row" aria-label="Настройки" title="Настройки" onClick={showSettings}>
          <span className="account-initial">{user.name.trim()[0]?.toUpperCase()}</span><span>{shortUserName(user.name)}</span><Settings2 size={16} aria-hidden="true" />
        </button>}
      </div>
      <SidebarResizeHandle />
    </aside>;
  return <div className="workspace-shell" data-phone={phone ? '' : undefined} data-theme={theme} data-fastkore={inFastkore ? '' : undefined}
    style={{ '--interface-scale': interfaceScale / 100 } as React.CSSProperties}
    onMouseDownCapture={rememberComposerFocus} onClick={restoreComposerFocus}>
    {phone ? sidebarOpen && <WorkspaceDialog title="Проекты и чаты" className="phone-navigation" close={() => setSidebarOpen(false)}>
      {sidebar}
    </WorkspaceDialog> : <>
      {sidebarOpen && <button className="workspace-scrim" aria-label="Закрыть навигацию" onClick={() => setSidebarOpen(false)} />}
      {sidebar}
    </>}
    <ChatFileDrop enabled={canPickFiles && !panel} onFiles={list => void attachFiles(list)} onError={setError}>
      <header className="workspace-top">
        {sidebarCollapsed && <button ref={sidebarExpandButton} type="button" className="workspace-icon workspace-sidebar-toggle"
          aria-controls="workspace-sidebar" aria-expanded="false" aria-label="Развернуть боковую панель" title="Развернуть боковую панель"
          onClick={() => changeSidebarCollapsed(false)}><PanelLeftOpen size={18} /></button>}
        <button type="button" className="workspace-icon workspace-mobile-toggle" onClick={() => setSidebarOpen(true)}
          aria-label="Открыть проекты" aria-controls="workspace-sidebar" aria-expanded={sidebarOpen}><Menu size={20} /></button>
        {(chat || phone) && <div className="workspace-chat-title">
          {isAssistant ? <img src={assistantIconSrc} alt={assistantName} className="fastis-avatar-header" />
            : <Folder size={17} aria-label={withoutProject ? unassignedChatsLabel : selectedProject?.name} />}
          <h1 title={chat ? chatTooltip(chat) : undefined}>{chat?.title || (isAssistant ? assistantName : selectedProject?.name || 'Проекты')}</h1>
          {!phone && renameAction}
        </div>}
        {phone ? <button type="button" className="workspace-icon phone-actions-trigger" aria-label="Действия чата"
          aria-haspopup="dialog" onClick={() => setPanel('chat-actions')}><EllipsisVertical size={20} /></button> : toolbar}
      </header>
      {!embedded && chat?.erpContext && <div className="workspace-context">{chat.erpContext.entityType} / {chat.erpContext.entityId}</div>}
      {error && error !== sharedChatWaitMessage && !panel && <div className="workspace-error" role="alert"><span>{error}</span><button className="workspace-icon" onClick={() => setError('')} aria-label="Закрыть ошибку"><X size={17} /></button></div>}
      {reconnecting && !error && !panel && <p className="workspace-connection-status" role="status">Восстанавливаем связь с сервером…</p>}
      {hasMessages && chat ? <>
        <div ref={scroll} className="conversation-scroll" onScroll={() => { const el = scroll.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}>
          <div className="conversation-lane conversation-history">
            {renderHistory(chat, projectId)}
            <div ref={end} />
          </div>
        </div>
        <div className="conversation-lane conversation-footer">{composer}</div>
      </> : <div className="workspace-welcome">
        {isAssistant ? <div className="fastis-welcome-header">
          <img src={assistantIconSrc} alt={assistantName} className="fastis-avatar-welcome" />
          <h2>{assistantName}</h2>
          <p className="fastis-welcome-subtitle">Общесистемный помощник по Fastkore и регламентам компании</p>
        </div> : <h2>{relatedDraftKey && !chatId ? fastkoreChatTitle(currentErpContext.current.snapshot) ?? 'Новый чат'
          : selectedProject ? 'Новый чат' : 'Выберите проект'}</h2>}
        {composer}
      </div>}
    </ChatFileDrop>
    {phone && panel === 'chat-actions' && <WorkspaceDialog title="Действия чата" className="phone-chat-actions" close={closePanel}>
      <div className="phone-toolbar" onClick={event => {
        if ((event.target as Element).closest('button:not([role="combobox"])')) {
          setPanel(current => current === 'chat-actions' ? null : current);
        }
      }}>
        {renameAction}
        {toolbar}
      </div>
    </WorkspaceDialog>}
    {panel === 'chat-files' && chat && <ChatFilesDialog projectId={projectId} chatId={chat.id} request={api} close={closePanel}
      canAttach={!!canAttachToDraft && attachments.length < maxDraftAttachments} busy={chatBusy} download={downloadChatFile}
      attach={file => setFiles(old => ({ ...old, [draftSlot]: [...(old[draftSlot] ?? []).filter(item => item.id !== file.id), file] }))}
      changed={async fileId => {
        setFiles(old => ({ ...old, [draftSlot]: (old[draftSlot] ?? []).filter(file => file.id !== fileId && file.local?.uploaded?.id !== fileId) }));
        const updated = await api<ChatView>(chatApiBase(projectId, chat.id));
        if (selected.current.projectId === projectId && selected.current.chatId === chat.id) setChat(updated);
      }} />}
    {screenshotPreview && <WorkspaceDialog title={screenshotPreview.name} className="draft-screenshot-dialog" close={() => setScreenshotPreview(undefined)}>
      <img src={screenshotPreview.preview} alt={screenshotPreview.name} />
    </WorkspaceDialog>}
    {modelPreview && <WorkspaceDialog title={modelPreview.name} className="chat-model-dialog" close={() => setModelPreview(undefined)}>
      <Suspense fallback={<p className="chat-model-status" role="status">Загружаем просмотр…</p>}>
        <ChatModelPreview key={modelPreview.url} url={modelPreview.url} format={modelPreview.format} request={api<Blob>} />
      </Suspense>
    </WorkspaceDialog>}
    {panel === 'share-chat' && chat && <WorkspaceDialog title="Сделать чат общим?" className="workspace-chat-rename chat-share-dialog"
      close={dismissChatShare}>
      <p>Участники проекта смогут читать всю историю чата «{chat.title}» и отправлять в него сообщения.</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="settings-dialog-actions">
        <button type="button" className="secondary" data-dialog-focus disabled={pending} onClick={dismissChatShare}><X size={16} aria-hidden="true" />Отмена</button>
        <button type="button" className="primary" disabled={pending || chatBusy || !canEditChatDetails || withoutProject}
          onClick={() => void changeVisibility('project')}><Check size={16} aria-hidden="true" />Сделать общим</button>
      </div>
    </WorkspaceDialog>}
    {panel === 'rename-chat' && renameDraft && <WorkspaceDialog title="Редактировать чат" className="workspace-chat-rename" close={closePanel}>
      <form onSubmit={e => { e.preventDefault(); void renameChat(); }}>
        <label htmlFor="chat-title">Название чата</label>
        <input id="chat-title" data-dialog-focus required maxLength={120} value={renameDraft.title}
          onFocus={e => e.currentTarget.select()} onChange={e => setRenameDraft({ ...renameDraft, title: e.target.value })} />
        <label htmlFor="chat-project">Проект</label>
        <Select id="chat-project" className="settings-select" label="Проект"
          value={renameDraft.destinationId ?? renameDraft.projectId} disabled={pending}
          onChange={destinationId => setRenameDraft({ ...renameDraft, destinationId })}
          options={[
            ...(renameDraft.projectId === assistantProjectId ? [{ value: assistantProjectId, label: assistantName, image: assistantIconSrc }] : []),
            ...(renameDraft.projectId !== assistantProjectId && !projects.some(project => project.id === renameDraft.projectId) ? [{ value: renameDraft.projectId, label: unassignedChatsLabel, icon: Folder }] : []),
            ...projects.map(project => ({ value: project.id, label: project.name, icon: Folder })),
          ]} />
        {error && <div className="inline-error" role="alert">{error}</div>}
        <div className="settings-dialog-actions">
          <button type="button" className="secondary" onClick={closePanel} disabled={pending}><X size={16} aria-hidden="true" />Отмена</button>
          <button type="submit" className="primary" disabled={pending || !renameDraft.title.trim()}><Save size={16} aria-hidden="true" />Сохранить</button>
        </div>
      </form>
    </WorkspaceDialog>}
    {panel === 'reset-chat' && canReset && <WorkspaceDialog title="Очистить чат?" className="workspace-chat-rename" close={() => { if (!pending) closePanel(); }}>
      <p>Текущий чат сохранится в архиве. Здесь откроется пустой чат.</p>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="settings-dialog-actions">
        <button type="button" className="secondary" data-dialog-focus disabled={pending} onClick={closePanel}><X size={16} aria-hidden="true" />Отмена</button>
        <button type="button" className="primary" disabled={pending || chatBusy} onClick={() => void resetChat()}><Eraser size={16} aria-hidden="true" />Очистить чат</button>
      </div>
    </WorkspaceDialog>}
    {panel === 'archive' && (isAdmin || erpAuth) && <ChatArchiveDialog request={api} close={closePanel} renderChat={renderHistory} manage={isAdmin}
      onOpenChat={(project, id) => { closePanel(); if (project === assistantProjectId) openAssistant(id); else navigateWorkspace(project, id); }}
      onRestore={project => (project === assistantProjectId || projects.some(item => item.id === project) ? loadChats(project) : api<UnassignedChatSummary[]>(unassignedChatsUrl).then(setUnassignedChats)).catch(fail)} />}
    {panel === 'assistant-archive' && assistantAvailable && <ChatArchiveDialog assistantOnly request={api} close={closePanel} renderChat={renderHistory} manage={isAdmin}
      onOpenChat={(_project, id) => { closePanel(); openAssistant(id); }}
      onRestore={() => loadChats(assistantProjectId).catch(fail)} />}
    {relatedPanelOpen && erpChatKey && <WorkspaceDialog title="Связанные чаты" className="related-chats-dialog" close={closePanel}>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {relatedLoading ? <SettingsSpinner label="Загрузка чатов…" /> : <div className="archive-list">
        {relatedChats?.list.map(item => <button type="button" className="workspace-row archive-row" key={item.id} aria-current={item.id === chatId ? 'page' : undefined}
          onClick={() => { navigateToRelated(item); closePanel(); }} title={chatTooltip(item)}><span><strong>{item.title}</strong><small>{item.parent ? 'Исходный чат · ' : ''}{item.projectName}</small></span>
          <time dateTime={item.updatedAt}>{shortDate(item.updatedAt)}</time></button>)}
        {!relatedChats?.list.length && !error && <p className="help">По этой карточке или списку пока нет чатов.</p>}
      </div>}
      {projectId && (!sharedContextHistory || !relatedChats?.list.some(item => item.contextMatches !== false)) && <div className="archive-actions related-dialog-actions"><button type="button" className="secondary" disabled={pending || relatedLoading || !projectChatAvailable}
        onClick={() => void newChat(projectId, true)}><SquarePen size={16} />Создать новый чат</button></div>}
    </WorkspaceDialog>}
    {panel === 'search' && <WorkspaceDialog title="Поиск" className="workspace-search" close={closePanel}>
      <form onSubmit={e=>{ e.preventDefault(); if(searchQuery.trim()) setHistoryLookup({query:searchQuery.trim().slice(0,320),userId:user.id,contextVersion}); }}>
        <input type="search" aria-label="Поиск по проектам и чатам" placeholder="Поиск по проектам и чатам" value={searchQuery}
          onChange={e=>{ setSearchQuery(e.target.value); setHistoryLookup(undefined); }} autoFocus />
        <button type="submit" className="secondary" disabled={!searchQuery.trim() || historyPending}>Поиск по переписке</button>
      </form>
      {error && <div className="inline-error" role="alert">{error}</div>}
      <div className="search-results">
        {historyLookup?.userId===user.id && historyLookup.contextVersion===contextVersion && <ConversationMatches hits={historyResults} load={loadSourceChat} renderChat={(source,project,id)=>renderHistory(source,project,undefined,id)} />}
        {searchable.map(({ project, matchingChats }) => <div key={project.id}>
          {project.id === unassignedGroupId ? <div className="workspace-row search-project"><Folder size={16} />{project.name}</div> :
            project.id === assistantProjectId ? <button className="workspace-row search-project" onClick={() => { openAssistant(); closePanel(); }}><img src={assistantIconSrc} alt="" className="fastis-avatar-sm" />{project.name}</button> :
            <button className="workspace-row search-project" onClick={() => { navigateWorkspace(project.id); closePanel(); }}><Folder size={16} />{project.name}</button>}
          {matchingChats.map(item => <button key={item.id} className="workspace-row chat-row" title={chatTooltip(item)} onClick={() => { if (item.projectId === assistantProjectId) openAssistant(item.id); else navigateWorkspace(item.projectId, item.id); closePanel(); }}><span>{item.title}</span><time dateTime={item.updatedAt}>{shortDate(item.updatedAt)}</time></button>)}
        </div>)}
        {(searchLoading || historyPending) && <SettingsSpinner inline label="Загрузка…" />}
        {!searchLoading && !historyPending && !historyResults.length && !searchable.length && <p className="composer-status">Ничего не найдено</p>}
      </div>
    </WorkspaceDialog>}
    {panel === 'project' && canCreateProject && <WorkspaceDialog title="Новый проект" className="workspace-project-form workspace-chat-rename" close={closePanel}>
      <form onSubmit={e => { e.preventDefault(); const instructions = new FormData(e.currentTarget).get('instructions'); void action(async () => {
        const selectForChat = projectFromComposer.current || (!!relatedDraftKey && !chatId);
        const previous = selected.current, navigation = contextNavigation.current;
        const p = await post<ProjectSummary>('/api/projects', { name: projectName.trim(), instructions });
        setProjects(await api('/api/projects'));
        closePanel(); setProjectName('');
        if (selected.current.projectId !== previous.projectId || selected.current.chatId !== previous.chatId ||
          contextNavigation.current !== navigation) return;
        if (selectForChat) await selectComposerProject(p.id);
        else navigateTo(p.id);
      }); }}>
        <label htmlFor="project-name">Название проекта</label>
        <input id="project-name" data-dialog-focus placeholder="Введите название" value={projectName}
          onChange={e => setProjectName(e.target.value)} required maxLength={100} />
        <label htmlFor="new-project-instructions">Инструкция проекта (необязательно)</label>
        <textarea id="new-project-instructions" name="instructions" rows={3} maxLength={maxProjectInstructions} placeholder={projectInstructionsHint} />
        {error && <div className="inline-error" role="alert">{error}</div>}
        <div className="settings-dialog-actions">
          <button type="button" className="secondary" disabled={pending} onClick={() => { setProjectName(''); closePanel(); }}><X size={16} aria-hidden="true" />Отмена</button>
          <button type="submit" className="primary" disabled={pending || !projectName.trim()}><Plus size={16} aria-hidden="true" />Создать проект</button>
        </div>
      </form>
    </WorkspaceDialog>}
    {panel === 'project-instructions' && projectActionTarget && <WorkspaceDialog title={'Инструкция проекта «' + projectActionTarget.name + '»'} className="workspace-chat-rename" close={closePanel}>
      <ProjectInstructions key={projectActionTarget.id} project={projectActionTarget}
        save={(previous, text, field) => saveProjectInstructions(projectActionTarget.id, previous, text, field)} />
    </WorkspaceDialog>}
    {panel === 'project-settings' && projectActionTarget && canManageProjects &&
      <ProjectSettingsDialog initialSection={previewProjectSection} initialMatrix={matrixTarget} key={projectActionTarget.id} project={projectActionTarget} request={api} close={closeProjectPanel} isAdmin={isAdmin}
        renderChat={renderHistory} chatError={error}
        openAccounts={isAdmin ? provider => { showSettings(); setInitialAccountsProvider(provider); setSettingsSection('library'); } : undefined}
        rename={name => saveProjectName(projectActionTarget.id, name)}
        saveInstructions={(previous, text, field) => saveProjectInstructions(projectActionTarget.id, previous, text, field)}
        remove={() => deleteProject(projectActionTarget)}
        rolesChanged={roles => setProjects(items => items.map(item => item.id === projectActionTarget.id ? { ...item, roles } : item))}
        openSpecialist={id => {
          setInitialSpecialistId(id);
          setSettingsSection('profiles');
          setPanel('settings');
        }} />}
    {panel === 'settings' && visibleSettingsSections.includes(settingsSection) && <WorkspaceDialog title="Настройки"
      className={'workspace-settings' + (standaloneInstructions ? ' personal-instructions-dialog' : '') + (standaloneInstructions && settingsSection === 'personal' ? ' personal-instructions-compact' : '')} close={closePanel}
      back={standaloneInstructions && visibleSettingsSections.length > 1 ? () => chooseSettingsSection('team') : undefined}>
      {standaloneInstructions ? instructionsPanel : <div className="settings-layout">
        <nav aria-label="Разделы настроек" className="settings-nav">
          {visibleSettingsSections.map(section => {
            const { label, icon: Icon } = settingsSections[section];
            return <button key={section} type="button" className="workspace-row" aria-current={settingsSection === section ? 'page' : undefined}
              onClick={() => chooseSettingsSection(section)}><Icon size={16} aria-hidden="true" />{label}</button>;
          })}
        </nav>
        <Select className={phone ? 'settings-select settings-section-picker' : 'settings-section-picker'} label="Раздел настроек" value={settingsSection}
          onChange={value => chooseSettingsSection(value as SettingsSection)}
          options={visibleSettingsSections.map(id => ({ value: id, label: settingsSections[id].label }))} />
        <section key={settingsSection} className={'panel-body settings-content' + (!inFastkore && settingsSection === 'employeeInstructions' ? ' settings-employee-instructions' : '') + (settingsSection === 'server' ? ' settings-server' : instructionSettings ? ' settings-personal' : '')}
          aria-labelledby="settings-section-title">
          <div className={'settings-pane' + (settingsSection === 'agent' ? ' settings-pane-instructions' : '')}>
          {settingsSection !== 'profiles' && settingsSection !== 'library' && settingsSection !== 'assistant' && <h2 id="settings-section-title">{settingsSections[settingsSection].label}</h2>}
          {error && <div className="inline-error" role="alert">{error}</div>}
          {instructionsPanel}
          <Suspense fallback={<SettingsSpinner label="Загрузка…" />}>
          {settingsSection === 'account' && <AccountPanel request={api} renewed={saveToken} fastkore={authSource === 'fastkore'} />}
          {settingsSection === 'team' && <TeamPanel request={api} self={user} manageAdministrators={authSource === 'local'} openSettings={(section, projectId, profile) => {
            if (section === 'projectAgents' || section === 'projectRoles') {
              const project = projects.find(p => p.id === projectId);
              if (project) openProjectSettings(project, undefined, undefined, section === 'projectRoles' ? 'roles' : 'specialists');
              return;
            }
            chooseSettingsSection(section);
            if (section === 'profiles') setInitialSpecialistId(profile);
          }} openMatrix={(id, matrix) => {
            const project = projects.find(item => item.id === id);
            if (project) openProjectSettings(project, undefined, matrix);
            else setError('Обновите список проектов и повторите проверку.');
          }} />}
          {settingsSection === 'projects' && <>
            <input type="search" aria-label="Поиск по проектам" placeholder="Поиск по проектам…" value={settingsProjectSearch}
              onChange={event => setSettingsProjectSearch(event.target.value)} />
            <ul className="agent-card-list">
            {settingsProjects.map(project => <ProjectSettingsCard key={project.id} project={project} request={api}
              configure={trigger => openProjectSettings(project, trigger)} />)}
            {!settingsProjects.length && <li className="help">{projects.length ? 'Проекты не найдены.' : 'Проектов пока нет.'}</li>}
          </ul></>}
          {settingsSection === 'roles' && <ErpRolesPanel request={api} />}
          {settingsSection === 'assistant' && <AssistantSettingsPanel request={api} models={serverModels}
            onChanged={() => { void api<Status>('/api/status').then(setStatus).catch(() => {}); }} />}
          {settingsSection === 'library' && <LibraryPanel request={api} isAdmin={isAdmin} initialAccountsProvider={initialAccountsProvider} />}
          {settingsSection === 'profiles' && <SpecialistsPanel request={api} initialProfileId={initialSpecialistId} />}
          {settingsSection === 'chatSearch' && <AdminChatSearch key={user.id} userId={user.id} request={api} projects={projects} models={serverModels} defaultModel={serverModel} />}
          {settingsSection === 'audit' && <AuditPanel request={api} renderHistory={renderHistory} />}
          {settingsSection === 'usage' && <UsagePanel request={api} />}
          {settingsSection === 'fastkore' && <FastkorePanel request={api} currentInstallationOnly={authSource === 'fastkore'} />}
          {(settingsSection === 'knowledgeFastkore' || settingsSection === 'knowledgeCompany') && <KnowledgePanel
            section={settingsSection === 'knowledgeFastkore' ? 'fastkore' : 'company'} request={api}
            download={url => api<Blob>(url, {}, 'blob')} dirtyChanged={setKnowledgeDirty} />}
          </Suspense>
          {settingsSection === 'agent' && <form className="settings-instructions" onSubmit={e => { e.preventDefault(); void saveSettings({ agentInstructions }); }}>
            <p className="help" id="agent-instructions-help">Действуют во всех чатах. Роли и агенты могут уточнять эти правила.</p>
            <textarea id="agent-instructions" aria-labelledby="settings-section-title" aria-describedby="agent-instructions-help" maxLength={8000} required
              value={agentInstructions} onChange={e => setInstructionsDraft(e.target.value)} />
            <div className="settings-instructions-actions">
              <button className="primary" disabled={pending || busy || !agentInstructions.trim() || agentInstructions.trim() === savedInstructions}><Save size={16} aria-hidden="true" />Сохранить</button>
            </div>
          </form>}
          {settingsSection === 'server' && <ServerSettingsTabs general={<>
            <section className="setting-section settings-models">
              <h3>Настройки модели</h3>
              <div className="settings-model-row">
                <label htmlFor="server-model">Модель по умолчанию</label>
                <Select id="server-model" className="settings-select" value={serverModel} options={serverModels}
                  disabled={pending || (modelsLoading && !catalogOptions.length)} onChange={model => void saveSettings({ model })} />
                <button type="button" className="workspace-icon" aria-label="Обновить список моделей" title="Обновить список моделей"
                  disabled={modelsLoading} onClick={() => void loadModels(true)}>
                  {modelsLoading ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}
                </button>
              </div>
              {(hasAdjustableEffort(serverModel) || serverChoices.variants.size > 0) && <div className="settings-model-row">
                <label htmlFor="server-reasoning">Рассуждение по умолчанию</label>
                <Select id="server-reasoning" className="settings-select" value={modelEffort(serverModel) ?? status?.settings.reasoningEffort ?? 'high'} options={reasoningOptions.filter(level => !serverChoices.variants.size || serverChoices.variants.has(level.value))}
                  disabled={pending} onChange={value => {
                    const effort = value as NonNullable<Settings['reasoningEffort']>;
                    const variant = serverChoices.variants.get(effort);
                    void saveSettings(variant ? { model: variant } : { reasoningEffort: effort });
                  }} />
              </div>}
              {modelError && <p role="status">{modelError}</p>}
            </section>
            {status?.settings.executionConcurrency && <ExecutionConcurrencySettings value={status.settings.executionConcurrency}
              pending={pending} save={executionConcurrency => void saveSettings({ executionConcurrency })} />}


            <section className="setting-section settings-voice">
              <h3><Toggle checked={!!status?.dictationEnabled} disabled={!status?.dictationAvailable || busy || pending} title="Использовать голос" onChange={dictationEnabled => void saveSettings({ dictationEnabled })} /></h3>
              <p className="help">Голос обрабатывается на сервере платформы. GPU на сервере ускоряет распознавание речи.</p>
              {status?.dictationAvailable ? <DictationModelSettings request={api} /> : <p className="help">Сервис распознавания речи не настроен.</p>}
            </section>
          </>} models={<>
            {status?.isolatedCodex && canManageSettings && <ExecutionAccountsPanel request={api} busy={busy || pending}
              changed={async () => { await post('/api/cli/check'); setStatus(await api('/api/status')); await loadModels(true); }} />}
            {status && !status.isolatedCodex && <section className="setting-section"><h3>Исполнитель модели</h3>
              <p className="settings-status">{status?.cli?.authentication === 'google' ? 'Подключён Gemini CLI через Google' : status?.cli?.authentication === 'chatgpt' ? 'Подключён через ChatGPT' : status?.cli?.authentication === 'glm' ? 'Подключён GLM (Z.ai) по ключу Coding Plan' : status?.cli?.authentication === 'gigachat' ? 'Подключён GigaChat API' : status?.cli?.authentication === 'api-key' ? 'API-ключ · выполнение отключено' : 'Исполнитель не подключён'}</p>
              <label htmlFor="cli-path">Путь к Codex CLI</label>
              <input id="cli-path" value={cliPath} onChange={e => setCliPath(e.target.value)} placeholder="Автоопределение" disabled={busy} />
              <div className="settings-actions">
                <button className="secondary" disabled={pending || busy} onClick={() => void saveSettings({ cliPath: cliPath.trim() })}><Save size={15} aria-hidden="true" />Сохранить</button>
                <button className="secondary" disabled={pending || busy} onClick={() => void action(async () => { await post('/api/cli/check'); setStatus(await api('/api/status')); })}><RefreshCw size={15} aria-hidden="true" />Проверить</button>
                <button className="secondary" disabled={pending || busy || !!codexNotice} onClick={() => void action(async () => { setSubscription(await post<Run>('/api/subscription/check')); })}><ShieldCheck size={15} aria-hidden="true" />Проверить подписку</button>
              </div>
              {subscription && <p role="status">{subscription.error ?? subscription.response ?? subscription.progress}</p>}
            </section>}
          </>} files={<>
            {status && <section className="setting-section">
              <h3>Исполнение кода</h3>
              <Toggle checked={status.settings.allowCodeExecution !== false} disabled={busy || pending} title="Разрешить агентам запускать код"
                onChange={allowCodeExecution => void saveSettings({ allowCodeExecution })} />
              <p className="help">Управляет командной оболочкой и скриптами, в том числе Python и FreeCAD. Исключения при выключенной настройке задаются в разделе «Роли». Права на файлы и операции Fastkore задаются отдельно.</p>
            </section>}
            {!status?.isolatedCodex && <section className="setting-section"><h3>Работа с файлами</h3>
              <Toggle checked={status?.settings.allowWrite ?? false} disabled={busy || pending} title="Разрешить запись в проект" onChange={allowWrite => void saveSettings({ allowWrite })} />
              <Toggle checked={status?.settings.includePreviews ?? true} disabled={busy || pending} title="Добавлять выдержки из документов" onChange={includePreviews => void saveSettings({ includePreviews })} />
            </section>}
            {status?.fileStorage && canManageSettings && <section className="setting-section">
              <h3>Хранилище файлов</h3>
              <label htmlFor="file-storage">Куда сохранять новые файлы</label>
              <Select id="file-storage" value={status.fileStorage.provider} disabled={pending}
                options={[
                  { value: 'local', label: 'Локальный диск' },
                  { value: 's3', label: 'S3 / MinIO', disabled: !status.fileStorage.s3Configured },
                ]}
                onChange={provider => void action(async () => {
                  const fileStorage = await api<FileStorageStatus>('/api/settings/file-storage', { method: 'PATCH', body: JSON.stringify({ provider }) });
                  setStatus(current => current ? { ...current, fileStorage } : current);
                })} />
              <p className="help">{status.fileStorage.s3Configured
                ? 'Ранее загруженные файлы остаются в своём хранилище.'
                : 'S3 пока не настроен на сервере.'}</p>
            </section>}
          </>} diagnostics={<>
            <section className="setting-section"><h3>Адрес сервера</h3>
              {status?.addresses.map(url => <button key={url} className="copy-row" onClick={() => void copyItem(url, url)}><code>{url}</code>{copied === url ? <Check size={14} /> : <Copy size={14} />}</button>)}
            </section>
            {canAttachProjectDirectory && !projects.length && <section className="setting-section"><h3>История настольной версии</h3><button className="secondary w-full" disabled={pending || busy} onClick={() => void action(async () => {
              await post('/api/migrations/desktop'); setProjects(await api('/api/projects')); setStatus(await api('/api/status')); closePanel();
            })}><Folder size={16} aria-hidden="true" />Перенести проекты и историю</button></section>}
            {(diagnostics || status?.storageWarning) && <section className="setting-section"><h3>Диагностика</h3>{diagnostics && <pre className="diagnostics settings-log" tabIndex={0} aria-label="Журнал диагностики">{diagnostics}</pre>}{status?.storageWarning && <p role="status">{status.storageWarning}</p>}</section>}
          </>} />}
          </div>
        </section>
      </div>}
    </WorkspaceDialog>}
  </div>;
}

const remainingPercent = (used: number) => Math.min(100, Math.max(0, 100 - used));
const limitPercentFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

function FastkoreBrowserSettingsButton() {
  const [opening, setOpening] = useState(false), [copied, setCopied] = useState(false);
  const [link, setLink] = useState<{ url: string; expiresAt: number }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => { setLink(undefined); setError('Ссылка истекла. Получите новую.'); }, Math.max(0, link.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [link]);
  async function open() {
    if (opening) return;
    setOpening(true);
    setLink(undefined);
    setError('');
    setCopied(false);
    try {
      const value = await post<{ url: string; expiresAt: number }>('/api/auth/fastkore/browser-code');
      const url = new URL(value.url);
      if (url.origin !== location.origin || url.pathname !== '/auth/fastkore/browser' || url.search ||
        !/^#code=[A-Za-z0-9_-]{43}$/.test(url.hash) || !Number.isFinite(value.expiresAt)) throw new Error('Сервер вернул некорректную ссылку для входа.');
      if (!await openFastkoreBrowser(url.href)) setLink({ ...value, url: url.href });
    } catch (cause) {
      if ((cause as Error).name !== 'AbortError') setError((cause as Error).message);
    } finally { setOpening(false); }
  }
  async function copy() {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.url); setCopied(true); }
    catch { setError('Скопируйте ссылку из поля вручную.'); }
  }
  return <>
    <button type="button" className="workspace-icon" aria-label="Настройки в браузере" title="Настройки в браузере" disabled={opening}
      onClick={() => void open()}>{opening ? <LoaderCircle size={17} className="spin" aria-hidden="true" /> : <SettingsIcon size={17} aria-hidden="true" />}</button>
    {(link || error) && <WorkspaceDialog title="Настройки в браузере" className="workspace-chat-rename" close={() => { setLink(undefined); setError(''); }}>
      <div className="panel-body">
        {link && <><p className="help">Откройте одноразовую ссылку в обычном браузере.</p>
          <input readOnly aria-label="Одноразовая ссылка" value={link.url} onFocus={event => event.currentTarget.select()} data-dialog-focus /></>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="settings-dialog-actions">
          {link ? <button type="button" className="primary" onClick={() => void copy()}>{copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copied ? 'Скопировано' : 'Скопировать ссылку'}</button>
            : <button type="button" className="primary" onClick={() => void open()}><RefreshCw size={16} aria-hidden="true" />Получить новую ссылку</button>}
        </div>
      </div>
    </WorkspaceDialog>}
  </>;
}

function FastkoreProjectRename({ children, name, save }: {
  children: React.ReactNode; name: string; save: (name: string) => Promise<string>;
}) {
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const editing = draft !== undefined;
  useEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      button.current?.focus();
    }
  }, [editing]);
  function close() {
    setError('');
    restoreFocus.current = true;
    setDraft(undefined);
  }
  async function submit() {
    const title = draft?.trim();
    if (saving || !title) return;
    if (title === name) { close(); return; }
    setSaving(true);
    setError('');
    try { await save(title); close(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setSaving(false); }
  }
  if (!editing) return <>{children}<button ref={button} type="button" className="workspace-icon project-rename"
    title="Переименовать проект" aria-label={`Переименовать проект «${name}»`} onClick={() => setDraft(name)}><Pencil size={15} aria-hidden="true" /></button></>;
  return <div className="project-name-editor">
    <form className="project-rename-form" onSubmit={event => { event.preventDefault(); void submit(); }} onKeyDown={event => {
      if (event.key === 'Escape' && !saving) { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
      <input aria-label="Название проекта" value={draft} maxLength={100} required autoFocus readOnly={saving}
        onFocus={event => event.currentTarget.select()} onChange={event => setDraft(event.currentTarget.value)} />
      <button className="workspace-icon" type="submit" title="Сохранить название" aria-label="Сохранить название" disabled={saving || !draft.trim()}><Check size={15} aria-hidden="true" /></button>
      <button className="workspace-icon" type="button" title="Отменить переименование" aria-label="Отменить переименование" disabled={saving} onClick={close}><X size={15} aria-hidden="true" /></button>
    </form>
    {error && <p className="project-rename-error" role="alert">{error}</p>}
  </div>;
}

function LinkedFastkoreNotice({ target, elsewhere }: { target?: FastkoreNavigationTarget; elsewhere: boolean }) {
  const [pendingLabel, setPendingLabel] = useState<string>();
  const [hint, setHint] = useState<string>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const host = target ? webViewHost() : undefined;
  async function open(host: NonNullable<ReturnType<typeof webViewHost>>, target: FastkoreNavigationTarget) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setHint(undefined);
    setPendingLabel(host.platform === 'android' ? 'Ожидаем Fastkore…' : 'Открываем…');
    try {
      const error = await openFastkoreTarget(host, target, controller.signal, () => setPendingLabel('Открываем…'));
      if (!controller.signal.aborted) setHint(error ?? 'Ожидаем контекст открытого окна Fastkore…');
    } catch {
      if (!controller.signal.aborted) setHint('Не удалось отправить команду перехода. Откройте цель вручную.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPendingLabel(undefined);
    }
  }
  return <p className="composer-status" role="status">
    {elsewhere ? 'Чат связан с другим окном Fastkore.' : 'Объект этого чата в Fastkore.'}{' '}
    {host && target ? <button type="button" className="composer-status-link" aria-label={pendingLabel ?? 'Открыть в Fastkore'} disabled={!!pendingLabel}
      onClick={() => void open(host, target)}>{pendingLabel ?? 'Открыть'}</button>
      : 'Откройте связанный список или карточку вручную.'}
    {hint && ' · ' + hint}
  </p>;
}

function ModelPicker({ request, unavailableReason, revision, model, options, effort, levels, disabled, onModel, onEffort, phone }: {
  phone: boolean;
  request: typeof api; unavailableReason: string; revision?: number; model: string;
  options: { value: string; label: string }[]; effort: NonNullable<Settings['reasoningEffort']>; levels: typeof reasoningOptions;
  disabled: boolean; onModel: (model: string) => void; onEffort: (effort: NonNullable<Settings['reasoningEffort']>) => void;
}) {
  const [byModel, setByModel] = useState<Record<string, CodexLimits | null>>({});
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (inFlight.current || unavailableReason || document.hidden) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    try {
      const result = await request<{ models: Record<string, CodexLimits | null> }>('/api/models/limits?model=' + encodeURIComponent(model), { signal: controller.signal });
      if (!controller.signal.aborted) setByModel(result.models);
    } catch {
      if (!controller.signal.aborted) setByModel({});
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setLoading(false);
      }
    }
  }, [request, unavailableReason, model]);
  useEffect(() => {
    if (unavailableReason) {
      setByModel({});
      setLoading(false);
      return;
    }
    const update = () => void refresh();
    update();
    const timer = window.setInterval(update, 15_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [refresh, revision, unavailableReason]);

  const limits = <ModelLimits inline={phone} limits={byModel[model] ?? null} loading={loading} refresh={refresh} unavailableReason={unavailableReason} model={model} />;
  return <>
    {!phone && limits}
    <ChatModelControls model={model} effort={effort} levels={levels} disabled={disabled} onModel={onModel} onEffort={onEffort}
      limits={phone ? { content: limits, refresh } : undefined}
      models={options.map(option => {
        const limits = byModel[option.value || model];
        const windows = limits?.buckets.flatMap(bucket => bucket.windows) ?? [];
        const remaining = windows.length ? Math.min(...windows.map(window => remainingPercent(window.usedPercent))) : null;
        return { ...option, detail: remaining === null ? '—' : limitPercentFormat.format(remaining) + '%',
          detailTitle: limits?.unavailableReason || (remaining === null ? 'Лимиты пока недоступны' : 'Остаток лимита модели') };
      })} />
  </>;
}

function ModelLimits({ limits, loading, refresh, unavailableReason, model, inline }: {
  inline: boolean;
  limits: CodexLimits | null; loading: boolean; refresh: () => Promise<void>; unavailableReason: string; model: string;
}) {
  const windows = unavailableReason ? [] : limits?.buckets.flatMap(bucket => bucket.windows) ?? [];
  if (!inline && !windows.length) return null;
  const provider = limits?.provider ?? providerForModel(model) ?? 'codex';
  const heading = provider === 'codex' ? 'Лимиты Codex' : provider === 'glm' ? 'Лимиты Z.ai' : provider === 'gigachat' ? 'Лимиты GigaChat' : 'Лимиты Google';
  const notice = unavailableReason || limits?.unavailableReason || (!windows.length && (loading ? 'Загрузка лимитов…' : 'Лимиты пока недоступны'));
  const remaining = windows.length ? Math.min(...windows.map(window => remainingPercent(window.usedPercent))) : 0;
  const remainingLabel = `Осталось ${limitPercentFormat.format(remaining)}%`;
  const ring = windows.length > 0 && <svg className="limit-ring" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
        <circle className="limit-ring-track" cx="10" cy="10" r="8" />
        {remaining > 0 && <circle className="limit-ring-value" cx="10" cy="10" r="8" pathLength="100"
          strokeDasharray={`${remaining} 100`} transform="rotate(-90 10 10)" />}
      </svg>;
  const panel = <div className={inline ? 'model-limits model-limits-inline' : 'model-limits limits-popover'}>
    <header><h3>{inline && ring}{heading}</h3><button className="workspace-icon" title="Обновить лимиты" aria-label="Обновить лимиты" disabled={loading || !!unavailableReason} onClick={() => void refresh()}><RefreshCw size={14} /></button></header>
    {notice && <p role="status">{notice}</p>}
    {!unavailableReason && limits?.buckets.map((bucket, index) => <section key={index}>
      {limits.buckets.length > 1 && <b>{bucket.name}</b>}
      {bucket.windows.map((window, row) => {
        const left = remainingPercent(window.usedPercent);
        const mins = window.windowDurationMins;
        const label = window.label ?? (mins ? (mins % 1440 === 0 ? mins / 1440 + ' дн.' : mins % 60 === 0 ? mins / 60 + ' ч' : mins + ' мин') : 'Лимит');
        return <div key={row}><div className="limit-window"><span>{label}</span><span>Осталось {limitPercentFormat.format(left)}%</span></div>
          <progress value={left} max={100} aria-label={'Остаток за ' + label} />
          {!!window.resetsAt && <small>Обновится {new Date(window.resetsAt * 1000).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</small>}
        </div>;
      })}
    </section>)}
    {!unavailableReason && limits?.resetsAvailable != null && <p>Доступно сбросов: {limits.resetsAvailable}</p>}
  </div>;
  if (inline) return panel;
  const title = `${heading} · ${remainingLabel.toLowerCase()}`;
  return <details className="limits-control"
    onToggle={e => { if (e.currentTarget.open) void refresh(); }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
    onKeyDown={e => { if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary')?.focus(); } }}>
    <summary className="workspace-icon" aria-label={heading} aria-description={remainingLabel} title={title}>
      {ring}
    </summary>
    {panel}
  </details>;
}

function Toggle({ checked, disabled, title, onChange }: { checked: boolean; disabled: boolean; title: string; onChange: (value: boolean) => void }) { return <label className="toggle-row"><span><b>{title}</b></span><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span className="toggle" /></label>; }
createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
import { ConversationMatches } from './ConversationMatches';
import type { ConversationHit } from '../shared/conversation-search';
