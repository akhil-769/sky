/**
 * What the push handler shows: never message text, never a sender outside a VIBE, a
 * name only as saved in SKY; muted senders silent; each VIBE once; the delivery
 * confirmation never goes around Network Protection.
 */
import { AppState } from 'react-native';
import { handlePayload, notifyVibe, savePushNames } from '@/features/push/push';
import { onVibe } from '@/features/push/vibeBus';

const mockScheduled: { identifier?: string; content: { title: string; body: string; data: Record<string, unknown> }; trigger: unknown }[] = [];
jest.mock('expo-notifications', () => ({
  scheduleNotificationAsync: jest.fn(async (r) => { mockScheduled.push(r); return 'id'; }),
  setNotificationChannelAsync: jest.fn(async () => null),
  AndroidImportance: { HIGH: 4, DEFAULT: 3, LOW: 2 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  BackgroundNotificationTaskResult: { NoData: 1 },
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
const mockStore = new Map<string, string>();
jest.mock('@/storage/secure', () => ({
  KEYS: { pushKey: 'k', pushNames: 'n' },
  getSecure: async (k: string) => mockStore.get(k) ?? null,
  setSecure: async (k: string, v: string) => { mockStore.set(k, v); },
}));
let mockNet: { mode: string } = { mode: 'off' };
let mockApplies = true;
jest.mock('@/features/network/networkProtection', () => ({
  loadSetting: async () => mockNet,
  applySetting: () => mockApplies,
}));


const fetchMock = jest.fn(async () => ({ ok: true }));
(global as unknown as { fetch: unknown }).fetch = fetchMock;
const setState = (s: string) => Object.defineProperty(AppState, 'currentState', { value: s, configurable: true });
const flush = () => new Promise((r) => setTimeout(r, 0));
let n = 0;
const vibe = (from = 'mira', at = Date.now()) => ({
  t: 'vibe' as const, id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, from, p: 'heartbeat' as const, ack: 'A'.repeat(43), at,
});

beforeEach(() => { mockScheduled.length = 0; fetchMock.mockClear(); mockNet = { mode: 'off' }; mockApplies = true; setState('background'); });

it('a new message shows only "New message", and nothing while SKY is open', async () => {
  await handlePayload({ t: 'msg' });
  expect(mockScheduled).toHaveLength(1);
  expect(mockScheduled[0]!.content).toEqual({ title: 'SKY', body: 'New message', data: { kind: 'msg' } });
  setState('active');
  await handlePayload({ t: 'msg' });
  expect(mockScheduled).toHaveLength(1);
});

it('a VIBE shows the saved name and pattern, confirms delivery, and buzzes once', async () => {
  await savePushNames({ n: { mira: 'Mira ✨' }, m: [] });
  const seen: string[] = [];
  const off = onVibe((e) => seen.push(e.id));
  const v = vibe();
  await handlePayload(v);
  await handlePayload(v); // the same VIBE again (socket and push)
  await notifyVibe({ id: v.id, from: v.from, p: v.p, at: v.at });
  await flush();
  off();
  expect(seen).toEqual([v.id]);
  expect(mockScheduled).toHaveLength(1);
  expect(mockScheduled[0]!.content.title).toBe('VIBE');
  expect(mockScheduled[0]!.content.body).toBe('Mira ✨ · Heartbeat');
  expect(JSON.stringify(mockScheduled[0])).not.toContain(v.ack); // the token never reaches the notification
  expect(fetchMock).toHaveBeenCalled();
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
  expect(url).toMatch(/\/v1\/vibes\/ack$/);
  expect(JSON.parse(init.body)).toEqual({ ack: v.ack });
});

it('unknown senders show as @username; locked chats as the name the app saved ("Someone")', async () => {
  await savePushNames({ n: { quinx: 'Someone' }, m: [] });
  await handlePayload(vibe('zedx'));
  await handlePayload(vibe('quinx'));
  expect(mockScheduled.map((s) => s.content.body)).toEqual(['@zedx · Heartbeat', 'Someone · Heartbeat']);
});

it('muted senders: delivered (the sender sees it) but silent', async () => {
  await savePushNames({ n: {}, m: ['mira'] });
  await handlePayload(vibe('mira'));
  await flush();
  expect(mockScheduled).toHaveLength(0);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('a late VIBE is shown as missed, on the silent channel', async () => {
  await savePushNames({ n: {}, m: [] });
  await handlePayload(vibe('mira', Date.now() - 10 * 60_000));
  expect(mockScheduled[0]!.content.title).toBe('Missed VIBE');
});

it('with Network Protection on but not applied, the confirmation is not sent (no leak around the proxy)', async () => {
  await savePushNames({ n: {}, m: [] });
  mockNet = { mode: 'tor' };
  mockApplies = false;
  await handlePayload(vibe());
  await flush();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(mockScheduled).toHaveLength(1); // still shown
});

it('the saved names stay small enough for the keystore', async () => {
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`user${i}`, 'A long display name here']));
  await savePushNames({ n: many, m: [] });
  expect(mockStore.get('n')!.length).toBeLessThan(2048);
});
