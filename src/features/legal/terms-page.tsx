import { Link } from 'react-router'
import { LEGAL_COPY, PRIVACY_PATH } from '@/domain/legal'
import {
  LegalContact,
  LegalList,
  LegalPage,
  LegalSection,
  LegalText,
} from '@/features/legal/legal-page'

/**
 * `/terms` (Story 7.7). Plain English, short. No governing-law clause and no claim of compliance
 * with a named law: the owner decides those at the launch review (docs/launch-checklist.md). Change
 * LEGAL_LAST_UPDATED with any edit.
 */
export function TermsPage() {
  return (
    <LegalPage title={LEGAL_COPY.termsTitle}>
      <LegalText>
        These terms apply when you use Proofy. By signing in you agree to them. What Proofy keeps
        about you is in the{' '}
        <Link
          to={PRIVACY_PATH}
          className="rounded-wob-xs text-ink underline decoration-2 underline-offset-3"
        >
          Privacy policy
        </Link>
        .
      </LegalText>

      <LegalSection title="A free service">
        <LegalText>
          Proofy is free and offered as it is. There is no guarantee that it is always available,
          that it works without errors, or that your data is never lost. Proofy may change, pause or
          end at any time.
        </LegalText>
      </LegalSection>

      <LegalSection title="Who can use it">
        <LegalText>You must be at least 13 years old to use Proofy.</LegalText>
      </LegalSection>

      <LegalSection title="Your check-ins">
        <LegalList
          items={[
            'Check-in photos are taken live with the camera in the app. Gallery uploads are not allowed, and neither is getting around that.',
            'Post only photos you have the right to post. Ask before you post someone else.',
            'You own your photos and captions. You let Proofy store them and show them to your group, only to run the app.',
          ]}
        />
      </LegalSection>

      <LegalSection title="What is not allowed">
        <LegalList
          items={[
            'Anything illegal.',
            'Abuse: harassment, threats, hate, or sexual content.',
            'Spam, or trying to break, overload or get around the limits of Proofy.',
            'Using someone else’s account.',
          ]}
        />
      </LegalSection>

      <LegalSection title="Your group decides">
        <LegalList
          items={[
            'Members can question a check-in, and the group votes on whether it counts. The group also votes on freeze requests. Proofy does not review check-ins or settle arguments.',
            'Points, streaks, badges and weekly winners are for fun. Proofy gives no prizes.',
            'A group’s admin can remove members. A removed member’s check-ins disappear from that group.',
          ]}
        />
      </LegalSection>

      <LegalSection title="Removing accounts">
        <LegalText>
          Proofy may remove content or accounts that break these terms or abuse the service, without
          notice. You can delete your own account at any time from Me &gt; Settings &gt; Delete
          account.
        </LegalText>
      </LegalSection>

      <LegalSection title="Limits">
        <LegalText>
          As far as the law allows, Proofy and the person who runs it are not responsible for any
          loss from using it, such as lost photos, missed streaks or a week that did not count.
        </LegalText>
      </LegalSection>

      <LegalSection title="Changes">
        <LegalText>
          These terms may change. The date at the top changes with them, and using Proofy after a
          change means you accept the new terms.
        </LegalText>
      </LegalSection>

      <LegalSection title="Contact">
        <LegalContact />
      </LegalSection>
    </LegalPage>
  )
}
