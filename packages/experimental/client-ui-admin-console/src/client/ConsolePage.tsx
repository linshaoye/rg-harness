/** The page frame both console pages share: the centered column, the 28px top inset, and the first-level title. */
import type { ReactNode } from 'react'
import css from './ConsolePage.module.css'

/** The title block and content column of one console page. */
export interface ConsolePageProps {
  /** The first-level page title. */
  readonly title: string
  /** One sentence under the title saying what the page changes. */
  readonly intro: string
  /** The page's sections. */
  readonly children: ReactNode
}

/**
 * Render one console page in the column the Plugins page and the task manager use.
 * @param props - the page title, its intro sentence, and the sections.
 * @returns the scrollable page frame.
 */
export function ConsolePage({ title, intro, children }: ConsolePageProps): ReactNode {
  return (
    <div className={css.page}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          <div className={css.pageHeading}>
            <div>
              <h1>{title}</h1>
              <p className={css.intro}>{intro}</p>
            </div>
          </div>
          {children}
        </div>
      </div>
    </div>
  )
}
