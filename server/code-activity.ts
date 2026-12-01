export interface CodeActivity {
  action: 'code.file' | 'code.snippet' | 'code.executed' | 'code.attempted' | 'code.blocked';
  source: 'shell' | 'Python' | 'FreeCAD' | 'workspace_files' | 'patch' | 'output' | 'reply';
}

export function codeFile(name: unknown) {
  return typeof name === 'string' && /\.(py|pyw|js|mjs|cjs|jsx|ts|tsx|sh|bash|zsh|ps1|cmd|bat|cs|java|cpp|c|rs|go|rb|php|sql)$/i.test(name);
}

// Observe structured runtime events; never store the command, arguments, script or its output.
export function toolActivity(name: string, input: unknown, success: boolean, allowed?: boolean): CodeActivity | undefined {
  const args = input as Record<string, unknown> | null;
  if (name === 'workspace_files' && success && args?.action === 'write' && codeFile(args.path))
    return {action:'code.file', source:'workspace_files'};
  const source = name === 'workspace_office' && args?.program === 'python' ? 'Python'
    : name === 'freecad_design' && (args?.action === 'edit' || args?.action === 'create') ? 'FreeCAD' : undefined;
  if (source) return {action:success ? 'code.executed' : allowed === false ? 'code.blocked' : 'code.attempted', source};
}

export function nativeActivity(item?: {type?:string; exitCode?:unknown; exit_code?:unknown; status?:string; changes?:{path?:string;kind?:string|{type?:string}}[]}): CodeActivity | undefined {
  if (item?.type === 'commandExecution' || item?.type === 'command_execution')
    return {action:Number.isInteger(item.exitCode ?? item.exit_code) ? 'code.executed' : 'code.attempted',source:'shell'};
  if ((item?.type === 'fileChange' || item?.type === 'file_change') && item.status === 'completed' && item.changes?.some(c =>
    codeFile(c.path) && ['add','update'].includes(typeof c.kind === 'string' ? c.kind : c.kind?.type ?? '')))
    return {action:'code.file',source:'patch'};
}

export function hasCodeBlock(text: string) {
  return /^\s{0,3}(?:`{3,}|~{3,})(?:python|py|javascript|js|typescript|ts|tsx|jsx|bash|sh|shell|powershell|ps1|csharp|cs|java|cpp|c|rust|go|ruby|php|sql)[^\S\n]*\r?\n\s*\S/im.test(text);
}
