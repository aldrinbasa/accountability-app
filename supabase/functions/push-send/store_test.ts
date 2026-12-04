import { assertEquals } from '@std/assert'
import { uuidArrayLiteral } from './store.ts'

Deno.test('uuid[] literal keeps uuids and drops anything else', () => {
  assertEquals(uuidArrayLiteral([]), '{}')
  assertEquals(
    uuidArrayLiteral([
      '11111111-1111-4111-8111-111111111111',
      'not-a-uuid',
      "x'},{1",
      'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
    ]),
    '{11111111-1111-4111-8111-111111111111,AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA}',
  )
})
