import { podiumPlaces } from '@/domain/podium'

const m = (id: string, rank: number | null, isWinner = false) => ({ id, rank, isWinner })

describe('podiumPlaces (Epic 6 retro D4)', () => {
  it('winners share the 1st place whatever rank sessions stored; ranks 2 and 3 follow', () => {
    const places = podiumPlaces([m('a', 1, true), m('b', 2, true), m('c', 2), m('d', 3), m('e', 4)])
    expect(places.map((p) => [p.place, p.members.map((x) => x.id)])).toEqual([
      [1, ['a', 'b']],
      [2, ['c']],
      [3, ['d']],
    ])
  })

  it('without winners, rank 1 holders take the 1st place; empty ranks are left out', () => {
    const places = podiumPlaces([m('a', 1), m('b', 1), m('c', 3), m('d', null)])
    expect(places.map((p) => [p.place, p.members.map((x) => x.id)])).toEqual([
      [1, ['a', 'b']],
      [3, ['c']],
    ])
  })
})
