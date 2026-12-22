import type { AvatarConfig } from '@/features/avatar/config';

/** A person as the server lets me see them. */
export type Profile = {
  username: string;
  sky_id: string;
  display_name: string | null;
  bio: string | null;
  avatar: AvatarConfig | null;
  connected: boolean;
  request?: 'none' | 'incoming' | 'outgoing';
  status?: 'sent' | 'connected';
};

export type MeResponse = {
  username: string;
  sky_id: string;
  device_id: string;
  discoverable: boolean;
  display_name: string | null;
  bio: string | null;
  avatar: AvatarConfig | null;
  strangers_see: { displayName: boolean; avatar: boolean; bio: boolean };
  registration_lock: boolean;
  /** Delete the account after this many days without using SKY; 0 = never. */
  auto_delete_days: number;
  /** The day the account is deleted if SKY isn't used before then (yyyy-mm-dd). */
  delete_after: string | null;
};

/** The app's choices and the server's days (6 months = 183 days). */
export const AUTO_DELETE_DAYS = { off: 0, '30d': 30, '90d': 90, '6m': 183, '1y': 365 } as const;
export const autoDeleteOf = (days: number) =>
  (Object.keys(AUTO_DELETE_DAYS) as (keyof typeof AUTO_DELETE_DAYS)[]).find((k) => AUTO_DELETE_DAYS[k] === days) ?? 'off';

export type ConnectionRequest = { id: string; via: 'username' | 'qr' | 'pairing'; created_at: number; profile: Profile };
export type RequestsResponse = { incoming: ConnectionRequest[]; outgoing: ConnectionRequest[] };

export type TokenResponse = { access_token: string; refresh_token: string; access_expires_in: number };
export type AccountResponse = TokenResponse & { username: string; sky_id: string; device_id: string };
