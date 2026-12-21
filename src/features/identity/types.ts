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
};

export type ConnectionRequest = { id: string; via: 'username' | 'qr' | 'pairing'; created_at: number; profile: Profile };
export type RequestsResponse = { incoming: ConnectionRequest[]; outgoing: ConnectionRequest[] };

export type TokenResponse = { access_token: string; refresh_token: string; access_expires_in: number };
export type AccountResponse = TokenResponse & { username: string; sky_id: string; device_id: string };
