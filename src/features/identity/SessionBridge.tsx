import { useEffect } from 'react';
import { router } from 'expo-router';
import { DEFAULT_AVATAR, sanitizeAvatar } from '@/features/avatar/config';
import { useActions } from '@/state/store';
import { useSkyApi } from './api';
import { autoDeleteOf } from './types';
import { useSession } from './session';

/**
 * Copies the signed-in account into app state: the cached username and SKY ID
 * right away (works offline), then the server profile once it answers.
 */
export function SessionBridge() {
  const { status, account, revoked } = useSession();
  const api = useSkyApi();
  const a = useActions();
  useEffect(() => {
    if (status !== 'signedIn' || !account) return;
    a.updateMe({ username: account.username, skyId: account.skyId });
    let live = true;
    api.me().then((me) => {
      if (!live) return;
      a.updateMe({
        username: me.username, skyId: me.sky_id, displayName: me.display_name ?? '', bio: me.bio ?? '',
        avatar: me.avatar ? sanitizeAvatar(me.avatar) : DEFAULT_AVATAR, registrationLock: me.registration_lock,
      });
      a.updateSettings({ discoverable: me.discoverable, strangersSee: me.strangers_see, autoDelete: autoDeleteOf(me.auto_delete_days) });
    }).catch(() => {});
    return () => { live = false; };
  }, [status, account, api, a]);
  // The server stopped accepting this phone mid-session: leave the app screens.
  useEffect(() => {
    if (revoked && status === 'signedOut') router.replace('/onboarding');
  }, [revoked, status]);
  return null;
}
