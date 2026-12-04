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


CHECKS = {
  "now": "select now(), now() at time zone 'Asia/Manila' as manila",
  "heartbeat": "select last_run_at, last_error_step, left(last_error,300) as last_error, last_error_at from public.heartbeat",
  "cron_recent": "select status, start_time, left(return_message,200) msg from cron.job_run_details order by start_time desc limit 5",
  "reminders_recent": """select r.id, r.local_time, r.created_at, r.updated_at, c.user_id, c.id commitment_id, c.kind, c.schedule_type,
      c.created_at c_created, m.ended_at, private.member_time_zone(c.user_id, (select max(week_start) from public.sessions s where s.commitment_id=c.id)) tz
      from public.reminders r join public.commitments c on c.id=r.commitment_id join public.memberships m on m.id=r.membership_id
      order by r.updated_at desc limit 10""",
  "sessions_for_those": """select s.commitment_id, s.week_start, s.slot, s.starts_at, s.ends_at, private.session_status(s) status
      from public.sessions s where s.commitment_id in (select commitment_id from public.reminders order by updated_at desc limit 10)
      and s.ends_at > now() - interval '1 day' and s.starts_at < now() + interval '2 days' order by s.starts_at limit 20""",
  "notifications_recent": """select id, user_id, type, created_at, push_status, read_at, dedupe_key from public.notifications order by created_at desc limit 10""",
  "notifications_cols": "select column_name from information_schema.columns where table_schema='public' and table_name='notifications'",
  "push_subs": "select user_id, created_at, last_seen_at, split_part(endpoint,'/',3) host from public.push_subscriptions order by created_at desc limit 10",
  "push_subs_cols": "select column_name from information_schema.columns where table_schema='public' and table_name='push_subscriptions'",
  "vault_names": "select name from vault.secrets where name like 'push%'",
}

for name, sql in CHECKS.items():
    print(f"\n== {name} ==")
    for row in q(sql):
        print("  " + json.dumps(row, default=str))
