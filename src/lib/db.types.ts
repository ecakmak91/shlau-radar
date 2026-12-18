// This file was auto-generated. Do not edit.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      analysis_runs: {
        Row: {
          id: string
          model: string
          owner_id: string
          provider: string
          started_at: string
        }
        Insert: {
          id?: string
          model: string
          owner_id?: string
          provider: string
          started_at?: string
        }
        Update: {
          id?: string
          model?: string
          owner_id?: string
          provider?: string
          started_at?: string
        }
        Relationships: []
      }
      app_controls: {
        Row: {
          id: boolean
          operations_enabled: boolean
          paid_enabled: boolean
          signups_enabled: boolean
          updated_at: string
        }
        Insert: {
          id?: boolean
          operations_enabled?: boolean
          paid_enabled?: boolean
          signups_enabled?: boolean
          updated_at?: string
        }
        Update: {
          id?: boolean
          operations_enabled?: boolean
          paid_enabled?: boolean
          signups_enabled?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      assets: {
        Row: {
          completed_at: string | null
          created_at: string
          error_message: string | null
          external_job_id: string | null
          external_stage: string | null
          id: string
          kind: string
          language: string | null
          lead_id: string
          links_refreshed_at: string | null
          next_poll_at: string | null
          owner_id: string
          poll_failures: number
          prompt: string | null
          provider: string
          share_url: string | null
          status: string
          submit_attempts: number
          submitted_at: string | null
          thumbnail_url: string | null
          updated_at: string
          url: string | null
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          external_job_id?: string | null
          external_stage?: string | null
          id?: string
          kind: string
          language?: string | null
          lead_id: string
          links_refreshed_at?: string | null
          next_poll_at?: string | null
          owner_id?: string
          poll_failures?: number
          prompt?: string | null
          provider?: string
          share_url?: string | null
          status?: string
          submit_attempts?: number
          submitted_at?: string | null
          thumbnail_url?: string | null
          updated_at?: string
          url?: string | null
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          error_message?: string | null
          external_job_id?: string | null
          external_stage?: string | null
          id?: string
          kind?: string
          language?: string | null
          lead_id?: string
          links_refreshed_at?: string | null
          next_poll_at?: string | null
          owner_id?: string
          poll_failures?: number
          prompt?: string | null
          provider?: string
          share_url?: string | null
          status?: string
          submit_attempts?: number
          submitted_at?: string | null
          thumbnail_url?: string | null
          updated_at?: string
          url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "assets_lead_same_owner_fk"
            columns: ["lead_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id", "owner_id"]
          },
        ]
      }
      business_analyses: {
        Row: {
          analyzed_at: string
          created_at: string
          edited_at: string | null
          id: string
          model: string | null
          owner_id: string
          provider: string
          result: Json
          updated_at: string
          version: number
          website: string
        }
        Insert: {
          analyzed_at?: string
          created_at?: string
          edited_at?: string | null
          id?: string
          model?: string | null
          owner_id?: string
          provider: string
          result: Json
          updated_at?: string
          version?: number
          website: string
        }
        Update: {
          analyzed_at?: string
          created_at?: string
          edited_at?: string | null
          id?: string
          model?: string | null
          owner_id?: string
          provider?: string
          result?: Json
          updated_at?: string
          version?: number
          website?: string
        }
        Relationships: []
      }
      campaigns: {
        Row: {
          analysis_version: number | null
          completed_at: string | null
          created_at: string
          id: string
          latitude: number | null
          leads_found: number
          location_label: string
          longitude: number | null
          name: string
          owner_id: string
          provider: string
          radius_km: number
          services: string[]
          status: string
          target_lead_count: number
          updated_at: string
          website: string | null
        }
        Insert: {
          analysis_version?: number | null
          completed_at?: string | null
          created_at?: string
          id?: string
          latitude?: number | null
          leads_found?: number
          location_label: string
          longitude?: number | null
          name: string
          owner_id?: string
          provider?: string
          radius_km?: number
          services?: string[]
          status?: string
          target_lead_count?: number
          updated_at?: string
          website?: string | null
        }
        Update: {
          analysis_version?: number | null
          completed_at?: string | null
          created_at?: string
          id?: string
          latitude?: number | null
          leads_found?: number
          location_label?: string
          longitude?: number | null
          name?: string
          owner_id?: string
          provider?: string
          radius_km?: number
          services?: string[]
          status?: string
          target_lead_count?: number
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      emails: {
        Row: {
          approved_at: string | null
          body: string
          created_at: string
          error_message: string | null
          id: string
          lead_id: string
          owner_id: string
          provider_message_id: string | null
          sent_at: string | null
          status: string
          subject: string
          to_email: string | null
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          body: string
          created_at?: string
          error_message?: string | null
          id?: string
          lead_id: string
          owner_id?: string
          provider_message_id?: string | null
          sent_at?: string | null
          status?: string
          subject: string
          to_email?: string | null
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          body?: string
          created_at?: string
          error_message?: string | null
          id?: string
          lead_id?: string
          owner_id?: string
          provider_message_id?: string | null
          sent_at?: string | null
          status?: string
          subject?: string
          to_email?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "emails_lead_same_owner_fk"
            columns: ["lead_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id", "owner_id"]
          },
        ]
      }
      guard_hits: {
        Row: {
          bucket: string
          hit_at: string
          id: string
        }
        Insert: {
          bucket: string
          hit_at?: string
          id?: string
        }
        Update: {
          bucket?: string
          hit_at?: string
          id?: string
        }
        Relationships: []
      }
      jobs: {
        Row: {
          attempts: number
          campaign_id: string | null
          created_at: string
          error_code: string | null
          error_message: string | null
          finished_at: string | null
          id: string
          lead_id: string | null
          owner_id: string
          payload: Json
          result: Json | null
          started_at: string | null
          status: string
          type: string
          updated_at: string
        }
        Insert: {
          attempts?: number
          campaign_id?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          finished_at?: string | null
          id?: string
          lead_id?: string | null
          owner_id?: string
          payload?: Json
          result?: Json | null
          started_at?: string | null
          status?: string
          type: string
          updated_at?: string
        }
        Update: {
          attempts?: number
          campaign_id?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          finished_at?: string | null
          id?: string
          lead_id?: string | null
          owner_id?: string
          payload?: Json
          result?: Json | null
          started_at?: string | null
          status?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "jobs_campaign_same_owner_fk"
            columns: ["campaign_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "campaigns"
            referencedColumns: ["id", "owner_id"]
          },
          {
            foreignKeyName: "jobs_lead_same_owner_fk"
            columns: ["lead_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id", "owner_id"]
          },
        ]
      }
      lead_enrichments: {
        Row: {
          completed_at: string | null
          created_at: string
          id: string
          is_simulated: boolean
          lead_id: string
          owner_id: string
          provider: string
          result: Json
          status: string
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          id?: string
          is_simulated: boolean
          lead_id: string
          owner_id?: string
          provider: string
          result?: Json
          status?: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          id?: string
          is_simulated?: boolean
          lead_id?: string
          owner_id?: string
          provider?: string
          result?: Json
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "lead_enrichments_lead_same_owner_fk"
            columns: ["lead_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id", "owner_id"]
          },
        ]
      }
      lead_sources: {
        Row: {
          created_at: string
          excerpt: string | null
          id: string
          is_simulated: boolean
          lead_id: string
          owner_id: string
          retrieved_at: string
          source_type: string
          title: string | null
          url: string
        }
        Insert: {
          created_at?: string
          excerpt?: string | null
          id?: string
          is_simulated?: boolean
          lead_id: string
          owner_id?: string
          retrieved_at?: string
          source_type?: string
          title?: string | null
          url: string
        }
        Update: {
          created_at?: string
          excerpt?: string | null
          id?: string
          is_simulated?: boolean
          lead_id?: string
          owner_id?: string
          retrieved_at?: string
          source_type?: string
          title?: string | null
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "lead_sources_lead_same_owner_fk"
            columns: ["lead_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id", "owner_id"]
          },
        ]
      }
      lead_usage: {
        Row: {
          created_at: string
          id: number
          kind: string
          owner_id: string
          provider: string
        }
        Insert: {
          created_at?: string
          id?: never
          kind: string
          owner_id?: string
          provider: string
        }
        Update: {
          created_at?: string
          id?: never
          kind?: string
          owner_id?: string
          provider?: string
        }
        Relationships: []
      }
      lead_video_requests: {
        Row: {
          asset_id: string
          created_at: string
          id: string
          owner_id: string
          provider: string
        }
        Insert: {
          asset_id: string
          created_at?: string
          id?: string
          owner_id?: string
          provider: string
        }
        Update: {
          asset_id?: string
          created_at?: string
          id?: string
          owner_id?: string
          provider?: string
        }
        Relationships: []
      }
      leads: {
        Row: {
          address: string | null
          bearing_deg: number | null
          business_name: string
          buying_signal: string | null
          campaign_id: string
          category: string | null
          contact_name: string | null
          created_at: string
          data_provider: string
          dedupe_key: string | null
          distance_km: number | null
          email: string | null
          external_place_id: string | null
          id: string
          is_simulated: boolean
          latitude: number | null
          longitude: number | null
          matched_services: string[]
          opportunity_reason: string | null
          opportunity_score: number | null
          owner_id: string
          phone: string | null
          place_category: string | null
          sales_approach: string | null
          status: string
          updated_at: string
          website: string | null
        }
        Insert: {
          address?: string | null
          bearing_deg?: number | null
          business_name: string
          buying_signal?: string | null
          campaign_id: string
          category?: string | null
          contact_name?: string | null
          created_at?: string
          data_provider?: string
          dedupe_key?: string | null
          distance_km?: number | null
          email?: string | null
          external_place_id?: string | null
          id?: string
          is_simulated?: boolean
          latitude?: number | null
          longitude?: number | null
          matched_services?: string[]
          opportunity_reason?: string | null
          opportunity_score?: number | null
          owner_id?: string
          phone?: string | null
          place_category?: string | null
          sales_approach?: string | null
          status?: string
          updated_at?: string
          website?: string | null
        }
        Update: {
          address?: string | null
          bearing_deg?: number | null
          business_name?: string
          buying_signal?: string | null
          campaign_id?: string
          category?: string | null
          contact_name?: string | null
          created_at?: string
          data_provider?: string
          dedupe_key?: string | null
          distance_km?: number | null
          email?: string | null
          external_place_id?: string | null
          id?: string
          is_simulated?: boolean
          latitude?: number | null
          longitude?: number | null
          matched_services?: string[]
          opportunity_reason?: string | null
          opportunity_score?: number | null
          owner_id?: string
          phone?: string | null
          place_category?: string | null
          sales_approach?: string | null
          status?: string
          updated_at?: string
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "leads_campaign_same_owner_fk"
            columns: ["campaign_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "campaigns"
            referencedColumns: ["id", "owner_id"]
          },
        ]
      }
      live_spend: {
        Row: {
          created_at: string
          id: string
          operation: string
          owner_id: string
          reserved_usd: number
        }
        Insert: {
          created_at?: string
          id?: string
          operation: string
          owner_id?: string
          reserved_usd: number
        }
        Update: {
          created_at?: string
          id?: string
          operation?: string
          owner_id?: string
          reserved_usd?: number
        }
        Relationships: []
      }
      profiles: {
        Row: {
          company_name: string | null
          country_code: string | null
          created_at: string
          daily_lead_target: number
          full_name: string | null
          geocoded_at: string | null
          geocoded_query: string | null
          id: string
          latitude: number | null
          location_label: string | null
          longitude: number | null
          onboarding_completed_at: string | null
          owner_id: string
          search_radius_km: number
          services: string[]
          target_customers: string[]
          updated_at: string
          website: string | null
        }
        Insert: {
          company_name?: string | null
          country_code?: string | null
          created_at?: string
          daily_lead_target?: number
          full_name?: string | null
          geocoded_at?: string | null
          geocoded_query?: string | null
          id?: string
          latitude?: number | null
          location_label?: string | null
          longitude?: number | null
          onboarding_completed_at?: string | null
          owner_id?: string
          search_radius_km?: number
          services?: string[]
          target_customers?: string[]
          updated_at?: string
          website?: string | null
        }
        Update: {
          company_name?: string | null
          country_code?: string | null
          created_at?: string
          daily_lead_target?: number
          full_name?: string | null
          geocoded_at?: string | null
          geocoded_query?: string | null
          id?: string
          latitude?: number | null
          location_label?: string | null
          longitude?: number | null
          onboarding_completed_at?: string | null
          owner_id?: string
          search_radius_km?: number
          services?: string[]
          target_customers?: string[]
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      sales_strategies: {
        Row: {
          charged_tokens: number | null
          completed_at: string | null
          created_at: string
          edited_at: string | null
          id: string
          input_tokens: number
          is_simulated: boolean
          lead_id: string
          model: string
          output_tokens: number
          owner_id: string
          provider: string
          result: Json
          status: string
          version: number
        }
        Insert: {
          charged_tokens?: number | null
          completed_at?: string | null
          created_at?: string
          edited_at?: string | null
          id?: string
          input_tokens?: number
          is_simulated: boolean
          lead_id: string
          model: string
          output_tokens?: number
          owner_id?: string
          provider: string
          result?: Json
          status?: string
          version?: number
        }
        Update: {
          charged_tokens?: number | null
          completed_at?: string | null
          created_at?: string
          edited_at?: string | null
          id?: string
          input_tokens?: number
          is_simulated?: boolean
          lead_id?: string
          model?: string
          output_tokens?: number
          owner_id?: string
          provider?: string
          result?: Json
          status?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "sales_strategies_lead_same_owner_fk"
            columns: ["lead_id", "owner_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id", "owner_id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_lead_video: {
        Args: {
          p_id: string
          p_request_id: string
          p_stage: string
          p_status: string
        }
        Returns: undefined
      }
      add_scanned_verified_lead: {
        Args: { p_lead: Json; p_sources: Json }
        Returns: string
      }
      add_verified_lead: {
        Args: { p_lead: Json; p_sources: Json }
        Returns: string
      }
      begin_lead_enrichment: {
        Args: { p_lead_id: string; p_provider: string }
        Returns: string
      }
      begin_lead_scan: { Args: { p_provider: string }; Returns: Json }
      begin_lead_video: {
        Args: {
          p_language: string
          p_lead_id: string
          p_provider: string
          p_request: Json
        }
        Returns: string
      }
      begin_sales_strategy: {
        Args: { p_lead_id: string; p_model: string; p_provider: string }
        Returns: string
      }
      cancel_lead_video: { Args: { p_id: string }; Returns: undefined }
      claim_lead_video_link_refresh: {
        Args: { p_force?: boolean; p_id: string }
        Returns: boolean
      }
      claim_lead_video_poll: { Args: { p_id: string }; Returns: boolean }
      correct_business_analysis: {
        Args: {
          p_expected_version: number
          p_result: Json
          p_services: string[]
          p_target_customers: string[]
        }
        Returns: {
          analyzed_at: string
          created_at: string
          edited_at: string | null
          id: string
          model: string | null
          owner_id: string
          provider: string
          result: Json
          updated_at: string
          version: number
          website: string
        }
        SetofOptions: {
          from: "*"
          to: "business_analyses"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      edit_sales_strategy: {
        Args: { p_expected_version: number; p_id: string; p_result: Json }
        Returns: number
      }
      finish_lead_enrichment: {
        Args: { p_id: string; p_result: Json; p_status: string }
        Returns: undefined
      }
      finish_sales_strategy: {
        Args: {
          p_id: string
          p_input_tokens: number
          p_output_tokens: number
          p_result: Json
          p_status: string
        }
        Returns: undefined
      }
      guard_peek: {
        Args: {
          p_buckets: string[]
          p_limits: number[]
          p_window_seconds: number[]
        }
        Returns: number
      }
      guard_take: {
        Args: {
          p_buckets: string[]
          p_limits: number[]
          p_window_seconds: number[]
        }
        Returns: number
      }
      is_media_url: { Args: { p_url: string }; Returns: boolean }
      lead_quota_state: { Args: never; Returns: Json }
      lead_video_daily_limit: { Args: never; Returns: number }
      lead_video_deadline: { Args: never; Returns: string }
      lead_video_timeout_message: { Args: never; Returns: string }
      live_spend_cap: { Args: never; Returns: number }
      live_spend_price: { Args: { p_operation: string }; Returns: number }
      note_lead_video_send_error: {
        Args: { p_final: boolean; p_id: string; p_message: string }
        Returns: undefined
      }
      record_lead_scan: {
        Args: { p_campaign: Json; p_leads: Json }
        Returns: Json
      }
      record_lead_video_poll_failure: {
        Args: { p_id: string; p_missing_files?: boolean }
        Returns: undefined
      }
      record_lead_video_status: {
        Args: {
          p_error: string
          p_id: string
          p_share_url: string
          p_stage: string
          p_status: string
          p_thumbnail_url: string
          p_url: string
        }
        Returns: undefined
      }
      refresh_lead_video_links: {
        Args: { p_id: string; p_thumbnail_url: string; p_url: string }
        Returns: undefined
      }
      reserve_live_spend: { Args: { p_operation: string }; Returns: number }
      save_business_analysis: {
        Args: {
          p_model: string
          p_provider: string
          p_result: Json
          p_services: string[]
          p_target_customers: string[]
          p_website: string
        }
        Returns: {
          analyzed_at: string
          created_at: string
          edited_at: string | null
          id: string
          model: string | null
          owner_id: string
          provider: string
          result: Json
          updated_at: string
          version: number
          website: string
        }
        SetofOptions: {
          from: "*"
          to: "business_analyses"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      start_analysis_run: {
        Args: { p_model: string; p_provider: string }
        Returns: number
      }
      start_lead_video_submission: { Args: { p_id: string }; Returns: number }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalAmplify">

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
  public: {
    Enums: {},
  },
} as const
