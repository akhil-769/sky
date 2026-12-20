import React from 'react';
import { View } from 'react-native';
import { SkySelf } from '@/features/avatar/SkySelf';
import type { AvatarConfig } from '@/features/avatar/config';
import { useTheme } from '../theme/ThemeProvider';

/** Contact picture: always a locally rendered SKY Self head. Never an online dot: Ghost Mode. */
export function ContactAvatar({ avatar, size = 52, ring, bg }: { avatar: AvatarConfig; size?: number; ring?: string; bg?: string }) {
  const { t } = useTheme();
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.36, backgroundColor: bg ?? t.surfaceAlt, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: ring ? 2 : 0, borderColor: ring }}>
      <SkySelf config={avatar} size={size * 1.05} framing="head" shadow="transparent" />
    </View>
  );
}

export function GroupAvatar({ avatars, size = 52 }: { avatars: AvatarConfig[]; size?: number }) {
  const { t } = useTheme();
  const shown = avatars.slice(0, 3);
  return (
    <View style={{ width: size * 1.1, height: size }}>
      {shown.map((a, i) => (
        <View key={i} style={{ position: 'absolute', left: i * (size * 0.22), top: (i % 2) * (size * 0.22), borderRadius: size * 0.3, borderWidth: 2, borderColor: t.bg }}>
          <ContactAvatar avatar={a} size={size * 0.62} />
        </View>
      ))}
    </View>
  );
}
