import { Redirect, useLocalSearchParams } from 'expo-router';

/** sky://add/<token> opens the scan screen with that token, which previews before sending anything. */
export default function AddLink() {
  const { token } = useLocalSearchParams<{ token: string }>();
  return <Redirect href={{ pathname: '/scan', params: { t: token ?? '' } }} />;
}
