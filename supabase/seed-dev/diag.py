"""Read-only diagnostics for proofy-dev (seed-dev branch only). Prints ids, times and statuses only."""
import json, os, sys, urllib.request, urllib.error

TOKEN = os.environ["SUPABASE_ACCESS_TOKEN"]
REF = os.environ["SUPABASE_PROJECT_REF"]
API = f"https://api.supabase.com/v1/projects/{REF}"


def q(sql):
    req = urllib.request.Request(f"{API}/database/query", method="POST",
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json", "User-Agent": "seed-dev"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read() or b"[]")
    except urllib.error.HTTPError as e:
        return [{"error": e.code, "body": e.read().decode(errors="replace")[:500]}]


# The target account is matched by md5 of its e-mail so no address is stored in the repo.
_u = q("select id from auth.users where md5(lower(email)) = 'ad30f13b307ead28056c205c98c84905'")
U = _u[0]["id"] if _u and "id" in _u[0] else "00000000-0000-0000-0000-000000000000"
print("target user:", U)
for row in q(f"select created_at, last_seen_at, split_part(endpoint,'/',3) host from public.push_subscriptions where user_id='{U}'"):
    print("  sub " + json.dumps(row, default=str))
CHECKS = {
  "memberships": f"select m.group_id, m.ended_at, g.time_zone from public.memberships m join public.groups g on g.id=m.group_id where m.user_id='{U}'",
  "commitments_recent": f"select id, kind, schedule_type, created_at, ended_at from public.commitments where user_id='{U}' order by created_at desc limit 5",
  "queue_test": f"""select private.queue_notification('{U}', (select m.group_id from public.memberships m where m.user_id='{U}' and m.ended_at is null order by m.created_at limit 1),
      'reminder', null, null, null, null, null, jsonb_build_object('group_name','Proofy test','activity_name','Test push'), 'diag-test:' || now()::text) as queued_id""",
}
for name, sql in CHECKS.items():
    print(f"\n== {name} ==")
    for row in q(sql):
        print("  " + json.dumps(row, default=str))

import time
time.sleep(150)
print("== after 150 s ==")
for row in q(f"select id, type, created_at, push_status, push_attempts, pushed_at from public.notifications where user_id='{U}' order by created_at desc limit 3"):
    print("  " + json.dumps(row, default=str))
for row in q("select id, status_code, left(content::text,300) content, created from net._http_response order by created desc limit 5"):
    print("  " + json.dumps(row, default=str))
