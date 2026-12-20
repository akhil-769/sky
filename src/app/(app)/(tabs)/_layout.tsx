import { Tabs } from 'expo-router';
import { TabBar } from '@/ui/components/TabBar';

export default function TabsLayout() {
  return (
    <Tabs tabBar={(props) => <TabBar {...props} />} screenOptions={{ headerShown: false }}>
      <Tabs.Screen name="chats" options={{ title: 'chats' }} />
      <Tabs.Screen name="people" options={{ title: 'people' }} />
      <Tabs.Screen name="stickers" options={{ title: 'stickers' }} />
      <Tabs.Screen name="settings" options={{ title: 'settings' }} />
    </Tabs>
  );
}
