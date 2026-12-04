import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {
  ManagedProjectCommitResult, ManagedProjectPushResult, ManagedProjectSummary, ManagedProjectUpdateResult,
  SaveManagedProjectRequest,
} from '@deepseek-ai/dsh-project-catalog'
import { ConsolePage } from './ConsolePage.tsx'
import type { AdminConsoleLocaleKey } from './locales.ts'
import css from './AdminConsolePage.module.css'

interface AdminConsoleFace {
  listManagedProjects(): Promise<ManagedProjectSummary[]>
  saveManagedProject(request: SaveManagedProjectRequest): Promise<ManagedProjectSummary>
  deleteManagedProject(id: string): Promise<ManagedProjectSummary[]>
  updateManagedProject(id: string): Promise<ManagedProjectUpdateResult>
  commitManagedProject(id: string, message: string): Promise<ManagedProjectCommitResult>
  pushManagedProject(id: string): Promise<ManagedProjectPushResult>
}

export type AdminConsolePageProps = PropsRuntime<'main'> & PropsLocale<'adminConsole'> & InjectFace<AdminConsoleFace>

export function AdminConsolePage(props: AdminConsolePageProps): ReactNode {
  const [rows, setRows] = useState<ManagedProjectSummary[]>([])
  const [status, setStatus] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [repositoryUrl, setRepositoryUrl] = useState('')
  const [defaultBranch, setDefaultBranch] = useState('main')
  const [localPath, setLocalPath] = useState('')
  const [token, setToken] = useState('')
  const [commitTarget, setCommitTarget] = useState<string | undefined>(undefined)
  const [commitMessage, setCommitMessage] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<string | undefined>(undefined)
  const t = props.t as (key: AdminConsoleLocaleKey, params?: Record<string, string>) => string

  const failure = (error: unknown): string =>
    t('status.error', { message: error instanceof Error ? error.message : String(error) })

  const refresh = async (): Promise<void> => {
    const projects = await props.listManagedProjects()
    setRows(projects)
  }

  useEffect(() => {
    void refresh()
  }, [])

  const save = async (): Promise<void> => {
    setLoading(true)
    try {
      const request: SaveManagedProjectRequest = {
        name,
        description,
        repositoryUrl,
        defaultBranch,
        localPath,
      }
      if (token.trim().length > 0) request.token = token
      await props.saveManagedProject(request)
      setToken('')
      setStatus(t('status.saved'))
      await refresh()
    } catch (error) {
      setStatus(failure(error))
    } finally {
      setLoading(false)
    }
  }

  const update = async (id: string): Promise<void> => {
    setLoading(true)
    try {
      const result = await props.updateManagedProject(id)
      const key: AdminConsoleLocaleKey = result.created
        ? 'status.cloned'
        : result.updated ? 'status.updated' : 'status.upToDate'
      setStatus(t(key, { branch: result.branch, commit: result.commit }))
      await refresh()
    } catch (error) {
      setStatus(failure(error))
    } finally {
      setLoading(false)
    }
  }

  const commit = async (id: string): Promise<void> => {
    setLoading(true)
    try {
      const result = await props.commitManagedProject(id, commitMessage)
      setStatus(result.committed
        ? t('status.committed', { branch: result.branch, commit: result.commit })
        : t('status.nothingToCommit'))
      setCommitTarget(undefined)
      setCommitMessage('')
      await refresh()
    } catch (error) {
      setStatus(failure(error))
    } finally {
      setLoading(false)
    }
  }

  const push = async (id: string): Promise<void> => {
    setLoading(true)
    try {
      const result = await props.pushManagedProject(id)
      setStatus(t('status.pushed', { branch: result.branch, commit: result.commit }))
    } catch (error) {
      setStatus(failure(error))
    } finally {
      setLoading(false)
    }
  }

  const remove = async (row: ManagedProjectSummary): Promise<void> => {
    setLoading(true)
    try {
      setRows(await props.deleteManagedProject(row.id))
      setDeleteTarget(undefined)
      setStatus(t(row.source === 'declared' ? 'status.deletedDeclared' : 'status.deleted'))
    } catch (error) {
      setStatus(failure(error))
    } finally {
      setLoading(false)
    }
  }

  return (
    <ConsolePage title={t('panel.admin')} intro={t('page.adminIntro')}>
      <section className={css.section} data-admin-console>
        <h2 className={css.title}>{t('gitlab.title')}</h2>
        <h3 className={css.subtitle}>{t('form.title')}</h3>
        <div className={css.form}>
          <Field label={t('field.name')}><input className={css.input} value={name} onChange={(event) => { setName(event.target.value) }} /></Field>
          <Field label={t('field.description')}><input className={css.input} value={description} onChange={(event) => { setDescription(event.target.value) }} /></Field>
          <Field label={t('field.url')}><input className={css.input} value={repositoryUrl} onChange={(event) => { setRepositoryUrl(event.target.value) }} /></Field>
          <Field label={t('field.branch')}><input className={css.input} value={defaultBranch} onChange={(event) => { setDefaultBranch(event.target.value) }} /></Field>
          <Field label={t('field.path')}><input className={css.input} value={localPath} onChange={(event) => { setLocalPath(event.target.value) }} /></Field>
          <Field label={t('field.token')}><input className={css.input} type="password" value={token} onChange={(event) => { setToken(event.target.value) }} /></Field>
        </div>
        <div className={css.actions}>
          <Button variant="primary" disabled={loading} onClick={() => { void save() }}>{t('action.save')}</Button>
        </div>
        {status.length > 0 ? <p className={css.status} role="status">{status}</p> : null}
        <h3 className={css.subtitle}>{t('list.title')}</h3>
        <div className={css.list}>
          {rows.length === 0
            ? <p className={css.status}>{t('list.empty')}</p>
            : rows.map(row => (
              <div className={css.row} key={row.id}>
                <div className={css.meta}>
                  <span className={css.name}>
                    {row.name}
                    {row.source === 'declared' ? <span className={css.badge}>{t('source.declared')}</span> : null}
                  </span>
                  <span className={css.sub}>{row.description ?? ''}</span>
                  <span className={css.sub}>{row.repositoryUrl}</span>
                  <span className={css.sub}>{row.localPath}</span>
                </div>
                <div className={css.rowActions}>
                  <Button variant="outline" size="sm" disabled={loading} onClick={() => { void update(row.id) }}>
                    {t('action.update')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loading}
                    onClick={() => { setCommitTarget(row.id); setCommitMessage('') }}
                  >
                    {t('action.commit')}
                  </Button>
                  <Button variant="outline" size="sm" disabled={loading} onClick={() => { void push(row.id) }}>
                    {t('action.push')}
                  </Button>
                  <Button variant="outline" size="sm" disabled={loading} onClick={() => { setDeleteTarget(row.id) }}>
                    {t('action.delete')}
                  </Button>
                </div>
                {commitTarget === row.id ? (
                  <div className={css.inlineBar}>
                    <input
                      className={css.input}
                      value={commitMessage}
                      placeholder={t('field.commitPlaceholder')}
                      aria-label={t('field.commitMessage')}
                      onChange={(event) => { setCommitMessage(event.target.value) }}
                    />
                    <Button variant="primary" size="sm" disabled={loading} onClick={() => { void commit(row.id) }}>
                      {t('action.submitCommit')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={loading}
                      onClick={() => { setCommitTarget(undefined); setCommitMessage('') }}
                    >
                      {t('action.cancel')}
                    </Button>
                  </div>
                ) : null}
                {deleteTarget === row.id ? (
                  <div className={css.inlineBar}>
                    <span className={css.status}>
                      {t(row.source === 'declared' ? 'delete.confirmDeclared' : 'delete.confirmSaved')}
                    </span>
                    <Button variant="outline" size="sm" disabled={loading} onClick={() => { void remove(row) }}>
                      {t('action.confirmDelete')}
                    </Button>
                    <Button variant="outline" size="sm" disabled={loading} onClick={() => { setDeleteTarget(undefined) }}>
                      {t('action.cancel')}
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
        </div>
      </section>
    </ConsolePage>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <label className={css.field}>
      <span className={css.label}>{label}</span>
      {children}
    </label>
  )
}
