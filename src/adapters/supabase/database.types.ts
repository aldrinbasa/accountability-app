
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "badge_awards": {
                  Row: {
                    "awarded_at": string,"badge_key": string,"created_at": string,"group_id": string,"id": string,"membership_id": string,"updated_at": string,"user_id": string | null,"week_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "awarded_at"?: string,"badge_key": string,"created_at"?: string,"group_id": string,"id"?: string,"membership_id": string,"updated_at"?: string,"user_id"?: string | null,"week_start": string
                  }
                  Update: {
                    "awarded_at"?: string,"badge_key"?: string,"created_at"?: string,"group_id"?: string,"id"?: string,"membership_id"?: string,"updated_at"?: string,"user_id"?: string | null,"week_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "badge_awards_badge_key_fkey"
      columns: ["badge_key"]
isOneToOne: false
      referencedRelation: "badges"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "badge_awards_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "badge_awards_membership_id_fkey"
      columns: ["membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "badge_awards_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"badges": {
                  Row: {
                    "created_at": string,"how_earned": string,"icon": string,"key": string,"line": string,"name": string,"sort_order": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"how_earned": string,"icon": string,"key": string,"line": string,"name": string,"sort_order": number,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"how_earned"?: string,"icon"?: string,"key"?: string,"line"?: string,"name"?: string,"sort_order"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"challenges": {
                  Row: {
                    "cancel_reason": string | null,"cancelled_by": string | null,"challenger_id": string | null,"checkin_id": string,"closed_at": string | null,"closes_at": string,"created_at": string,"early_close_at": string | null,"fake_count": number | null,"group_id": string,"id": string,"opened_at": string,"real_count": number | null,"status": string,"subject_user_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cancel_reason"?: string | null,"cancelled_by"?: string | null,"challenger_id"?: string | null,"checkin_id": string,"closed_at"?: string | null,"closes_at": string,"created_at"?: string,"early_close_at"?: string | null,"fake_count"?: number | null,"group_id": string,"id"?: string,"opened_at": string,"real_count"?: number | null,"status"?: string,"subject_user_id": string,"updated_at"?: string
                  }
                  Update: {
                    "cancel_reason"?: string | null,"cancelled_by"?: string | null,"challenger_id"?: string | null,"checkin_id"?: string,"closed_at"?: string | null,"closes_at"?: string,"created_at"?: string,"early_close_at"?: string | null,"fake_count"?: number | null,"group_id"?: string,"id"?: string,"opened_at"?: string,"real_count"?: number | null,"status"?: string,"subject_user_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "challenges_cancelled_by_fkey"
      columns: ["cancelled_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "challenges_challenger_id_fkey"
      columns: ["challenger_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "challenges_checkin_id_fkey"
      columns: ["checkin_id"]
isOneToOne: true
      referencedRelation: "checkins"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "challenges_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "challenges_subject_user_id_fkey"
      columns: ["subject_user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"checkins": {
                  Row: {
                    "caption": string | null,"captured_at": string,"commitment_id": string,"counted_at": string,"created_at": string,"full_pruned_at": string | null,"group_id": string,"id": string,"is_late": boolean,"received_at": string,"session_id": string | null,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "caption"?: string | null,"captured_at": string,"commitment_id": string,"counted_at": string,"created_at"?: string,"full_pruned_at"?: string | null,"group_id": string,"id": string,"is_late": boolean,"received_at": string,"session_id"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "caption"?: string | null,"captured_at"?: string,"commitment_id"?: string,"counted_at"?: string,"created_at"?: string,"full_pruned_at"?: string | null,"group_id"?: string,"id"?: string,"is_late"?: boolean,"received_at"?: string,"session_id"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "checkins_commitment_id_fkey"
      columns: ["commitment_id"]
isOneToOne: false
      referencedRelation: "commitments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "checkins_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "checkins_session_id_fkey"
      columns: ["session_id"]
isOneToOne: false
      referencedRelation: "sessions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "checkins_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"commitment_versions": {
                  Row: {
                    "commitment_id": string,"created_at": string,"days": (number)[] | null,"effective_week_start": string,"end_date": string | null,"group_id": string,"id": string,"target": number | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "commitment_id": string,"created_at"?: string,"days"?: (number)[] | null,"effective_week_start": string,"end_date"?: string | null,"group_id": string,"id"?: string,"target"?: number | null,"updated_at"?: string
                  }
                  Update: {
                    "commitment_id"?: string,"created_at"?: string,"days"?: (number)[] | null,"effective_week_start"?: string,"end_date"?: string | null,"group_id"?: string,"id"?: string,"target"?: number | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "commitment_versions_commitment_id_fkey"
      columns: ["commitment_id"]
isOneToOne: false
      referencedRelation: "commitments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commitment_versions_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    }
                  ]
                },"commitments": {
                  Row: {
                    "created_at": string,"deadline": string | null,"deadline_day_starts_at": string | null,"ends_after_week_start": string | null,"group_activity_id": string,"group_id": string,"id": string,"kind": string,"membership_id": string,"name": string | null,"schedule_type": string | null,"sessions_through": string | null,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"deadline"?: string | null,"deadline_day_starts_at"?: string | null,"ends_after_week_start"?: string | null,"group_activity_id": string,"group_id": string,"id"?: string,"kind": string,"membership_id": string,"name"?: string | null,"schedule_type"?: string | null,"sessions_through"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"deadline"?: string | null,"deadline_day_starts_at"?: string | null,"ends_after_week_start"?: string | null,"group_activity_id"?: string,"group_id"?: string,"id"?: string,"kind"?: string,"membership_id"?: string,"name"?: string | null,"schedule_type"?: string | null,"sessions_through"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "commitments_group_activity_id_fkey"
      columns: ["group_activity_id"]
isOneToOne: false
      referencedRelation: "group_activities"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commitments_group_activity_id_fkey"
      columns: ["group_activity_id"]
isOneToOne: false
      referencedRelation: "group_activity_options"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commitments_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commitments_membership_id_fkey"
      columns: ["membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "commitments_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"feed_events": {
                  Row: {
                    "actor_id": string | null,"created_at": string,"group_id": string,"id": string,"kind": string,"payload": NonNullable<Json>,"subject_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"created_at"?: string,"group_id": string,"id"?: string,"kind": string,"payload"?: NonNullable<Json>,"subject_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "actor_id"?: string | null,"created_at"?: string,"group_id"?: string,"id"?: string,"kind"?: string,"payload"?: NonNullable<Json>,"subject_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "feed_events_actor_id_fkey"
      columns: ["actor_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "feed_events_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "feed_events_subject_id_fkey"
      columns: ["subject_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"freeze_requests": {
                  Row: {
                    "cancel_reason": string | null,"cancelled_by": string | null,"closed_at": string | null,"closes_at": string,"commitment_id": string,"created_at": string,"early_close_at": string | null,"group_id": string,"id": string,"opened_at": string,"reason": string,"requester_id": string,"session_id": string,"status": string,"updated_at": string,"week_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cancel_reason"?: string | null,"cancelled_by"?: string | null,"closed_at"?: string | null,"closes_at": string,"commitment_id": string,"created_at"?: string,"early_close_at"?: string | null,"group_id": string,"id"?: string,"opened_at": string,"reason": string,"requester_id": string,"session_id": string,"status"?: string,"updated_at"?: string,"week_start": string
                  }
                  Update: {
                    "cancel_reason"?: string | null,"cancelled_by"?: string | null,"closed_at"?: string | null,"closes_at"?: string,"commitment_id"?: string,"created_at"?: string,"early_close_at"?: string | null,"group_id"?: string,"id"?: string,"opened_at"?: string,"reason"?: string,"requester_id"?: string,"session_id"?: string,"status"?: string,"updated_at"?: string,"week_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "freeze_requests_cancelled_by_fkey"
      columns: ["cancelled_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "freeze_requests_commitment_id_fkey"
      columns: ["commitment_id"]
isOneToOne: false
      referencedRelation: "commitments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "freeze_requests_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "freeze_requests_requester_id_fkey"
      columns: ["requester_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "freeze_requests_session_id_fkey"
      columns: ["session_id"]
isOneToOne: false
      referencedRelation: "sessions"
      referencedColumns: ["id"]
    }
                  ]
                },"group_activities": {
                  Row: {
                    "created_at": string,"created_by": string | null,"custom_name": string | null,"group_id": string,"id": string,"preset_key": string | null,"schedule_type": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"custom_name"?: string | null,"group_id": string,"id"?: string,"preset_key"?: string | null,"schedule_type"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"custom_name"?: string | null,"group_id"?: string,"id"?: string,"preset_key"?: string | null,"schedule_type"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "group_activities_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_activities_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_activities_preset_key_fkey"
      columns: ["preset_key"]
isOneToOne: false
      referencedRelation: "preset_activities"
      referencedColumns: ["key"]
    }
                  ]
                },"group_goals": {
                  Row: {
                    "created_at": string,"created_by": string | null,"effective_week_start": string,"group_id": string,"id": string,"period": string,"target_pct": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"effective_week_start": string,"group_id": string,"id"?: string,"period": string,"target_pct": number,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"effective_week_start"?: string,"group_id"?: string,"id"?: string,"period"?: string,"target_pct"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "group_goals_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_goals_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    }
                  ]
                },"group_week_results": {
                  Row: {
                    "created_at": string,"goal_average": number | null,"goal_hit": boolean | null,"goal_period": string | null,"goal_result_average": number | null,"goal_target": number | null,"group_id": string,"id": string,"ranked": boolean,"scored": boolean,"updated_at": string,"week_start": string,"winner_user_ids": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"goal_average"?: number | null,"goal_hit"?: boolean | null,"goal_period"?: string | null,"goal_result_average"?: number | null,"goal_target"?: number | null,"group_id": string,"id"?: string,"ranked"?: boolean,"scored": boolean,"updated_at"?: string,"week_start": string,"winner_user_ids"?: (string)[]
                  }
                  Update: {
                    "created_at"?: string,"goal_average"?: number | null,"goal_hit"?: boolean | null,"goal_period"?: string | null,"goal_result_average"?: number | null,"goal_target"?: number | null,"group_id"?: string,"id"?: string,"ranked"?: boolean,"scored"?: boolean,"updated_at"?: string,"week_start"?: string,"winner_user_ids"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "group_week_results_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_week_results_group_week_fkey"
      columns: ["group_id","week_start"]
isOneToOne: false
      referencedRelation: "group_weeks"
      referencedColumns: ["group_id","week_start"]
    }
                  ]
                },"group_weeks": {
                  Row: {
                    "created_at": string,"group_id": string,"lock_at": string,"locked_at": string | null,"updated_at": string,"week_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"group_id": string,"lock_at": string,"locked_at"?: string | null,"updated_at"?: string,"week_start": string
                  }
                  Update: {
                    "created_at"?: string,"group_id"?: string,"lock_at"?: string,"locked_at"?: string | null,"updated_at"?: string,"week_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "group_weeks_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    }
                  ]
                },"groups": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"pending_time_zone": string | null,"pending_week_start": string | null,"time_zone": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"pending_time_zone"?: string | null,"pending_week_start"?: string | null,"time_zone": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"pending_time_zone"?: string | null,"pending_week_start"?: string | null,"time_zone"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "groups_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"heartbeat": {
                  Row: {
                    "id": boolean,"last_error": string | null,"last_error_at": string | null,"last_error_step": number | null,"last_ok_at": string | null,"last_run_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: boolean,"last_error"?: string | null,"last_error_at"?: string | null,"last_error_step"?: number | null,"last_ok_at"?: string | null,"last_run_at"?: string | null
                  }
                  Update: {
                    "id"?: boolean,"last_error"?: string | null,"last_error_at"?: string | null,"last_error_step"?: number | null,"last_ok_at"?: string | null,"last_run_at"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"invites": {
                  Row: {
                    "code": string,"created_at": string,"created_by": string | null,"expires_at": string,"group_id": string,"id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code": string,"created_at"?: string,"created_by"?: string | null,"expires_at": string,"group_id": string,"id"?: string,"updated_at"?: string
                  }
                  Update: {
                    "code"?: string,"created_at"?: string,"created_by"?: string | null,"expires_at"?: string,"group_id"?: string,"id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "invites_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "invites_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    }
                  ]
                },"memberships": {
                  Row: {
                    "created_at": string,"end_reason": string | null,"ended_at": string | null,"group_id": string,"id": string,"joined_at": string,"role": string,"updated_at": string,"user_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"end_reason"?: string | null,"ended_at"?: string | null,"group_id": string,"id"?: string,"joined_at"?: string,"role": string,"updated_at"?: string,"user_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"end_reason"?: string | null,"ended_at"?: string | null,"group_id"?: string,"id"?: string,"joined_at"?: string,"role"?: string,"updated_at"?: string,"user_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "memberships_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "memberships_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"notification_prefs": {
                  Row: {
                    "created_at": string,"enabled": boolean,"type": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"enabled": boolean,"type": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"enabled"?: boolean,"type"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"notifications": {
                  Row: {
                    "created_at": string,"dedupe_key": string | null,"group_id": string,"id": string,"params": NonNullable<Json>,"push_attempts": number,"push_claimed_at": string | null,"push_status": string | null,"push_wanted": boolean,"pushed_at": string | null,"read_at": string | null,"reminder_id": string | null,"session_id": string | null,"target_id": string | null,"target_kind": string | null,"type": string,"updated_at": string,"user_id": string,"week_start": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"dedupe_key"?: string | null,"group_id": string,"id"?: string,"params"?: NonNullable<Json>,"push_attempts"?: number,"push_claimed_at"?: string | null,"push_status"?: string | null,"push_wanted"?: boolean,"pushed_at"?: string | null,"read_at"?: string | null,"reminder_id"?: string | null,"session_id"?: string | null,"target_id"?: string | null,"target_kind"?: string | null,"type": string,"updated_at"?: string,"user_id": string,"week_start"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"dedupe_key"?: string | null,"group_id"?: string,"id"?: string,"params"?: NonNullable<Json>,"push_attempts"?: number,"push_claimed_at"?: string | null,"push_status"?: string | null,"push_wanted"?: boolean,"pushed_at"?: string | null,"read_at"?: string | null,"reminder_id"?: string | null,"session_id"?: string | null,"target_id"?: string | null,"target_kind"?: string | null,"type"?: string,"updated_at"?: string,"user_id"?: string,"week_start"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_reminder_id_fkey"
      columns: ["reminder_id"]
isOneToOne: false
      referencedRelation: "reminders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "notifications_session_id_fkey"
      columns: ["session_id"]
isOneToOne: false
      referencedRelation: "sessions"
      referencedColumns: ["id"]
    }
                  ]
                },"overturns": {
                  Row: {
                    "admin_id": string | null,"challenge_id": string,"created_at": string,"group_id": string,"id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "admin_id"?: string | null,"challenge_id": string,"created_at"?: string,"group_id": string,"id"?: string,"updated_at"?: string
                  }
                  Update: {
                    "admin_id"?: string | null,"challenge_id"?: string,"created_at"?: string,"group_id"?: string,"id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "overturns_admin_id_fkey"
      columns: ["admin_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "overturns_challenge_id_fkey"
      columns: ["challenge_id"]
isOneToOne: true
      referencedRelation: "challenges"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "overturns_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    }
                  ]
                },"preset_activities": {
                  Row: {
                    "category": string,"key": string,"name": string,"sort": number
                  }
                  ComputedFields: never
                  Insert: {
                    "category": string,"key": string,"name": string,"sort": number
                  }
                  Update: {
                    "category"?: string,"key"?: string,"name"?: string,"sort"?: number
                  }
                  Relationships: [
                    
                  ]
                },"profiles": {
                  Row: {
                    "avatar_path": string | null,"created_at": string,"display_name": string,"id": string,"pending_time_zone": string | null,"pending_week_start": string | null,"time_zone": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "avatar_path"?: string | null,"created_at"?: string,"display_name": string,"id": string,"pending_time_zone"?: string | null,"pending_week_start"?: string | null,"time_zone": string,"updated_at"?: string
                  }
                  Update: {
                    "avatar_path"?: string | null,"created_at"?: string,"display_name"?: string,"id"?: string,"pending_time_zone"?: string | null,"pending_week_start"?: string | null,"time_zone"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"push_subscriptions": {
                  Row: {
                    "auth": string,"created_at": string,"endpoint": string,"id": string,"last_seen_at": string,"p256dh": string,"updated_at": string,"user_agent": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "auth": string,"created_at"?: string,"endpoint": string,"id"?: string,"last_seen_at"?: string,"p256dh": string,"updated_at"?: string,"user_agent"?: string | null,"user_id"?: string
                  }
                  Update: {
                    "auth"?: string,"created_at"?: string,"endpoint"?: string,"id"?: string,"last_seen_at"?: string,"p256dh"?: string,"updated_at"?: string,"user_agent"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"reminders": {
                  Row: {
                    "commitment_id": string,"created_at": string,"group_id": string,"id": string,"local_time": string,"membership_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "commitment_id": string,"created_at"?: string,"group_id": string,"id"?: string,"local_time": string,"membership_id": string,"updated_at"?: string
                  }
                  Update: {
                    "commitment_id"?: string,"created_at"?: string,"group_id"?: string,"id"?: string,"local_time"?: string,"membership_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reminders_commitment_id_fkey"
      columns: ["commitment_id"]
isOneToOne: false
      referencedRelation: "commitments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reminders_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reminders_membership_id_fkey"
      columns: ["membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["id"]
    }
                  ]
                },"sessions": {
                  Row: {
                    "commitment_id": string,"created_at": string,"ends_at": string,"group_id": string,"id": string,"membership_id": string,"miss_recorded_at": string | null,"slot": number,"starts_at": string,"updated_at": string,"user_id": string,"week_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "commitment_id": string,"created_at"?: string,"ends_at": string,"group_id": string,"id"?: string,"membership_id": string,"miss_recorded_at"?: string | null,"slot": number,"starts_at": string,"updated_at"?: string,"user_id": string,"week_start": string
                  }
                  Update: {
                    "commitment_id"?: string,"created_at"?: string,"ends_at"?: string,"group_id"?: string,"id"?: string,"membership_id"?: string,"miss_recorded_at"?: string | null,"slot"?: number,"starts_at"?: string,"updated_at"?: string,"user_id"?: string,"week_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sessions_commitment_id_fkey"
      columns: ["commitment_id"]
isOneToOne: false
      referencedRelation: "commitments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sessions_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sessions_membership_id_fkey"
      columns: ["membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "sessions_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"survey_responses": {
                  Row: {
                    "answer": string,"answered_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "answer": string,"answered_at"?: string,"user_id": string
                  }
                  Update: {
                    "answer"?: string,"answered_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "survey_responses_user_id_fkey"
      columns: ["user_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"titles": {
                  Row: {
                    "created_at": string,"key": string,"min_points": number,"name": string,"sort_order": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"key": string,"min_points": number,"name": string,"sort_order": number,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"key"?: string,"min_points"?: number,"name"?: string,"sort_order"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"votes": {
                  Row: {
                    "cast_at": string,"challenge_id": string | null,"choice": string,"created_at": string,"freeze_request_id": string | null,"group_id": string,"id": string,"updated_at": string,"voter_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cast_at": string,"challenge_id"?: string | null,"choice": string,"created_at"?: string,"freeze_request_id"?: string | null,"group_id": string,"id"?: string,"updated_at"?: string,"voter_id": string
                  }
                  Update: {
                    "cast_at"?: string,"challenge_id"?: string | null,"choice"?: string,"created_at"?: string,"freeze_request_id"?: string | null,"group_id"?: string,"id"?: string,"updated_at"?: string,"voter_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "votes_challenge_id_fkey"
      columns: ["challenge_id"]
isOneToOne: false
      referencedRelation: "challenges"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "votes_freeze_request_id_fkey"
      columns: ["freeze_request_id"]
isOneToOne: false
      referencedRelation: "freeze_requests"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "votes_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "votes_voter_id_fkey"
      columns: ["voter_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"week_commitment_results": {
                  Row: {
                    "commitment_id": string | null,"created_at": string,"done": number,"frozen": number,"group_id": string,"id": string,"membership_id": string,"planned": number,"streak_after": number | null,"target_met": boolean,"updated_at": string,"week_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "commitment_id"?: string | null,"created_at"?: string,"done": number,"frozen": number,"group_id": string,"id"?: string,"membership_id": string,"planned": number,"streak_after"?: number | null,"target_met": boolean,"updated_at"?: string,"week_start": string
                  }
                  Update: {
                    "commitment_id"?: string | null,"created_at"?: string,"done"?: number,"frozen"?: number,"group_id"?: string,"id"?: string,"membership_id"?: string,"planned"?: number,"streak_after"?: number | null,"target_met"?: boolean,"updated_at"?: string,"week_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "week_commitment_results_commitment_id_fkey"
      columns: ["commitment_id"]
isOneToOne: false
      referencedRelation: "commitments"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "week_commitment_results_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "week_commitment_results_membership_id_fkey"
      columns: ["membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["id"]
    }
                  ]
                },"week_results": {
                  Row: {
                    "created_at": string,"group_id": string,"id": string,"membership_id": string,"rank": number | null,"sessions_done": number,"sessions_frozen": number,"sessions_planned": number,"updated_at": string,"user_id": string | null,"week_start": string,"weekly_points": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"group_id": string,"id"?: string,"membership_id": string,"rank"?: number | null,"sessions_done": number,"sessions_frozen": number,"sessions_planned": number,"updated_at"?: string,"user_id"?: string | null,"week_start": string,"weekly_points"?: number | null
                  }
                  Update: {
                    "created_at"?: string,"group_id"?: string,"id"?: string,"membership_id"?: string,"rank"?: number | null,"sessions_done"?: number,"sessions_frozen"?: number,"sessions_planned"?: number,"updated_at"?: string,"user_id"?: string | null,"week_start"?: string,"weekly_points"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "week_results_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "week_results_membership_id_fkey"
      columns: ["membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "week_results_user_id_fkey"
      columns: ["user_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "feed_items": {
                  Row: {
                    "activity_name": string | null,"actor_avatar_path": string | null,"actor_id": string | null,"actor_name": string | null,"caption": string | null,"captured_at": string | null,"challenge_closes_at": string | null,"challenge_id": string | null,"challenge_status": string | null,"challenge_until": string | null,"commitment_id": string | null,"commitment_kind": string | null,"counted_position": number | null,"full_pruned_at": string | null,"group_id": string | null,"is_extra": boolean | null,"is_late": boolean | null,"item_id": string | null,"item_kind": string | null,"miss_count": number | null,"payload": Json | null,"preset_key": string | null,"received_at": string | null,"sort_at": string | null,"subject_id": string | null,"subject_name": string | null,"target": number | null,"task_name": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"group_activity_options": {
                  Row: {
                    "created_by": string | null,"custom_name": string | null,"group_id": string,"id": string,"locked_schedule_type": string | null,"preset_key": string | null
                  }
                  ComputedFields: never
                  Insert: {
                           "created_by"?: string | null,"custom_name"?: string | null,"group_id"?: string | null,"id"?: string | null,"locked_schedule_type"?: never,"preset_key"?: string | null
                         }
                        Update: {
                           "created_by"?: string | null,"custom_name"?: string | null,"group_id"?: string | null,"id"?: string | null,"locked_schedule_type"?: never,"preset_key"?: string | null
                         }
                        Relationships: [
                    {
      foreignKeyName: "group_activities_created_by_fkey"
      columns: ["created_by"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_activities_group_id_fkey"
      columns: ["group_id"]
isOneToOne: false
      referencedRelation: "groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_activities_preset_key_fkey"
      columns: ["preset_key"]
isOneToOne: false
      referencedRelation: "preset_activities"
      referencedColumns: ["key"]
    }
                  ]
                }
          }
          Functions: {
            "add_commitment":
{ Args: { "p_custom_name"?: string,"p_days"?: (number)[],"p_end_date"?: string,"p_group_activity_id"?: string,"p_group_id": string,"p_preset_key"?: string,"p_schedule_type"?: string,"p_target"?: number }; Returns: {
              "commitment_id": string,"starts_on": string
            }[]
                           },
"add_task":
{ Args: { "p_custom_name"?: string,"p_deadline"?: string,"p_group_activity_id"?: string,"p_group_id": string,"p_name"?: string,"p_preset_key"?: string }; Returns: {
              "commitment_id": string
            }[]
                           },
"answer_survey":
{ Args: { "p_answer": string }; Returns: {
              "answer": string,
"answered_at": string,
"user_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "survey_responses"
        isOneToOne: true
        isSetofReturn: false
      } },
"cast_vote":
{ Args: { "p_choice": string,"p_id": string,"p_kind": string }; Returns: {
              "cast_at": string,"vote_id": string
            }[]
                           },
"create_challenge":
{ Args: { "p_checkin_id": string }; Returns: {
              "challenge_id": string,"closes_at": string,"status": string
            }[]
                           },
"create_group":
{ Args: { "p_name": string }; Returns: string
                           },
"create_invite":
{ Args: { "p_group_id": string,"p_new"?: boolean }; Returns: {
              "code": string,"expires_at": string
            }[]
                           },
"delete_account":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"delete_task":
{ Args: { "p_commitment_id": string }; Returns: undefined
                           },
"end_commitment":
{ Args: { "p_commitment_id": string }; Returns: {
              "ends_after_week_start": string
            }[]
                           },
"get_board":
{ Args: { "p_group_id": string,"p_week_start": string }; Returns: {
              "avatar_path": string,"best_streak": number,"display_name": string,"is_current_week": boolean,"is_winner": boolean,"lock_at": string,"locked": boolean,"miss_count": number,"plan": Json,"rank": number,"sessions_done": number,"sessions_frozen": number,"sessions_planned": number,"task_count": number,"time_zone": string,"user_id": string,"waiting": boolean,"weekly_points": number
            }[]
                           },
"get_checkin_targets":
{ Args: { "p_group_id": string }; Returns: {
              "activity_name": string,"commitment_id": string,"custom_name": string,"deadline": string,"done_count": number,"due_today": boolean,"kind": string,"member_today": string,"name": string,"preset_key": string,"schedule_type": string,"target": number,"wont_count": string
            }[]
                           },
"get_commitment":
{ Args: { "p_commitment_id": string }; Returns: {
              "activity_name": string,"can_edit": boolean,"changes_from": string,"commitment_id": string,"custom_name": string,"days": (number)[],"end_date": string,"group_id": string,"min_end_date": string,"preset_key": string,"schedule_type": string,"state": string,"target": number
            }[]
                           },
"get_friends_today":
{ Args: { "p_group_id": string }; Returns: {
              "activity_name": string | null,
"actor_avatar_path": string | null,
"actor_id": string | null,
"actor_name": string | null,
"caption": string | null,
"captured_at": string | null,
"challenge_closes_at": string | null,
"challenge_id": string | null,
"challenge_status": string | null,
"challenge_until": string | null,
"commitment_id": string | null,
"commitment_kind": string | null,
"counted_position": number | null,
"full_pruned_at": string | null,
"group_id": string | null,
"is_extra": boolean | null,
"is_late": boolean | null,
"item_id": string | null,
"item_kind": string | null,
"miss_count": number | null,
"payload": Json | null,
"preset_key": string | null,
"received_at": string | null,
"sort_at": string | null,
"subject_id": string | null,
"subject_name": string | null,
"target": number | null,
"task_name": string | null
            }[]
                          SetofOptions: {
        from: "*"
        to: "feed_items"
        isOneToOne: false
        isSetofReturn: true
      } },
"get_group_goal":
{ Args: { "p_group_id": string }; Returns: {
              "contributions": Json,"last_result": Json,"live_average": number,"member_count": number,"month_average": number,"month_value_now": number,"month_weeks": Json,"period": string,"target_pct": number,"week_start": string
            }[]
                           },
"get_group_week":
{ Args: { "p_group_id": string }; Returns: {
              "lock_at": string,"week_start": string
            }[]
                           },
"get_invite":
{ Args: { "p_code": string }; Returns: {
              "admin_display_name": string,"group_id": string,"group_name": string,"member_count": number,"status": string
            }[]
                           },
"get_member_profile":
{ Args: { "p_group_id": string,"p_user_id": string }; Returns: {
              "all_time_points": number,"avatar_path": string,"badges": Json,"display_name": string,"is_current_member": boolean,"plan": Json,"streaks": Json,"task_count": number,"time_zone": string,"title_key": string
            }[]
                           },
"get_my_plan":
{ Args: { "p_group_id": string }; Returns: {
              "activity_name": string,"can_delete": boolean,"can_edit": boolean,"commitment_id": string,"custom_name": string,"days": (number)[],"deadline": string,"end_date": string,"ends_on": string,"kind": string,"name": string,"preset_key": string,"schedule_type": string,"section": string,"starts_on": string,"state": string,"target": number
            }[]
                           },
"get_my_reminders":
{ Args: Record<PropertyKey, never>; Returns: {
              "commitment_id": string,"group_id": string,"group_name": string,"kind": string,"local_time": string,"preset_key": string,"reminder_id": string,"title": string
            }[]
                           },
"get_streaks":
{ Args: { "p_group_id": string }; Returns: {
              "back_to_zero": boolean,"commitment_id": string,"current_streak": number,"user_id": string
            }[]
                           },
"get_task":
{ Args: { "p_commitment_id": string }; Returns: {
              "can_delete": boolean,"can_rename": boolean,"commitment_id": string,"custom_name": string,"deadline": string,"group_id": string,"name": string,"preset_key": string
            }[]
                           },
"get_today_items":
{ Args: { "p_group_id": string }; Returns: {
              "activity_name": string,"can_delete": boolean,"commitment_id": string,"counted": number,"counted_today": boolean,"custom_name": string,"days": (number)[],"deadline": string,"done_count": number,"kind": string,"name": string,"preset_key": string,"schedule_type": string,"section": string,"starts_on": string,"target": number,"target_met": boolean
            }[]
                           },
"get_today_summary":
{ Args: { "p_group_id": string }; Returns: {
              "done": number,"has_plan": boolean,"left": number,"member_today": string,"planned": number,"week_number": number,"week_start": string
            }[]
                           },
"get_winner_week":
{ Args: { "p_group_id": string,"p_week_start": string }; Returns: {
              "avatar_path": string,"badge_line": string,"badge_name": string,"display_name": string,"is_winner": boolean,"lock_at": string,"rank": number,"ranked": boolean,"scored": boolean,"user_id": string,"week_start": string,"weekly_points": number,"winner_user_ids": (string)[]
            }[]
                           },
"join_group":
{ Args: { "p_code": string }; Returns: string
                           },
"leave_group":
{ Args: { "p_group_id": string }; Returns: undefined
                           },
"mark_notification_read":
{ Args: { "p_id": string }; Returns: string
                           },
"my_freeze_options":
{ Args: { "p_group_id": string }; Returns: {
              "commitment_id": string,"ends_at": string,"frozen": number,"missed": boolean,"option_kind": string,"session_id": string,"starts_at": string,"target": number,"target_after": number,"time_zone": string,"week_start": string,"which": string,"window_ends_at": string
            }[]
                           },
"my_freeze_requests":
{ Args: { "p_group_id": string }; Returns: {
              "closes_at": string,"commitment_id": string,"id": string,"option_kind": string,"reason": string,"session_id": string,"starts_at": string,"status": string,"target_after": number,"week_start": string
            }[]
                           },
"overturn_ruling":
{ Args: { "p_challenge_id": string }; Returns: {
              "created_at": string,"overturn_id": string
            }[]
                           },
"plan_preview":
{ Args: { "p_end_date"?: string,"p_group_id": string,"p_target"?: number }; Returns: {
              "last_week_target": number,"member_today": string,"min_end_date": string,"starts_on": string,"week_end": string,"week_start": string
            }[]
                           },
"post_checkin":
{ Args: { "p_caption"?: string,"p_captured_at": string,"p_commitment_id": string,"p_id": string }; Returns: {
              "checkin_id": string,"counted": boolean,"done_count": number,"is_late": boolean,"passed_user_ids": (string)[],"rank": number,"session_id": string,"target": number,"weekly_points": number
            }[]
                           },
"remove_member":
{ Args: { "p_group_id": string,"p_user_id": string }; Returns: undefined
                           },
"rename_task":
{ Args: { "p_commitment_id": string,"p_name": string }; Returns: undefined
                           },
"request_freeze":
{ Args: { "p_commitment_id": string,"p_reason": string,"p_session_id"?: string,"p_week_start"?: string }; Returns: {
              "closes_at": string,"freeze_request_id": string,"session_id": string,"status": string
            }[]
                           },
"save_profile":
{ Args: { "p_display_name": string,"p_time_zone": string }; Returns: {
              "avatar_path": string | null,
"created_at": string,
"display_name": string,
"id": string,
"pending_time_zone": string | null,
"pending_week_start": string | null,
"time_zone": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "profiles"
        isOneToOne: true
        isSetofReturn: false
      } },
"set_group_goal":
{ Args: { "p_group_id": string,"p_period": string,"p_target_pct": number }; Returns: undefined
                           },
"set_notification_pref":
{ Args: { "p_enabled": boolean,"p_type": string }; Returns: boolean
                           },
"set_reminders":
{ Args: { "p_commitment_id": string,"p_times": (string)[] }; Returns: undefined
                           },
"set_time_zone":
{ Args: { "p_group_id"?: string,"p_time_zone": string }; Returns: {
              "pending_time_zone": string,"pending_week_start": string,"time_zone": string
            }[]
                           },
"survey_status":
{ Args: Record<PropertyKey, never>; Returns: {
              "due": boolean
            }[]
                           },
"undo_vote":
{ Args: { "p_id": string,"p_kind": string }; Returns: undefined
                           },
"update_commitment":
{ Args: { "p_commitment_id": string,"p_days"?: (number)[],"p_end_date"?: string,"p_target"?: number }; Returns: {
              "changes_from": string
            }[]
                           },
"vote_tallies":
{ Args: { "p_group_id": string }; Returns: {
              "eligible_count": number,"target_id": string,"target_kind": string,"voted_count": number
            }[]
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const
