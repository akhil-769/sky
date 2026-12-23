import React, { useEffect } from 'react';
import { Modal, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useVideoPlayer, VideoView } from 'expo-video';
import { IconButton } from '@/ui/components/Button';

/**
 * Full-screen playback of a received or sent video. The file is SKY's private
 * temporary copy; closing deletes it (`onClose` → dispose). No picture-in-picture,
 * no background playback, no system "now playing" card.
 */
export function VideoViewer({ uri, onClose }: { uri: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const player = useVideoPlayer(uri, (pl) => { pl.loop = false; pl.staysActiveInBackground = false; pl.showNowPlayingNotification = false; pl.play(); });
  useEffect(() => () => { try { player.pause(); } catch { /* released */ } }, [player]);
  return (
    <Modal visible animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        <VideoView player={player} style={{ flex: 1 }} contentFit="contain" nativeControls allowsPictureInPicture={false} startsPictureInPictureAutomatically={false} />
        <View style={{ position: 'absolute', top: insets.top + 8, left: 8 }}>
          <IconButton name="close" label="Close video" color="#fff" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}
