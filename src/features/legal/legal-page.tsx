import { useEffect, useRef, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { ArrowLeft } from '@phosphor-icons/react'
import { LEGAL_CONTACT_EMAIL, LEGAL_COPY, LEGAL_LAST_UPDATED } from '@/domain/legal'
import { useAuthSession } from '@/data/auth-session'
import { IconButton } from '@/ui/icon-button'

/**
 * The frame of /privacy and /terms (Story 7.7): Back, one h1, the last-updated line, then sections.
 * No data, no session needed, so the page renders signed out and offline from the precached app.
 * Back returns to the screen that opened the page; opened cold (a typed or shared URL, no app
 * history), it goes to /signin when signed out and to the app when signed in.
 */
export function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const session = useAuthSession()
  const heading = useRef<HTMLHeadingElement>(null)
  // React Router marks the first entry of a fresh history "default": nothing in-app to go back to.
  const hasAppHistory = location.key !== 'default'

  useEffect(() => {
    // Moved here in-app: focus the heading, so a screen reader starts reading the new page. Scroll
    // position belongs to LegalLayout's ScrollRestoration.
    if (hasAppHistory) heading.current?.focus({ preventScroll: true })
    // Once per page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function back() {
    if (hasAppHistory) void navigate(-1)
    // Still reading the session: '/' lets the gate decide.
    else void navigate(session.status === 'signed-out' ? '/signin' : '/', { replace: true })
  }

  return (
    <article className="flex flex-col gap-stack pt-4">
      <div>
        <IconButton icon={ArrowLeft} label={LEGAL_COPY.back} onClick={back} />
      </div>
      <header className="flex flex-col gap-1">
        <h1 ref={heading} tabIndex={-1} className="type-headline">
          {title}
        </h1>
        <p className="type-meta text-muted">{LEGAL_COPY.lastUpdated(LEGAL_LAST_UPDATED)}</p>
      </header>
      {children}
    </article>
  )
}

/** One titled part of a legal page. */
export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="type-title-sm">{title}</h2>
      {children}
    </section>
  )
}

export function LegalText({ children }: { children: ReactNode }) {
  return <p className="type-body">{children}</p>
}

export function LegalList({ items }: { items: readonly ReactNode[] }) {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-6 type-body marker:text-muted">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  )
}

/** The contact address as selectable text, also a mail link. */
export function LegalContact() {
  return (
    <a
      href={`mailto:${LEGAL_CONTACT_EMAIL}`}
      className="self-start rounded-wob-xs py-2 text-ink underline decoration-2 underline-offset-3 type-body-strong [overflow-wrap:anywhere] select-text"
    >
      {LEGAL_CONTACT_EMAIL}
    </a>
  )
}
