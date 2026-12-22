// Fixtures for `semgrep --test .semgrep/`: each ruleid line must be flagged, ok lines not.
// ruleid: sky-no-async-storage
import AsyncStorage from '@react-native-async-storage/async-storage';
// ok: sky-no-async-storage
import * as SecureStore from 'expo-secure-store';

export function f(token: string) {
  // ruleid: sky-no-console
  console.log(token);
  // ruleid: sky-no-math-random-for-secrets
  const id = Math.random();
  // ruleid: sky-no-dynamic-code
  eval('1');
  // ruleid: sky-no-cleartext-urls
  fetch("http://api.example.com/v1");
  // ok: sky-no-cleartext-urls
  const local = "http://127.0.0.1:8787";
  return [id, local.length, AsyncStorage, SecureStore];
}
