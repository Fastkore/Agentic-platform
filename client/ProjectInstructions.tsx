import { useState } from 'react';
import { fastkoreDefaults } from '../shared/fastkore-instructions';
import { Save } from 'lucide-react';
import { maxProjectInstructions, type ProjectInstructionField, type ProjectSummary } from '../shared/types';

export const projectInstructionsHint = 'Цель проекта, границы работы и требования к ответам агентов';

export type SaveProjectInstructions = (previous: string, instructions: string, field: ProjectInstructionField) => Promise<string>;

export function ProjectInstructions({ project, save }: { project: ProjectSummary; save: SaveProjectInstructions }) {
  return <>{([['instructions', 'Инструкция для агентов проекта'], ['fastkoreMcpInstructions', 'Дополнение для Fastkore MCP'],
    ['fastkoreCliInstructions', 'Дополнение для Fastkore CLI']] as const).map(([field, label]) =>
      <InstructionEditor key={project.id + field} {...{ project, save, field, label }} />)}</>;
}

function InstructionEditor({ project, save, field, label }: {
  field: ProjectInstructionField; label: string;
  project: ProjectSummary;
  save: SaveProjectInstructions;
}) {
  const [saved, setSaved] = useState(project[field] ?? '');
  const [draft, setDraft] = useState(saved);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  if (!project.canRename) return <p className="project-instructions-text"><strong>{label}</strong> — {project[field] || (field === 'instructions' ? 'Пока не задана.' : 'Действуют поставляемые инструкции.')}</p>;
  return <form className="project-instructions-form" onSubmit={async event => {
    event.preventDefault();
    if (pending || saved === draft.trim()) return;
    setPending(true); setError(''); setFeedback('');
    try {
      const text = await save(saved, draft, field);
      setSaved(text); setDraft(text); setFeedback('Сохранено. Инструкция применяется со следующего задания.');
    } catch (cause) { setError((cause as Error).message); }
    finally { setPending(false); }
  }}>
    <label htmlFor={field}>{label}</label>
    {field !== 'instructions' && <details><summary>Поставляемая инструкция</summary><p>{fastkoreDefaults[field]}</p></details>}
    <textarea id={field} rows={5} value={draft} maxLength={maxProjectInstructions}
      placeholder={field === 'instructions' ? projectInstructionsHint : 'Пустое поле использует поставляемые инструкции'} readOnly={pending}
      onChange={event => { setDraft(event.target.value); setFeedback(''); setError(''); }} />
    {error && <p className="inline-error" role="alert">{error}</p>}
    {feedback && <p className="help" role="status">{feedback}</p>}
    <div className="settings-dialog-actions"><button type="submit" className="primary" disabled={pending || saved === draft.trim()}><Save size={16} aria-hidden="true" />Сохранить</button></div>
  </form>;
}
