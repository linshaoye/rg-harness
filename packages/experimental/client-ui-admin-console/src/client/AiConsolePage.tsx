import { useEffect, useState, type ReactNode } from 'react'
import { Button, SegmentedControl, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { ConsoleSectionView, ConsoleState, ConsoleToolView, InstructionsMode } from '../types.ts'
import { ConsolePage } from './ConsolePage.tsx'
import { GROUP_TITLE, TOOL_GROUPS, groupOf, noteKeyOf } from './tool-groups.ts'
import type { ToolGroup } from './tool-groups.ts'
import type { AdminConsoleLocaleKey } from './locales.ts'
import css from './AiConsolePage.module.css'

/** The `adminConsole` Remote methods the page calls. */
export interface AiConsoleFace {
  read(): Promise<ConsoleState>
  setToolEnabled(name: string, enabled: boolean): Promise<ConsoleState>
  saveInstructions(instructions: string, mode: InstructionsMode): Promise<ConsoleState>
  saveSectionEdit(name: string, text: string): Promise<ConsoleState>
  resetSectionEdit(name: string): Promise<ConsoleState>
}

export type AiConsolePageProps = PropsRuntime<'main'> & PropsLocale<'adminConsole'> & InjectFace<AiConsoleFace>

const MODES: readonly InstructionsMode[] = ['append', 'replace']

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The tools grouped for display, in group order and the host's name order within each group. */
function grouped(tools: readonly ConsoleToolView[]): { group: ToolGroup; tools: ConsoleToolView[] }[] {
  const byGroup = new Map<ToolGroup, ConsoleToolView[]>()
  for (const tool of tools) {
    const group = groupOf(tool.name)
    const list = byGroup.get(group) ?? []
    list.push(tool)
    byGroup.set(group, list)
  }
  return TOOL_GROUPS.flatMap((group) => {
    const list = byGroup.get(group)
    return list === undefined ? [] : [{ group, tools: list }]
  })
}

export function AiConsolePage(props: AiConsolePageProps): ReactNode {
  const [state, setState] = useState<ConsoleState | undefined>(undefined)
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<InstructionsMode>('append')
  const [editing, setEditing] = useState<string | undefined>(undefined)
  const [sectionDraft, setSectionDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [sectionStatus, setSectionStatus] = useState('')
  const t = props.t as (key: AdminConsoleLocaleKey, params?: Record<string, string>) => string

  /** Hold the editor over an unsaved draft, and take the saved text when the editor has no local change to lose. */
  const apply = (next: ConsoleState, edited: boolean): void => {
    setState(next)
    if (!edited) setDraft(next.instructions)
    setMode(next.mode)
  }

  const refresh = async (edited: boolean): Promise<void> => {
    setBusy(true)
    try {
      apply(await props.read(), edited)
      setStatus('')
      setSectionStatus('')
    } catch (error) {
      setStatus(t('ai.error', { message: messageOf(error) }))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refresh(false)
  }, [])

  const toggle = async (name: string, enabled: boolean): Promise<void> => {
    setBusy(true)
    try {
      apply(await props.setToolEnabled(name, enabled), true)
      setStatus(t('ai.saved'))
    } catch (error) {
      setStatus(t('ai.error', { message: messageOf(error) }))
    } finally {
      setBusy(false)
    }
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      const next = await props.saveInstructions(draft, mode)
      apply(next, false)
      setStatus(t('ai.saved'))
    } catch (error) {
      setStatus(t('ai.error', { message: messageOf(error) }))
    } finally {
      setBusy(false)
    }
  }

  /** Save one section's replacement, or restore its own text when `text` is null. */
  const editSection = async (section: ConsoleSectionView, text: string | null): Promise<void> => {
    setBusy(true)
    try {
      const next = text === null
        ? await props.resetSectionEdit(section.name)
        : await props.saveSectionEdit(section.name, text)
      apply(next, true)
      setEditing(undefined)
      setSectionStatus(t('ai.saved'))
    } catch (error) {
      setSectionStatus(t('ai.error', { message: messageOf(error) }))
    } finally {
      setBusy(false)
    }
  }

  const writable = state?.persisted === true
  const replacePending = state?.conflict !== undefined

  return (
    <ConsolePage title={t('panel.ai')} intro={t('page.aiIntro')}>
      <section className={css.section} data-ai-console>
        <div className={css.head}>
          <div className={css.meta}>
            <h2 className={css.title}>{t('ai.tools.title')}</h2>
            <p className={css.hint}>{t('ai.hint')}</p>
          </div>
          <div className={css.actions}>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { void refresh(true) }}>{t('ai.refresh')}</Button>
          </div>
        </div>
        {status.length > 0 ? <p className={css.status} role="status">{status}</p> : null}
        {state === undefined
          ? <p className={css.status}>{busy ? t('ai.loading') : ''}</p>
          : (
            <>
              {!state.available ? <p className={css.notice}>{t('ai.unavailable')}</p> : null}
              {!state.persisted ? <p className={css.notice}>{t('ai.readOnly')}</p> : null}
              {state.toolsError !== undefined ? <p className={css.notice}>{t('ai.tools.error', { message: state.toolsError })}</p> : null}
              <p className={css.hint}>{t('ai.tools.hint')}</p>
              {state.tools.length === 0
                ? <p className={css.status}>{t('ai.tools.empty')}</p>
                : (
                  <div className={css.groups}>
                    {grouped(state.tools).map(({ group, tools }) => (
                      <section className={css.group} key={group}>
                        <div className={css.groupHead}>
                          <h3 className={css.groupTitle}>{t(GROUP_TITLE[group])}</h3>
                          <span className={css.sub}>{tools.length}</span>
                        </div>
                        <div className={css.list}>
                          {tools.map((tool) => {
                            const note = noteKeyOf(tool.name)
                            return (
                              <div className={css.row} key={tool.name}>
                                <div className={css.meta}>
                                  <span className={css.name}>{tool.name}</span>
                                  {note === undefined ? null : <span className={css.note}>{t(note)}</span>}
                                  {tool.description.length > 0
                                    ? <span className={css.sub} title={tool.description}>{tool.description}</span>
                                    : null}
                                </div>
                                <span className={css.sub}>{tool.disabled ? t('ai.tools.disabled') : t('ai.tools.enabled')}</span>
                                <Switch
                                  label={tool.name}
                                  checked={!tool.disabled}
                                  disabled={busy || !writable}
                                  title={note === undefined ? tool.description : t(note)}
                                  onChange={(enabled) => { void toggle(tool.name, enabled) }}
                                />
                              </div>
                            )
                          })}
                        </div>
                      </section>
                    ))}
                  </div>
                )}
              <h2 className={css.title}>{t('ai.prompt.title')}</h2>
              <p className={css.hint}>{t('ai.prompt.hint')}</p>
              {sectionStatus.length > 0 ? <p className={css.status} role="status">{sectionStatus}</p> : null}
              {state.promptError !== undefined ? <p className={css.notice}>{t('ai.prompt.error', { message: state.promptError })}</p> : null}
              <div className={css.sections}>
                {state.sections.length === 0
                  ? <p className={css.status}>{t('ai.prompt.empty')}</p>
                  : state.sections.map(section => (
                    <details className={css.sectionItem} key={section.name}>
                      <summary className={css.summary}>
                        <span className={css.name}>{section.name}</span>
                        {section.edit === 'edited' ? <span className={css.tag}>{t('ai.prompt.edited')}</span> : null}
                        {section.edit === 'closed' ? <span className={css.tag}>{t('ai.prompt.closed')}</span> : null}
                        <span className={css.sub}>{t('ai.prompt.chars', { count: String(section.text.length) })}</span>
                        {section.complete ? <span className={css.tag}>{t('ai.prompt.complete')}</span> : null}
                      </summary>
                      {editing === section.name
                        ? (
                          <>
                            <textarea
                              className={css.textarea}
                              value={sectionDraft}
                              rows={8}
                              disabled={busy}
                              placeholder={t('ai.prompt.placeholder')}
                              onChange={(event) => { setSectionDraft(event.target.value) }}
                            />
                            <div className={css.actions}>
                              <Button variant="primary" disabled={busy} onClick={() => { void editSection(section, sectionDraft) }}>{t('ai.prompt.save')}</Button>
                              <Button variant="outline" disabled={busy} onClick={() => { setEditing(undefined) }}>{t('ai.prompt.cancel')}</Button>
                            </div>
                          </>
                        )
                        : (
                          <>
                            <pre className={css.promptText}>{section.edit === 'closed' ? t('ai.prompt.off') : section.text}</pre>
                            {section.editable
                              ? (
                                <div className={css.actions}>
                                  <Button variant="outline" size="sm" disabled={busy} onClick={() => { setEditing(section.name); setSectionDraft(section.text) }}>{t('ai.prompt.edit')}</Button>
                                  {section.edit === 'closed'
                                    ? null
                                    : <Button variant="outline" size="sm" disabled={busy} onClick={() => { void editSection(section, '') }}>{t('ai.prompt.close')}</Button>}
                                  {section.edit === 'none'
                                    ? null
                                    : <Button variant="outline" size="sm" disabled={busy} onClick={() => { void editSection(section, null) }}>{t('ai.prompt.reset')}</Button>}
                                </div>
                              )
                              : null}
                          </>
                        )}
                    </details>
                  ))}
              </div>
              {replacePending ? <p className={css.notice}>{t('ai.prompt.conflict', { name: state.conflict ?? '' })}</p> : null}
              <div className={css.segmented}>
                <span className={css.label}>{t('ai.prompt.mode')}</span>
                <SegmentedControl
                  id="ai-console-mode"
                  label={t('ai.prompt.mode')}
                  value={mode}
                  disabled={busy || !writable}
                  options={MODES.map(value => ({
                    value,
                    label: value === 'append' ? t('ai.prompt.append') : t('ai.prompt.replace'),
                    disabled: value === 'replace' && replacePending,
                    ...value === 'replace' && replacePending
                      ? { title: t('ai.prompt.conflict', { name: state.conflict ?? '' }) }
                      : {},
                  }))}
                  onChange={(next) => { setMode(next) }}
                />
              </div>
              <p className={css.hint}>{mode === 'replace' ? t('ai.prompt.replaceHint') : t('ai.prompt.appendHint')}</p>
              <textarea
                className={css.textarea}
                value={draft}
                rows={8}
                disabled={busy || !writable}
                placeholder={t('ai.prompt.placeholder')}
                onChange={(event) => { setDraft(event.target.value) }}
              />
              <div className={css.actions}>
                <Button variant="primary" disabled={busy || !writable} onClick={() => { void save() }}>{t('ai.prompt.save')}</Button>
                <Button
                  variant="outline"
                  disabled={busy || state.sections.length === 0}
                  onClick={() => { setDraft(state.sections.map(section => section.text).join('\n\n')) }}
                >
                  {t('ai.prompt.fill')}
                </Button>
                <Button variant="outline" disabled={busy || !writable} onClick={() => { setDraft('') }}>{t('ai.prompt.clear')}</Button>
              </div>
            </>
          )}
      </section>
    </ConsolePage>
  )
}
