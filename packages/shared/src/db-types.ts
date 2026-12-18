export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      app_meta: {
        Row: {
          ext_download_url: string | null
          id: number
          latest_ext_version: string | null
          min_app_version: string | null
          min_ext_version: string | null
        }
        Insert: {
          ext_download_url?: string | null
          id?: number
          latest_ext_version?: string | null
          min_app_version?: string | null
          min_ext_version?: string | null
        }
        Update: {
          ext_download_url?: string | null
          id?: number
          latest_ext_version?: string | null
          min_app_version?: string | null
          min_ext_version?: string | null
        }
        Relationships: []
      }
      app_secrets: {
        Row: {
          name: string
          updated_at: string
          value: string
        }
        Insert: {
          name: string
          updated_at?: string
          value: string
        }
        Update: {
          name?: string
          updated_at?: string
          value?: string
        }
        Relationships: []
      }
      clips: {
        Row: {
          category: string
          checks: string[]
          created_at: string
          crf: number | null
          cuts: Json
          drive_url: string | null
          duration_s: number | null
          height: number | null
          hotel_id: string
          id: string
          issues: string[]
          local_name: string | null
          poster_b64: string | null
          qc_status: string
          rating: number | null
          reel_id: string
          reject_code: string | null
          remark: string | null
          reviewed_at: string | null
          sha256: string | null
          size_bytes: number | null
          slot: number
          storage_path: string | null
          updated_at: string
          version: number
          width: number | null
        }
        Insert: {
          category: string
          checks?: string[]
          created_at?: string
          crf?: number | null
          cuts?: Json
          drive_url?: string | null
          duration_s?: number | null
          height?: number | null
          hotel_id: string
          id?: string
          issues?: string[]
          local_name?: string | null
          poster_b64?: string | null
          qc_status?: string
          rating?: number | null
          reel_id: string
          reject_code?: string | null
          remark?: string | null
          reviewed_at?: string | null
          sha256?: string | null
          size_bytes?: number | null
          slot: number
          storage_path?: string | null
          updated_at?: string
          version?: number
          width?: number | null
        }
        Update: {
          category?: string
          checks?: string[]
          created_at?: string
          crf?: number | null
          cuts?: Json
          drive_url?: string | null
          duration_s?: number | null
          height?: number | null
          hotel_id?: string
          id?: string
          issues?: string[]
          local_name?: string | null
          poster_b64?: string | null
          qc_status?: string
          rating?: number | null
          reel_id?: string
          reject_code?: string | null
          remark?: string | null
          reviewed_at?: string | null
          sha256?: string | null
          size_bytes?: number | null
          slot?: number
          storage_path?: string | null
          updated_at?: string
          version?: number
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "clips_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotel_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clips_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clips_reel_id_fkey"
            columns: ["reel_id"]
            isOneToOne: false
            referencedRelation: "reels"
            referencedColumns: ["id"]
          },
        ]
      }
      events: {
        Row: {
          created_at: string
          data: Json
          entity: string
          entity_id: string
          hotel_id: string | null
          id: number
          kind: string
          user_id: string | null
        }
        Insert: {
          created_at?: string
          data?: Json
          entity: string
          entity_id: string
          hotel_id?: string | null
          id?: never
          kind: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          data?: Json
          entity?: string
          entity_id?: string
          hotel_id?: string | null
          id?: never
          kind?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "events_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotel_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "events_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
        ]
      }
      hotels: {
        Row: {
          city: string | null
          country: string | null
          coverage: number | null
          created_at: string
          id: string
          ig_account_type: string | null
          ig_handle: string | null
          ig_hint: string | null
          ig_source: string | null
          name: string
          notes: string | null
          owner_id: string | null
          portal_id: string
          status: string
          updated_at: string
          verdict: string | null
        }
        Insert: {
          city?: string | null
          country?: string | null
          coverage?: number | null
          created_at?: string
          id?: string
          ig_account_type?: string | null
          ig_handle?: string | null
          ig_hint?: string | null
          ig_source?: string | null
          name: string
          notes?: string | null
          owner_id?: string | null
          portal_id: string
          status?: string
          updated_at?: string
          verdict?: string | null
        }
        Update: {
          city?: string | null
          country?: string | null
          coverage?: number | null
          created_at?: string
          id?: string
          ig_account_type?: string | null
          ig_handle?: string | null
          ig_hint?: string | null
          ig_source?: string | null
          name?: string
          notes?: string | null
          owner_id?: string | null
          portal_id?: string
          status?: string
          updated_at?: string
          verdict?: string | null
        }
        Relationships: []
      }
      jobs: {
        Row: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          dedupe_key?: string | null
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string | null
          hotel_id?: string | null
          id?: string
          locked_by?: string | null
          max_attempts?: number
          not_before?: string
          payload?: Json
          runner: string
          started_at?: string | null
          status?: string
          type: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          dedupe_key?: string | null
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string | null
          hotel_id?: string | null
          id?: string
          locked_by?: string | null
          max_attempts?: number
          not_before?: string
          payload?: Json
          runner?: string
          started_at?: string | null
          status?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "jobs_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotel_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "jobs_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          active: boolean
          created_at: string
          display_name: string | null
          role: string
          user_id: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          display_name?: string | null
          role?: string
          user_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          display_name?: string | null
          role?: string
          user_id?: string
        }
        Relationships: []
      }
      reels: {
        Row: {
          caption: string | null
          cover_path: string | null
          cover_url: string | null
          created_at: string
          discard_reason: string | null
          discarded: boolean
          downloaded_at: string | null
          duration_s: number | null
          height: number | null
          hotel_id: string
          id: string
          ig_code: string
          ig_url: string
          pick_rank: number | null
          picked: boolean
          raw_local: boolean
          raw_path: string | null
          scout_category: string | null
          scout_rejects: string[]
          scout_score: number | null
          scouted_at: string | null
          taken_at: string | null
          updated_at: string
          width: number | null
        }
        Insert: {
          caption?: string | null
          cover_path?: string | null
          cover_url?: string | null
          created_at?: string
          discard_reason?: string | null
          discarded?: boolean
          downloaded_at?: string | null
          duration_s?: number | null
          height?: number | null
          hotel_id: string
          id?: string
          ig_code: string
          ig_url: string
          pick_rank?: number | null
          picked?: boolean
          raw_local?: boolean
          raw_path?: string | null
          scout_category?: string | null
          scout_rejects?: string[]
          scout_score?: number | null
          scouted_at?: string | null
          taken_at?: string | null
          updated_at?: string
          width?: number | null
        }
        Update: {
          caption?: string | null
          cover_path?: string | null
          cover_url?: string | null
          created_at?: string
          discard_reason?: string | null
          discarded?: boolean
          downloaded_at?: string | null
          duration_s?: number | null
          height?: number | null
          hotel_id?: string
          id?: string
          ig_code?: string
          ig_url?: string
          pick_rank?: number | null
          picked?: boolean
          raw_local?: boolean
          raw_path?: string | null
          scout_category?: string | null
          scout_rejects?: string[]
          scout_score?: number | null
          scouted_at?: string | null
          taken_at?: string | null
          updated_at?: string
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "reels_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotel_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reels_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
        ]
      }
      runners: {
        Row: {
          budget_date: string
          created_at: string
          daily_budget: number
          id: string
          kind: string
          last_seen: string
          pause_reason: string | null
          paused_until: string | null
          requests_today: number
          status: string
        }
        Insert: {
          budget_date?: string
          created_at?: string
          daily_budget?: number
          id: string
          kind: string
          last_seen?: string
          pause_reason?: string | null
          paused_until?: string | null
          requests_today?: number
          status?: string
        }
        Update: {
          budget_date?: string
          created_at?: string
          daily_budget?: number
          id?: string
          kind?: string
          last_seen?: string
          pause_reason?: string | null
          paused_until?: string | null
          requests_today?: number
          status?: string
        }
        Relationships: []
      }
      workers: {
        Row: {
          app_version: string | null
          browser: string | null
          created_at: string
          daily_budget: number
          ext_version: string | null
          id: string
          ig_paused_until: string | null
          ig_status: string
          last_seen: string
          requests_day: string
          requests_today: number
          user_id: string
        }
        Insert: {
          app_version?: string | null
          browser?: string | null
          created_at?: string
          daily_budget?: number
          ext_version?: string | null
          id?: string
          ig_paused_until?: string | null
          ig_status?: string
          last_seen?: string
          requests_day?: string
          requests_today?: number
          user_id?: string
        }
        Update: {
          app_version?: string | null
          browser?: string | null
          created_at?: string
          daily_budget?: number
          ext_version?: string | null
          id?: string
          ig_paused_until?: string | null
          ig_status?: string
          last_seen?: string
          requests_day?: string
          requests_today?: number
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      clips_current: {
        Row: {
          category: string | null
          checks: string[] | null
          created_at: string | null
          crf: number | null
          cuts: Json | null
          drive_url: string | null
          duration_s: number | null
          height: number | null
          hotel_id: string | null
          id: string | null
          issues: string[] | null
          local_name: string | null
          poster_b64: string | null
          qc_status: string | null
          rating: number | null
          reel_id: string | null
          reject_code: string | null
          remark: string | null
          reviewed_at: string | null
          sha256: string | null
          size_bytes: number | null
          slot: number | null
          storage_path: string | null
          updated_at: string | null
          version: number | null
          width: number | null
        }
        Relationships: [
          {
            foreignKeyName: "clips_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotel_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clips_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clips_reel_id_fkey"
            columns: ["reel_id"]
            isOneToOne: false
            referencedRelation: "reels"
            referencedColumns: ["id"]
          },
        ]
      }
      hotel_costs: {
        Row: {
          cost_usd: number | null
          hotel_id: string | null
          llm_calls: number | null
        }
        Relationships: [
          {
            foreignKeyName: "events_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotel_summary"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "events_hotel_id_fkey"
            columns: ["hotel_id"]
            isOneToOne: false
            referencedRelation: "hotels"
            referencedColumns: ["id"]
          },
        ]
      }
      hotel_summary: {
        Row: {
          active_jobs: number | null
          city: string | null
          clips_approved: number | null
          clips_needs_editing: number | null
          clips_pending: number | null
          clips_rejected: number | null
          clips_total: number | null
          cost_usd: number | null
          country: string | null
          coverage: number | null
          created_at: string | null
          failed_jobs: number | null
          id: string | null
          ig_account_type: string | null
          ig_handle: string | null
          llm_calls: number | null
          name: string | null
          owner_id: string | null
          portal_id: string | null
          slots_target: number | null
          status: string | null
          updated_at: string | null
          verdict: string | null
        }
        Relationships: []
      }
      user_costs: {
        Row: {
          cost_usd: number | null
          day: string | null
          llm_calls: number | null
          user_id: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      _enqueue_job_core: {
        Args: {
          p_dedupe_key?: string
          p_max_attempts?: number
          p_not_before?: string
          p_payload: Json
          p_runner: string
          p_type: string
        }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _replace_clip_reel_core: {
        Args: { p_clip_id: string; p_reason: string }
        Returns: string
      }
      _require_admin_caller: { Args: never; Returns: undefined }
      _retry_job_core: {
        Args: { p_id: string }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _web_replace_clip_reel_core: {
        Args: { p_clip_id: string; p_reason: string }
        Returns: string
      }
      apply_qc_action: {
        Args: {
          p_action: string
          p_clip_id: string
          p_rating?: number
          p_remark?: string
          p_user?: string
        }
        Returns: Json
      }
      check_hotel_complete: { Args: { p_hotel_id: string }; Returns: string }
      claim_job: {
        Args: { p_hotel_ids?: string[]; p_runner: string; p_worker: string }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      complete_job: {
        Args: { p_id: string; p_worker: string }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      enqueue_job: {
        Args: {
          p_dedupe_key?: string
          p_max_attempts?: number
          p_not_before?: string
          p_payload: Json
          p_runner: string
          p_type: string
        }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      fail_job: {
        Args: {
          p_error: string
          p_id: string
          p_keep_attempt?: boolean
          p_retry?: boolean
          p_retry_delay_seconds?: number
          p_worker: string
        }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      has_pipeline_role: { Args: never; Returns: boolean }
      is_admin: { Args: never; Returns: boolean }
      is_team_member: { Args: never; Returns: boolean }
      job_runner_for: { Args: { p_type: string }; Returns: string }
      log_hotel_status: {
        Args: {
          p_from: string
          p_hotel_id: string
          p_reason: string
          p_to: string
        }
        Returns: undefined
      }
      log_job_event: {
        Args: {
          p_data?: Json
          p_job: Database["public"]["Tables"]["jobs"]["Row"]
          p_kind: string
        }
        Returns: undefined
      }
      owns_hotel: { Args: { p_hotel_id: string }; Returns: boolean }
      pause_runner_jobs: {
        Args: { p_runner: string; p_until: string }
        Returns: number
      }
      replace_clip_reel: {
        Args: { p_clip_id: string; p_reason?: string }
        Returns: string
      }
      requeue_stale_jobs: { Args: { p_timeout?: string }; Returns: number }
      retry_job: {
        Args: { p_id: string }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      submit_checks: { Args: never; Returns: string[] }
      touch_job: { Args: { p_id: string; p_worker: string }; Returns: boolean }
      web_apply_qc_action: {
        Args: {
          p_action: string
          p_checks?: string[]
          p_clip_id: string
          p_rating?: number
          p_reject_code?: string
          p_remark?: string
        }
        Returns: Json
      }
      web_assign_hotel: {
        Args: { p_hotel_id: string; p_owner: string }
        Returns: undefined
      }
      web_claim_job: {
        Args: { p_types: string[]; p_worker: string }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      web_complete_job: {
        Args: { p_id: string; p_worker: string }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      web_delete_hotel: { Args: { p_hotel_id: string }; Returns: undefined }
      web_enqueue_job: {
        Args: {
          p_dedupe_key?: string
          p_not_before?: string
          p_payload: Json
          p_type: string
        }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      web_fail_job: {
        Args: {
          p_error: string
          p_id: string
          p_keep_attempt?: boolean
          p_permanent?: boolean
          p_retry?: boolean
          p_retry_delay_seconds?: number
          p_worker: string
        }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      web_ig_pause: {
        Args: { p_status?: string; p_until: string }
        Returns: undefined
      }
      web_ig_take_budget: {
        Args: { p_n?: number; p_worker: string }
        Returns: boolean
      }
      web_import_hotels: { Args: { p_rows: Json }; Returns: Json }
      web_replace_clip_reel: {
        Args: { p_clip_id: string; p_reason?: string }
        Returns: string
      }
      web_requeue_stale: { Args: { p_timeout?: string }; Returns: number }
      web_require_job_access: {
        Args: { p_id: string; p_worker: string }
        Returns: undefined
      }
      web_require_member: { Args: never; Returns: string }
      web_require_worker: { Args: { p_worker: string }; Returns: undefined }
      web_retry_job: {
        Args: { p_id: string }
        Returns: {
          attempts: number
          created_at: string
          dedupe_key: string | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          hotel_id: string | null
          id: string
          locked_by: string | null
          max_attempts: number
          not_before: string
          payload: Json
          runner: string
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "jobs"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      web_run_now: { Args: { p_hotel_id: string }; Returns: number }
      web_touch_job: {
        Args: { p_id: string; p_worker: string }
        Returns: boolean
      }
      web_worker_heartbeat: {
        Args: {
          p_app_version?: string
          p_browser?: string
          p_ext_version?: string
          p_ig_status?: string
          p_worker: string
        }
        Returns: {
          app_version: string | null
          browser: string | null
          created_at: string
          daily_budget: number
          ext_version: string | null
          id: string
          ig_paused_until: string | null
          ig_status: string
          last_seen: string
          requests_day: string
          requests_today: number
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "workers"
          isOneToOne: true
          isSetofReturn: false
        }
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

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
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
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {},
  },
} as const

