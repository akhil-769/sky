import { Redirect } from 'expo-router';
import { useSession } from '@/features/identity/session';

export default function Index() {
  const { status } = useSession();
  return <Redirect href={status === 'signedIn' ? '/chats' : '/onboarding'} />;
}
