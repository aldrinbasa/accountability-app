import { LEGAL_COPY } from '@/domain/legal'
import {
  LegalContact,
  LegalList,
  LegalPage,
  LegalSection,
  LegalText,
} from '@/features/legal/legal-page'

/**
 * `/privacy` (Story 7.7). Plain English, and only what the app does as built: retention from Story
 * 7.1 (full size 90 days, small copy for the life of the account, unposted uploads 7 days), deletion
 * from 7.2, notifications pruned after 30 days (6.2), backups kept 30 days (7.4), counts with no
 * names and the survey answer (7.5). Change LEGAL_LAST_UPDATED with any edit.
 */
export function PrivacyPage() {
  return (
    <LegalPage title={LEGAL_COPY.privacyTitle}>
      <LegalText>
        Proofy is a habit tracker for you and a small group of friends. This page says what Proofy
        keeps about you, who can see it, where it lives, how long it is kept and how to delete it.
      </LegalText>

      <LegalSection title="What Proofy stores">
        <LegalList
          items={[
            'Your email address, to sign you in. If you sign in with Google, also the name and profile picture link Google shares.',
            'Your profile: display name, profile photo and time zone.',
            'Your plans: habits, tasks, their schedules and your reminders.',
            'Groups you create or join: the group name, its goal and its invite codes.',
            'Your check-ins: the photo, its caption and when you took it. Proofy does not record where you are.',
            'What you do in a group: check-ins you question, your votes, freeze requests and their reasons, and your scores, streaks and badges.',
            'Notifications sent to you, your notification settings, and a push token for each device where you turned on push.',
            'Your answer to the one-question survey after 8 weeks, if you answer it.',
          ]}
        />
      </LegalSection>

      <LegalSection title="Who can see it">
        <LegalList
          items={[
            'Your plans, check-ins, photos, scores and freeze requests: only the current members of the same group.',
            'Photos open through private links that expire after 10 minutes. Photos are never public, and their addresses cannot be guessed.',
            'Votes are never shown one by one, only the totals. The member who questions a check-in is named on it.',
            'If you leave a group or are removed, your check-ins disappear from that group at once. Your name and profile photo stay visible to people you have shared a group with, for example on "Ari left." in the feed and on past weekly results.',
            'Your email address, reminders, notifications, settings and survey answer: only you.',
            'The person who runs Proofy can reach the database to keep the service running and to deal with abuse.',
          ]}
        />
      </LegalSection>

      <LegalSection title="Where it lives">
        <LegalText>
          Proofy uses these services to run. Your data may be stored and processed outside your
          country. The services may keep short technical logs, such as IP addresses.
        </LegalText>
        <LegalList
          items={[
            'Supabase: the database, sign-in, photo storage and server functions.',
            'Vercel: serves the app.',
            'Resend: sends the sign-in email with your code.',
            'Google: only if you choose Continue with Google.',
            'Cloudflare Turnstile: checks that an email sign-in comes from a person.',
            'Push notifications go through your browser’s push service (Apple, Google, Mozilla or Microsoft). They never carry a photo or a caption.',
            'GitHub: keeps an encrypted copy of the database as a backup. Photos are not backed up.',
          ]}
        />
      </LegalSection>

      <LegalSection title="How long it is kept">
        <LegalList
          items={[
            'Photos: full size for 90 days after you take them. After that only a small copy (about 360 pixels wide) is kept, for as long as your account exists.',
            'A photo that was uploaded but never posted is removed after 7 days.',
            'Notifications: 30 days.',
            'Backups: 30 days.',
            'Everything else: until you delete it or your account.',
            'Proofy also counts, per group and per week, how many members and check-ins there were and similar totals, to see whether the app works. These counts hold no names or account ids and are kept after an account is deleted.',
          ]}
        />
      </LegalSection>

      <LegalSection title="No ads, no tracking">
        <LegalText>
          Proofy shows no ads and uses no third-party analytics or tracking. Your data is not sold
          or shared for marketing. On your device the app keeps your sign-in and a saved copy of
          your screens so it works offline. Proofy sets no tracking cookies; Google (if you use it)
          and Cloudflare Turnstile may set their own while you sign in.
        </LegalText>
      </LegalSection>

      <LegalSection title="Delete everything">
        <LegalText>
          Go to Me &gt; Settings &gt; Delete account. It takes effect at once: you are signed out
          everywhere, and your account, profile, plans, check-ins, notifications and survey answer
          are deleted. Your photos are removed from storage within minutes. If you were the last
          member of a group, the group is deleted too.
        </LegalText>
        <LegalText>
          Weekly results from weeks that are already closed stay on your groups&rsquo; leaderboards
          as &ldquo;Deleted member&rdquo;, with no name or photo. Backup copies age out within 30
          days.
        </LegalText>
      </LegalSection>

      <LegalSection title="Contact">
        <LegalText>
          Questions about your data, or a request about it, such as a copy of it:
        </LegalText>
        <LegalContact />
      </LegalSection>

      <LegalSection title="Changes">
        <LegalText>
          If this policy changes, the date at the top changes with it. Read it again when it does.
        </LegalText>
      </LegalSection>
    </LegalPage>
  )
}
