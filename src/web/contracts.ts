export interface Branding {
  name: string;
  logoUrl: string | null;
}

export interface PasskeyDevice {
  id: number;
  label: string;
  created_at: string;
  last_used_at: string | null;
}
