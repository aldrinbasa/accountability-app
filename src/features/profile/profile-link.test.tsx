import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { ProfileLink } from '@/features/profile/profile-link'

describe('ProfileLink', () => {
  it('a deleted member (Story 7.2) keeps the sentence but is not a link', () => {
    render(
      <MemoryRouter>
        <ProfileLink userId="deleted:0" own={false} label="Deleted member, 80 points">
          <span>Deleted member</span>
        </ProfileLink>
        <ProfileLink userId="u-2" own={false} label="Jo, 60 points">
          <span>Jo</span>
        </ProfileLink>
      </MemoryRouter>,
    )
    expect(screen.queryByRole('link', { name: /Deleted member/ })).not.toBeInTheDocument()
    expect(screen.getByText('Deleted member, 80 points')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Jo, 60 points/ })).toBeInTheDocument()
  })
})
