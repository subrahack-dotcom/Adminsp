export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      bot_users: {
        Row: {
          balance: number
          country: string
          first_name: string
          is_banned: boolean
          is_reseller: boolean
          joined_at: string
          ref_balance: number
          referred_by: number | null
          state: string | null
          state_payload: NonNullable<Json>
          telegram_id: number
          username: string | null
        }
        ComputedFields: never
        Insert: {
          balance?: number
          country?: string
          first_name?: string
          is_banned?: boolean
          is_reseller?: boolean
          joined_at?: string
          ref_balance?: number
          referred_by?: number | null
          state?: string | null
          state_payload?: NonNullable<Json>
          telegram_id: number
          username?: string | null
        }
        Update: {
          balance?: number
          country?: string
          first_name?: string
          is_banned?: boolean
          is_reseller?: boolean
          joined_at?: string
          ref_balance?: number
          referred_by?: number | null
          state?: string | null
          state_payload?: NonNullable<Json>
          telegram_id?: number
          username?: string | null
        }
        Relationships: []
      }
      categories: {
        Row: {
          emoji: string
          id: string
          name: string
          sort: number
        }
        ComputedFields: never
        Insert: {
          emoji?: string
          id?: string
          name: string
          sort?: number
        }
        Update: {
          emoji?: string
          id?: string
          name?: string
          sort?: number
        }
        Relationships: []
      }
      coupons: {
        Row: {
          code: string
          created_at: string
          percent: number
          telegram_id: number
          used: boolean
        }
        ComputedFields: never
        Insert: {
          code: string
          created_at?: string
          percent: number
          telegram_id: number
          used?: boolean
        }
        Update: {
          code?: string
          created_at?: string
          percent?: number
          telegram_id?: number
          used?: boolean
        }
        Relationships: []
      }
      deposits: {
        Row: {
          amount: number
          created_at: string
          id: string
          status: string
          telegram_id: number
          utr: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          id?: string
          status?: string
          telegram_id: number
          utr: string
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          status?: string
          telegram_id?: number
          utr?: string
        }
        Relationships: []
      }
      keys: {
        Row: {
          created_at: string
          id: string
          is_sold: boolean
          key_text: string
          plan_id: string
          sold_at: string | null
          sold_to: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          is_sold?: boolean
          key_text: string
          plan_id: string
          sold_at?: string | null
          sold_to?: number | null
        }
        Update: {
          created_at?: string
          id?: string
          is_sold?: boolean
          key_text?: string
          plan_id?: string
          sold_at?: string | null
          sold_to?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "keys_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "plans"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          amount: number
          created_at: string
          id: string
          key_id: string | null
          plan_id: string
          telegram_id: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          id?: string
          key_id?: string | null
          plan_id: string
          telegram_id: number
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          key_id?: string | null
          plan_id?: string
          telegram_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "orders_key_id_fkey"
            columns: ["key_id"]
            isOneToOne: false
            referencedRelation: "keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "plans"
            referencedColumns: ["id"]
          },
        ]
      }
      plans: {
        Row: {
          id: string
          label: string
          price: number
          product_id: string
          reseller_price: number | null
          sort: number
        }
        ComputedFields: never
        Insert: {
          id?: string
          label: string
          price: number
          product_id: string
          reseller_price?: number | null
          sort?: number
        }
        Update: {
          id?: string
          label?: string
          price?: number
          product_id?: string
          reseller_price?: number | null
          sort?: number
        }
        Relationships: [
          {
            foreignKeyName: "plans_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          category_id: string
          emoji: string
          id: string
          is_active: boolean
          name: string
        }
        ComputedFields: never
        Insert: {
          category_id: string
          emoji?: string
          id?: string
          is_active?: boolean
          name: string
        }
        Update: {
          category_id?: string
          emoji?: string
          id?: string
          is_active?: boolean
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      referral_earnings: {
        Row: {
          amount: number
          created_at: string
          id: string
          order_id: string
          referrer_id: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          id?: string
          order_id: string
          referrer_id: number
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          order_id?: string
          referrer_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "referral_earnings_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      service_plans: {
        Row: {
          id: string
          label: string
          price: number
          service_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          label: string
          price: number
          service_id: string
        }
        Update: {
          id?: string
          label?: string
          price?: number
          service_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_plans_service_id_fkey"
            columns: ["service_id"]
            isOneToOne: false
            referencedRelation: "services"
            referencedColumns: ["id"]
          },
        ]
      }
      service_requests: {
        Row: {
          amount: number
          created_at: string
          id: string
          input_id: string
          plan_id: string
          status: string
          telegram_id: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          id?: string
          input_id: string
          plan_id: string
          status?: string
          telegram_id: number
        }
        Update: {
          amount?: number
          created_at?: string
          id?: string
          input_id?: string
          plan_id?: string
          status?: string
          telegram_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "service_requests_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "service_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      services: {
        Row: {
          id: string
          name: string
          sort: number
        }
        ComputedFields: never
        Insert: {
          id?: string
          name: string
          sort?: number
        }
        Update: {
          id?: string
          name?: string
          sort?: number
        }
        Relationships: []
      }
      settings: {
        Row: {
          admin_chat_id: number | null
          admin_username: string
          id: number
          referral_pct: number
          reseller_min_deposit: number
          shop_name: string
          spin_odds: NonNullable<Json>
          top_buyer_prize: number
          upi_id: string
          upi_qr_url: string | null
          video_file_id: string | null
        }
        ComputedFields: never
        Insert: {
          admin_chat_id?: number | null
          admin_username?: string
          id?: number
          referral_pct?: number
          reseller_min_deposit?: number
          shop_name?: string
          spin_odds?: NonNullable<Json>
          top_buyer_prize?: number
          upi_id?: string
          upi_qr_url?: string | null
          video_file_id?: string | null
        }
        Update: {
          admin_chat_id?: number | null
          admin_username?: string
          id?: number
          referral_pct?: number
          reseller_min_deposit?: number
          shop_name?: string
          spin_odds?: NonNullable<Json>
          top_buyer_prize?: number
          upi_id?: string
          upi_qr_url?: string | null
          video_file_id?: string | null
        }
        Relationships: []
      }
      spins: {
        Row: {
          prize_type: string
          prize_value: number
          spin_date: string
          telegram_id: number
        }
        ComputedFields: never
        Insert: {
          prize_type: string
          prize_value?: number
          spin_date: string
          telegram_id: number
        }
        Update: {
          prize_type?: string
          prize_value?: number
          spin_date?: string
          telegram_id?: number
        }
        Relationships: []
      }
      telegram_updates: {
        Row: {
          created_at: string
          update_id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          update_id: number
        }
        Update: {
          created_at?: string
          update_id?: number
        }
        Relationships: []
      }
      ticket_messages: {
        Row: {
          created_at: string
          from_admin: boolean
          id: string
          text: string
          ticket_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          from_admin?: boolean
          id?: string
          text: string
          ticket_id: string
        }
        Update: {
          created_at?: string
          from_admin?: boolean
          id?: string
          text?: string
          ticket_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ticket_messages_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      tickets: {
        Row: {
          created_at: string
          id: string
          status: string
          telegram_id: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id: string
          status?: string
          telegram_id: number
        }
        Update: {
          created_at?: string
          id?: string
          status?: string
          telegram_id?: number
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      adjust_balance: {
        Args: { p_delta: number; p_user: number }
        Returns: Json
      }
      approve_deposit: { Args: { p_id: string }; Returns: Json }
      buy_plan: { Args: { p_plan: string; p_user: number }; Returns: Json }
      buy_service: {
        Args: { p_input: string; p_plan: string; p_user: number }
        Returns: Json
      }
      claim_first_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      do_spin: {
        Args: { p_day: string; p_type: string; p_user: number; p_value: number }
        Returns: Json
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      plan_stock: {
        Args: { p_product?: string }
        Returns: {
          plan_id: string
          stock: number
        }[]
      }
      reject_deposit: { Args: { p_id: string }; Returns: Json }
      set_service_status: {
        Args: { p_id: string; p_status: string }
        Returns: Json
      }
      shop_overview: {
        Args: { p_day_start: string; p_month_start: string }
        Returns: Json
      }
      top_buyers: { Args: { p_from: string; p_user: number }; Returns: Json }
      user_stats: { Args: { p_user: number }; Returns: Json }
    }
    Enums: {
      app_role: "admin" | "user"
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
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
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const
