import {
  groupReminders,
  normalizeTime,
  reminderEditSearch,
  reminderNote,
  reminderRowText,
  remindersFor,
  reminderTimes,
  removeReminderLabel,
  sameReminderTimes,
  type MyReminder,
} from '@/domain/reminders'

function reminder(over: Partial<MyReminder>): MyReminder {
  return {
    reminderId: 'r',
    groupId: 'g1',
    groupName: 'Sunday Reset',
    commitmentId: 'c-gym',
    kind: 'commitment',
    presetKey: 'gym',
    title: 'Gym',
    localTime: '07:00',
    ...over,
  }
}

describe('reminderNote', () => {
  it('reads per schedule type, with the target or the deadline day', () => {
    expect(reminderNote({ kind: 'commitment', scheduleType: 'fixed_days', target: 3 })).toBe(
      'Fires on your days',
    )
    expect(reminderNote({ kind: 'commitment', scheduleType: 'times_per_week', target: 3 })).toBe(
      "Fires on days you haven't checked in, until you hit 3",
    )
    expect(reminderNote({ kind: 'commitment', scheduleType: 'times_per_week', target: 5 })).toBe(
      "Fires on days you haven't checked in, until you hit 5",
    )
    expect(reminderNote({ kind: 'task', deadline: '2026-11-22' })).toBe(
      'Fires daily until done or Sun',
    )
    expect(reminderNote({ kind: 'task', deadline: '2026-11-19' })).toBe(
      'Fires daily until done or Thu',
    )
    expect(reminderNote({ kind: 'task', deadline: null })).toBe('Fires daily until done')
  })
})

describe('times', () => {
  it('normalizes input and server times to HH:MM and refuses anything else', () => {
    expect(normalizeTime('07:00')).toBe('07:00')
    expect(normalizeTime('18:30:00')).toBe('18:30')
    expect(normalizeTime('18:30:15.5')).toBe('18:30')
    expect(normalizeTime('24:00')).toBeNull()
    expect(normalizeTime('7:00')).toBeNull()
    expect(normalizeTime('')).toBeNull()
    expect(normalizeTime(null)).toBeNull()
  })

  it('collects valid times without duplicates, sorted, and compares lists', () => {
    expect(reminderTimes(['18:30', null, '07:00', '07:00:00', 'x'])).toEqual(['07:00', '18:30'])
    expect(sameReminderTimes(['18:30', '07:00', null], ['07:00', '18:30'])).toBe(true)
    expect(sameReminderTimes(['07:00'], ['07:00', '18:30'])).toBe(false)
  })

  it('labels the remove button with the time', () => {
    expect(removeReminderLabel('07:00')).toBe('Remove reminder 07:00')
    expect(removeReminderLabel(null)).toBe('Remove reminder')
  })
})

describe('My reminders', () => {
  const list = [
    reminder({ reminderId: 'r1', localTime: '18:30' }),
    reminder({ reminderId: 'r2', localTime: '07:00' }),
    reminder({
      reminderId: 'r3',
      commitmentId: 't-1',
      kind: 'task',
      presetKey: 'groceries',
      title: 'Grocery run',
      localTime: '09:00',
    }),
    reminder({ reminderId: 'r4', groupId: 'g2', groupName: 'Book Club', commitmentId: 'c-read' }),
  ]

  it('groups by group, then habit or task, in server order with sorted times', () => {
    expect(groupReminders(list)).toEqual([
      {
        groupId: 'g1',
        groupName: 'Sunday Reset',
        items: [
          {
            commitmentId: 'c-gym',
            kind: 'commitment',
            presetKey: 'gym',
            title: 'Gym',
            times: ['07:00', '18:30'],
          },
          {
            commitmentId: 't-1',
            kind: 'task',
            presetKey: 'groceries',
            title: 'Grocery run',
            times: ['09:00'],
          },
        ],
      },
      {
        groupId: 'g2',
        groupName: 'Book Club',
        items: [
          {
            commitmentId: 'c-read',
            kind: 'commitment',
            presetKey: 'gym',
            title: 'Gym',
            times: ['07:00'],
          },
        ],
      },
    ])
  })

  it('reads a row as "Gym · 07:00, 18:30" and finds one habit\'s times', () => {
    expect(reminderRowText('Gym', ['07:00', '18:30'])).toBe('Gym · 07:00, 18:30')
    expect(remindersFor(list, 'c-gym')).toEqual(['07:00', '18:30'])
    expect(remindersFor(list, 'nope')).toEqual([])
  })

  it('links to the edit sheet on the Reminders field', () => {
    expect(reminderEditSearch('g1', 'commitment')).toBe('?g=g1&focus=reminders')
    expect(reminderEditSearch('g1', 'task')).toBe('?g=g1&kind=task&focus=reminders')
  })
})
