import { Redirect } from 'expo-router';
import { useAppState } from '@/state/store';

export default function Index() {
  const { onboarded } = useAppState();
  return <Redirect href={onboarded ? '/chats' : '/onboarding'} />;
}
