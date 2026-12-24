import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, ScrollView, TextInput, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { pickPhoto } from '@/features/media/photo';
import { useGroups } from '@/features/groups/GroupProvider';
import { pickVideo, videoFile, type VideoFile } from '@/features/media/video';
import { VideoViewer } from '@/features/media/VideoViewer';
import { StickerTray } from '@/features/stickers/StickerTray';
import { GifPicker } from '@/features/media/GifPicker';
import { EffectBurst } from '@/features/personality/EffectBurst';
import { useScreenProtection, useScreenshotDetection } from '@/features/media/screen';
import { VIEW_LIMITS, type ViewLimit } from '@/features/messaging/protocol';
import { viewLabel } from '@/features/messaging/preview';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated from 'react-native-reanimated';
import { StatusBar } from 'expo-status-bar';
import { peerId, useActions, useAppState, useContactName } from '@/state/store';
import type { Message } from '@/features/messaging/types';
import { CUSTOM_TTL_MAX_MS, EXPIRY_PRESETS, clampCustomTtl, ttlLabel } from '@/features/messaging/expiry';
import { MessageBubble, type BubbleCtx } from '@/features/messaging/components/MessageBubble';
import { TypingBubble } from '@/features/messaging/components/TypingBubble';
import { createArrivals, type Arrivals } from '@/features/messaging/arrivals';
import { VIBE_PATTERNS } from '@/features/vibe/patterns';
import { previewPattern } from '@/features/vibe/preview';
import { Backdrop } from '@/ui/components/Backdrop';
import { Button, IconButton } from '@/ui/components/Button';
import { Field, Row, Tag } from '@/ui/components/Controls';
import { EmptyState } from '@/ui/components/EmptyState';
import { Icon, type IconName } from '@/ui/components/Icon';
import { ContactAvatar, GroupAvatar } from '@/ui/components/People';
import { Press } from '@/ui/components/Press';
import { T } from '@/ui/components/T';
import { useSheet, type PhaseInfo } from '@/ui/components/PhaseSheet';
import { useTheme } from '@/ui/theme/ThemeProvider';
import { CHAT_FONTS, CHAT_TEXT_SIZES, contrast, effectiveChatFont, personalityById, withBubble } from '@/ui/theme/themes';
import { CURSIVE_INPUT, fonts, palette } from '@/ui/theme/tokens';
import { useNowUntil } from '@/ui/hooks';
import { arrive, messageIn } from '@/ui/motion';
import { MINUTE } from '@/lib/time';
import { useMessenger } from '@/features/messaging/MessengerProvider';
import { VoiceRecorder } from '@/features/media/VoiceRecorder';
import { getRecordingPermissionsAsync } from 'expo-audio';
import { MessageActions, type MessageAction } from '@/features/messaging/components/MessageActions';
import { useLock } from '@/features/lock/LockProvider';
import { isTextMime, openDocument, pickDocument } from '@/features/media/files';
import { strFromU8 } from '@/features/messaging/utf8';
import { EmojiPicker } from '@/features/messaging/components/EmojiPicker';
import { ReportForm } from '@/features/safety/ReportForm';
import { useSkyApi } from '@/features/identity/api';
import { PollComposer } from '@/features/messaging/components/PollComposer';
import { PollVotes } from '@/features/messaging/components/PollBubble';
import { DOUBLE_TAP_REACTION, reactionOf, reactionSummary, toggleChoice } from '@/features/messaging/reactions';

const NAME_COLORS_DARK = [palette.lime, palette.pink, palette.lavender, '#00E5FF', palette.sunset];
const NAME_COLORS_LIGHT = [palette.violet, '#C2185B', palette.electric, '#0F7B5F', '#B4480F'];

const ATTACHMENTS: { id: 'photo' | 'camera' | 'video' | 'voice' | 'file' | 'poll' | 'gif' | 'vibe'; label: string; icon?: IconName }[] = [
  { id: 'photo', label: 'Photo', icon: 'image' }, { id: 'camera', label: 'SKY Camera', icon: 'camera' }, { id: 'video', label: 'Video', icon: 'play' }, { id: 'voice', label: 'Voice', icon: 'mic' },
  { id: 'file', label: 'File', icon: 'file' }, { id: 'poll', label: 'Poll', icon: 'check' }, { id: 'gif', label: 'GIF' }, { id: 'vibe', label: 'VIBE', icon: 'vibe' },
];

type Handlers = {
  react: (m: Message, e: string) => void;
  vote: (m: Message, option: string) => void;
  showVotes: (m: Message) => void;
  showReactions: (m: Message) => void;
  openFile: (m: Extract<Message, { kind: 'file' }>) => Promise<void>;
  openVideo: (m: Extract<Message, { kind: 'video' }>) => Promise<void>;
};

/** One message in the list. It animates in only if it turned up while the chat was open. */
const ChatRow = memo(function ChatRow({ m, ctx, firstInRun, quoted, effect, arrivals, lifted }: { m: Message; ctx: BubbleCtx; firstInRun: boolean; quoted?: Message; effect: 'none' | 'pop' | 'bounce'; arrivals: Arrivals; /** The long-press menu is holding it, so it isn't also here. */ lifted: boolean }) {
  const [entering] = useState(() => (arrivals.claim(m.id, m.sentAt, Date.now()) && ctx.lively ? messageIn(m.from === 'me', m.kind === 'event' ? 'none' : effect) : undefined));
  return (
    <Animated.View entering={entering} style={{ transformOrigin: m.from === 'me' ? 'right bottom' : 'left bottom' }}>
      <View style={{ opacity: lifted ? 0 : 1 }}>
        <MessageBubble m={m} ctx={ctx} firstInRun={firstInRun} quoted={quoted} />
      </View>
    </Animated.View>
  );
});

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const state = useAppState();
  const a = useActions();
  const nameOf = useContactName();
  const skyApi = useSkyApi();
  const sheet = useSheet();
  const { textScale, effects, reduceMotion, cursive } = useTheme();
  const insets = useSafeAreaInsets();
  const chat = state.chats[id];
  const stored = state.messages[id];
  const messages = useMemo(() => stored ?? [], [stored]);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [tray, setTray] = useState<'none' | 'attach' | 'stickers' | 'gifs'>('none');
  const [recording, setRecording] = useState(false);
  const [listenOnce, setListenOnce] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const groupTyping = useGroups().typing[id];
  const [playing, setPlaying] = useState<VideoFile | null>(null);
  // The decrypted copy exists only while it plays.
  useEffect(() => () => playing?.dispose(), [playing]);
  // The long-press menu: which message, and where the finger was.
  const [menu, setMenu] = useState<{ id: string; y: number } | null>(null);
  // Only the screen in front reports screenshots (the photo viewer reports its own).
  const focused = useRef(false);
  useFocusEffect(useCallback(() => { focused.current = true; return () => { focused.current = false; }; }, []));
  const msgr = useMessenger();
  const lock = useLock();
  // Real chats: 1:1 over Signal (`peer`), or a group over MLS (`group`, features/groups).
  const realGroup = !!chat?.group;
  const real = !!chat?.peer || realGroup;
  // A real group this device can't post to (not added yet, or left).
  const closed = !!chat?.group && (!!chat.group.pending || !!chat.group.left);
  // Locked chats: no screenshots, recordings or recents thumbnail (Android).
  useScreenProtection(`chat:${id}`, !!state.lock.lockedIds[id]);
  useScreenshotDetection(() => { if (real && focused.current) msgr.reportScreenshot(id, 'chat'); });
  const [mountedAt] = useState(() => Date.now());
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => { if (chat?.unread) a.markRead(id); }, [id, chat?.unread, a]);

  // Real chats: tell the messenger what's on screen, and send read receipts (if Ghost Mode allows).
  const { setViewing, markSeen } = msgr;
  useEffect(() => { setViewing(id); return () => setViewing(null); }, [id, setViewing]);
  useEffect(() => { if (real) markSeen(id); }, [real, id, messages.length, markSeen]);

  const p = useMemo(() => withBubble(personalityById(chat?.personality ?? 'midnight'), chat?.mineColor), [chat?.personality, chat?.mineColor]);
  const font = effectiveChatFont(chat?.font ?? 'inter', cursive);
  const isGroup = chat?.kind === 'group';
  const contact = chat && !isGroup ? state.contacts[chat.members[0]!] : undefined;

  // Effects: play each message's animation once, if it arrived while this chat is open.
  const [burst, setBurst] = useState<{ id: string; kind: 'confetti' | 'hearts' } | null>(null);
  const played = useRef(new Set<string>());
  useEffect(() => {
    if (!effects || reduceMotion) return;
    const last = [...messages].reverse().find((m) => m.fx && m.sentAt >= mountedAt - 3000 && !played.current.has(m.id));
    if (last?.fx) { played.current.add(last.id); setBurst({ id: last.id, kind: last.fx }); }
  }, [messages, effects, reduceMotion, mountedAt]);
  const endBurst = useCallback(() => setBurst(null), []);

  // The bubbles are only redrawn when something they show changes, so what they call
  // goes through this ref instead of being a new function on every keystroke.
  const live = useRef<Handlers>(null as unknown as Handlers);
  useEffect(() => { live.current = { react, vote, showVotes, showReactions, openFile, openVideo }; });
  const [arrivals] = useState(() => createArrivals(messages.map((m) => m.id)));
  const { retry, loadVoice, loadImage } = msgr;

  const ctx: BubbleCtx = useMemo(() => ({
    p,
    fontFamily: CHAT_FONTS[font].regular,
    fontSize: Math.round(CHAT_TEXT_SIZES[chat?.textSize ?? 1] * textScale * CHAT_FONTS[font].scale),
    lineHeightFactor: CHAT_FONTS[font].style === 'script' ? 1.5 : 1.38,
    isGroup,
    nameOf: (cid) => (cid === 'me' ? 'You' : nameOf(cid)),
    nameColor: (cid) => {
      const list = p.dark ? NAME_COLORS_DARK : NAME_COLORS_LIGHT;
      return list[Math.max(0, chat?.members.indexOf(cid) ?? 0) % list.length]!;
    },
    avatarOf: (cid) => state.contacts[cid]?.avatar,
    myAvatar: state.me.avatar,
    chatPeer: !isGroup ? chat?.members[0] : undefined,
    lively: effects && !reduceMotion,
    motion: !reduceMotion,
    onLongPress: (m, y) => { if (m.kind !== 'event') setMenu({ id: m.id, y }); },
    onDoubleTap: (m) => live.current.react(m, DOUBLE_TAP_REACTION),
    onVote: (m, o) => live.current.vote(m, o),
    onShowVotes: (m) => live.current.showVotes(m),
    onShowReactions: (m) => live.current.showReactions(m),
    onKeyChange: real && chat?.peer ? () => router.push(`/safety/${encodeURIComponent(chat.peer!)}`) : undefined,
    onReact: (m, e) => live.current.react(m, e),
    loadVoice: real ? loadVoice : undefined,
    loadImage: real ? loadImage : undefined,
    onOpenFile: real ? (m) => live.current.openFile(m) : undefined,
    onOpenVideo: real ? (m) => live.current.openVideo(m) : undefined,
    onRetry: real ? retry : undefined,
    onReplayVibe: (pat) => previewPattern(VIBE_PATTERNS.find((v) => v.id === pat)?.timings ?? []),
    onVibeBack: real ? (pat) => router.push({ pathname: '/vibe/[id]', params: { id, pattern: pat } }) : undefined,
  }), [p, font, chat?.textSize, chat?.members, chat?.peer, textScale, isGroup, nameOf, state.contacts, state.me.avatar, effects, reduceMotion, id, real, retry, loadVoice, loadImage]);

  /** One reaction per person (WhatsApp): a new one replaces mine, the same one again removes it. */
  function react(m: Message, e: string) {
    if (m.kind === 'event') return;
    if (!real) return a.toggleReaction(id, m.id, e);
    msgr.sendReaction(id, m.id, e, reactionOf(m.reactions, 'me') !== e);
  }

  function vote(m: Message, optionId: string) {
    if (m.kind !== 'poll') return;
    if (real) msgr.sendVote(id, m.id, toggleChoice(m, 'me', optionId));
    else a.vote(id, m.id, optionId);
  }

  function showVotes(m: Message) {
    if (m.kind !== 'poll') return;
    sheet.sheet({ title: 'Votes', render: () => <PollVotes m={m} nameOf={(c) => nameOf(c)} /> });
  }

  function showReactions(m: Message) {
    const list = reactionSummary(m.reactions);
    sheet.sheet({
      title: 'Reactions',
      render: (close) => (
        <View style={{ gap: 4 }}>
          {list.flatMap((r) => r.who.map((w) => (
            <Row key={`${r.emoji}-${w}`} label={w === 'me' ? 'You' : nameOf(w)} detail={w === 'me' ? 'Tap to remove' : undefined}
              right={<T style={{ fontSize: 24 }}>{r.emoji}</T>}
              onPress={w === 'me' ? () => { react(m, r.emoji); close(); } : undefined} />
          )))}
        </View>
      ),
    });
  }

  function openPicker(m: Message) {
    sheet.sheet({ title: 'React', render: (close) => <EmojiPicker selected={reactionOf(m.reactions, 'me')} onPick={(e) => { react(m, e); close(); }} /> });
  }

  const openPoll = () => sheet.sheet({
    title: 'New poll',
    render: (close) => (
      <PollComposer onSend={({ question, options, multi }) => {
        close();
        if (real) msgr.sendBody(id, { kind: 'poll', question, options, ...(multi ? { multi: true as const } : {}) });
        else a.send(id, { kind: 'poll', question, options: options.map((o) => ({ ...o, votes: [] })), multi });
      }} />
    ),
  });


  // Typing expires by itself: this wakes up exactly when the next "typing…" runs out.
  const now = useNowUntil(realGroup ? Object.values(groupTyping ?? {}) : real ? [msgr.typing[chat!.peer!] ?? 0] : []);

  if (!chat) {
    return (
      <View style={{ flex: 1, padding: 24, paddingTop: insets.top + 24, backgroundColor: palette.navy900, gap: 16 }}>
        <T v="h2" color={palette.softWhite}>This chat is gone.</T>
        <T color="#8C93BD">It was left or deleted. Nothing remains on this phone.</T>
        <Button label="Back to chats" onPress={() => router.replace('/chats')} />
      </View>
    );
  }

  const title = isGroup ? chat.name! : nameOf(chat.members[0]!);
  const typers = realGroup ? Object.entries(groupTyping ?? {}).filter(([, until]) => until > now).map(([u]) => nameOf(peerId(u))) : [];
  const peerTyping = realGroup ? typers.length > 0 : real && (msgr.typing[chat.peer!] ?? 0) > now;
  const peerActive = real && msgr.active.includes(chat.peer!);
  const subtitle = peerTyping ? (typers.length ? `${typers.slice(0, 2).join(', ')}${typers.length > 2 ? ` +${typers.length - 2}` : ''} typing…` : 'typing…') : peerActive ? `active now · @${contact?.username}` : isGroup ? chat.members.map((m) => nameOf(m)).join(', ') + ', you' : contact?.alias ? `your alias for @${contact.username}` : `@${contact?.username}`;
  const reversed = [...messages].reverse();
  const quotedOf = (m: Message) => (m.replyTo ? messages.find((x) => x.id === m.replyTo) : undefined);


  const sendWithEffect = () => {
    const v = text.trim();
    if (!v || editing || !real) return;
    sheet.sheet({
      title: 'Send with an effect',
      render: (close) => (
        <View style={{ gap: 10 }}>
          {([['confetti', 'Confetti', 'Bursts over the chat for both of you'], ['hearts', 'Floating hearts', 'Hearts drift up the screen']] as const).map(([fx, label, detail]) => (
            <Row key={fx} label={label} detail={detail} onPress={() => { close(); msgr.sendBody(id, { kind: 'text', text: v }, replyTo?.id, fx); setReplyTo(null); setText(''); msgr.setTyping(id, false); }} />
          ))}
          <T v="small" muted>It plays once, on phones with effects on and Reduce Motion off.</T>
        </View>
      ),
    });
  };

  const send = () => {
    const v = text.trim();
    if (!v) return;
    if (real) {
      if (editing) { msgr.sendEdit(id, editing.id, v); setEditing(null); }
      else { msgr.sendBody(id, { kind: 'text', text: v }, replyTo?.id); setReplyTo(null); }
      msgr.setTyping(id, false);
    } else if (editing) { a.editMessage(id, editing.id, v); setEditing(null); }
    else { a.send(id, { kind: 'text', text: v, replyTo: replyTo?.id }); setReplyTo(null); }
    setText('');
  };

  const openTimer = () => sheet.sheet({
    title: 'Disappearing timer',
    render: (close) => <TimerPicker current={chat.ttlMs} onPick={(ms) => { if (real) msgr.sendTimer(id, ms); else a.setTimer(id, ms); close(); }} />,
  });

  const openMenu = () => sheet.sheet({
    title: title,
    render: (close) => (
      <ScrollView style={{ maxHeight: 520 }}>
        {realGroup ? <Row label="Group info" detail="Members, invites, links, settings" onPress={() => { close(); router.push(`/group/${id}`); }} /> : null}
        <Row label="Chat personality" detail={`${p.name} · ${CHAT_FONTS[font].label} · fonts, symbols, effects`} onPress={() => { close(); router.push(`/personality/${id}`); }} />
        <Row label="Disappearing timer" detail={`${ttlLabel(chat.ttlMs)} from when each message is sent${realGroup ? ' · set by admins' : ''}`} onPress={() => { close(); if (realGroup) router.push(`/group/${id}`); else setTimeout(openTimer, 350); }} />
        {!isGroup && contact ? <Row label="Private alias" detail={contact.alias ? `You call them “${contact.alias}”` : 'Rename them just for you'} onPress={() => { close(); setTimeout(openAlias, 350); }} /> : null}
        {!isGroup ? <Row label="Send a VIBE" detail={real ? 'A real buzz on their phone, if you both allow it' : 'Demo chat: nothing is sent'} onPress={() => { close(); router.push(`/vibe/${id}`); }} /> : null}
        <Row label={chat.locked ? 'Move back to inbox' : 'Lock chat'} detail={chat.locked ? 'Unlocked and shown in your inbox again' : 'Sealed with your PIN and hidden from your inbox'} onPress={async () => {
          close();
          if (chat.locked) { lock.unlockChat(id); return; }
          const r = await lock.lockChat(id);
          if (r === 'needs_pin') router.push('/lock-settings');
          else router.replace('/chats');
        }} />
        <Row label={chat.muted ? 'Unmute' : 'Mute'} onPress={() => { if (real) msgr.savePrefs(id, { muted: !chat.muted }); else a.patchChat(id, { muted: !chat.muted }); close(); }} detail={chat.muted ? 'Muted: no alerts from this chat' : 'Alerts on'} right={<Tag kind={chat.muted ? 'prototype' : 'live'} text={chat.muted ? 'Muted' : 'Alerts on'} />} />
        {realGroup ? null : real && chat.peer
          ? <Row label="Verify safety number" detail="Compare 60 digits or scan each other’s code" onPress={() => { close(); router.push(`/safety/${encodeURIComponent(chat.peer!)}`); }} />
          : <Row label="Verify safety number" detail="Compare keys in person" onPress={() => { close(); setTimeout(() => sheet.show({ title: 'Safety numbers', kind: 'notice', body: 'Available in real chats: compare a 60-digit number or scan each other’s code to confirm no one is in the middle.' }), 350); }} />}
        {isGroup ? <Row label="Invite link & QR" detail="Expiring, revocable invites" onPress={() => { close(); if (realGroup) { router.push(`/group/${id}`); return; } setTimeout(() => sheet.show({ title: 'Group invites', kind: 'notice', body: 'Invite links and QR invites with expiry, revocation and optional admin approval. Group encryption uses MLS (RFC 9420): people who are removed can’t read anything new.' }), 350); }} /> : null}
        <Row label={isGroup ? 'Leave group' : 'Delete chat'} danger onPress={() => { close(); if (realGroup) { router.push(`/group/${id}`); return; } a.leaveChat(id); router.replace('/chats'); }} />
        <Row label="Report" danger detail="You choose which messages to include" onPress={() => { close(); if (realGroup) { router.push(`/group/${id}`); return; } if (chat.peer) { setTimeout(openReport, 350); return; } setTimeout(() => sheet.show({ title: 'Reporting', kind: 'notice', body: 'Demo chats can’t be reported. In real chats, reports include only the specific messages you pick, decrypted on your phone and sent to SKY’s safety team. Nothing else in the chat is shared.' }), 350); }} />
      </ScrollView>
    ),
  });

  /** 1:1 report (real chats): their last 20 messages to pick from; optionally block them. */
  const openReport = () => {
    const peer = chat?.peer;
    if (!peer) return;
    const recent = messages.filter((m) => m.from !== 'me' && m.kind === 'text').slice(-20)
      .map((m) => ({ id: m.id, text: `${nameOf(m.from)}: ${(m as { text: string }).text}` }));
    sheet.sheet({
      title: `Report ${nameOf(chat.members[0]!)}`,
      render: (close) => <ReportForm recent={recent}
        intro="SKY can’t read this chat. Pick messages to include if you want SKY’s safety team to see them; they’re sent as you see them here, and nothing else is shared. They aren’t told who reported them."
        blockLabel={`Also block @${peer}`}
        onSend={async (reason, evidence, block) => {
          await skyApi.reportAccount(peer, reason, evidence);
          if (block) {
            await skyApi.block(peer);
            msgr.refreshConnections().catch(() => {});
          }
          close();
          if (block) router.replace('/chats');
        }} />,
    });
  };

  const openAlias = () => sheet.sheet({
    title: 'Private alias',
    render: (close) => <AliasEditor initial={contact?.alias ?? ''} username={contact?.username ?? ''} onSave={(v) => { if (real) msgr.savePrefs(id, { alias: v }); else a.setAlias(contact!.id, v); close(); }} />,
  });

  const sendPhoto = async (views?: ViewLimit) => {
    try {
      const photo = await pickPhoto();
      if (!photo) return;
      setPhotoBusy(true);
      await msgr.sendImage(id, photo, views);
    } catch (e) {
      const big = e instanceof Error && e.message === 'photo_too_big';
      sheet.show({ title: 'Photo not sent', kind: 'notice', body: big ? 'It’s too large to send, even after shrinking it.' : 'It couldn’t be prepared or uploaded. Check your connection and try again.' });
    } finally {
      setPhotoBusy(false);
    }
  };

  const choosePhotoLimit = () => sheet.sheet({
    title: 'Send a photo',
    render: (close) => (
      <View style={{ gap: 10 }}>
        <T v="small" muted>Opens your phone’s photo picker: SKY gets only the photo you pick, with no permission. Location, camera and time details are removed before it’s encrypted.</T>
        {VIEW_LIMITS.map((v) => (
          <Row key={v} label={v === 1 ? 'View once' : `${viewLabel(v)}`} detail={v === 1 ? 'Gone from SKY after one look' : `Can be opened ${v} times`} onPress={() => { close(); setTimeout(() => sendPhoto(v), 350); }} />
        ))}
        <Row label="Until it expires" detail="Shown in the chat until the timer runs out" onPress={() => { close(); setTimeout(() => sendPhoto(), 350); }} />
        <Row label="Edit first" detail="Add your SKY Self, stickers, text or doodles" onPress={() => { close(); router.push(`/camera/${id}`); }} />
        <T v="small" muted>SKY counts views on the server. It can’t stop a screenshot on every phone or another camera.</T>
      </View>
    ),
  });

  // §27: SKY explains before the system asks. The prompt itself comes from
  // VoiceRecorder, which mounts only after this.
  const startVoice = async () => {
    const p = await getRecordingPermissionsAsync().catch(() => null);
    if (p?.granted) { setRecording(true); return; }
    if (p && !p.canAskAgain) {
      sheet.show({ title: 'Microphone is off', kind: 'notice', body: 'SKY needs the microphone only to record voice notes. You can allow it in your phone’s settings; everything else works without it.' });
      return;
    }
    sheet.sheet({
      title: 'Voice notes',
      render: (close) => (
        <View style={{ gap: 12 }}>
          <T>SKY uses the microphone only while you record a voice note, never in the background. Your phone will ask next.</T>
          <T v="small" muted>If you say no, everything else in SKY keeps working.</T>
          <Button label="Continue" full onPress={() => { close(); setRecording(true); }} />
          <Button label="Not now" variant="ghost" full onPress={close} />
        </View>
      ),
    });
  };

  const attach = (kind: 'photo' | 'camera' | 'voice' | 'file' | 'video') => {
    setTray('none');
    if (kind === 'voice' && real) { startVoice(); return; }
    if (kind === 'photo' && real) { choosePhotoLimit(); return; }
    if (kind === 'camera' && real) { router.push(`/camera/${id}`); return; }
    if (kind === 'file' && real) { chooseFileAccess(); return; }
    if (kind === 'video' && real) { chooseVideoAccess(); return; }
    const info = ({
      photo: { title: 'Send a photo', kind: 'notice', body: 'Photos work in real chats with your connections. Open one from People. This demo chat can’t send anything.', points: ['The system photo picker: no permission, SKY sees only the photo you pick', 'Location, camera and time details (EXIF) removed before sending', 'View once, twice, three or five times, or until it expires, counted by the server', 'Each photo gets its own key; opening one needs a ticket that lasts a minute'] },
      camera: { title: 'SKY Camera', kind: 'notice', body: 'SKY Camera works in real chats with your connections. Camera permission is asked only when you take a photo, with an explanation first. Say no and you can still edit a photo you pick.', points: ['Drop your SKY Self into the photo as a layer: drag, pinch, twist, flip, change mood', 'Text, doodles and stickers', 'Flattened on your phone, stripped of metadata, sent encrypted with optional view limits'] },
      voice: { title: 'Voice notes', kind: 'notice', body: 'Voice notes work in real chats with your connections. Open one from People. This demo chat can’t send anything.', points: ['Microphone permission is asked the first time you tap Voice, never before', 'Encrypted on your phone; the server stores only scrambled bytes until they expire'] },
      video: { title: 'Videos', kind: 'notice', body: 'Videos work in real chats with your connections.', points: ['The system video picker: no permission, SKY sees only the video you pick', 'Location, device and time details removed before sending', 'Watch once, or until the chat timer runs out'] },
      file: { title: 'Files', kind: 'notice', body: 'Files work in real chats with your connections. Open one from People. This demo chat can’t send anything.', points: ['PDFs, text, Office and OpenDocument files up to 15 MB, picked with no storage permission', 'Encrypted on your phone with a key only the chat has', 'Open once, or until the chat timer runs out; take it back with Delete for everyone', 'Anyone you send a file to can keep a copy they open. SKY can’t take that back.'] },
    } satisfies Record<string, PhaseInfo>)[kind];
    sheet.show(info);
  };

  // The menu follows the live message (a reaction lands, it expires and the menu closes).
  const menuMsg = menu ? messages.find((x) => x.id === menu.id) : undefined;
  function runAction(kind: string, m: Message) {
    setMenu(null);
    if (kind === 'reply') { setReplyTo(m); setEditing(null); input.current?.focus(); }
    else if (kind === 'votes') showVotes(m);
    else if (kind === 'edit' && m.kind === 'text') { setEditing(m); setReplyTo(null); setText(m.text); input.current?.focus(); }
    else if (kind === 'delete') { if (real) msgr.sendDelete(id, m.id); else a.deleteMessage(id, m.id); }
  }
  const menuActions = (m: Message): MessageAction[] => [
    { id: 'reply', label: 'Reply', icon: 'reply' },
    ...(m.kind === 'poll' ? [{ id: 'votes', label: 'View votes', icon: 'check' as const }] : []),
    ...(m.from === 'me' && m.kind === 'text' ? [{ id: 'edit', label: 'Edit', icon: 'edit' as const }] : []),
    ...(m.from === 'me' ? [{ id: 'delete', label: real ? 'Delete for everyone' : 'Delete', icon: 'trash' as const, danger: true }] : []),
  ];

  const sendFile = async (once: boolean) => {
    try {
      const f = await pickDocument();
      if (!f) return;
      setPhotoBusy(true);
      await msgr.sendFile(id, f, once);
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      sheet.show({ title: 'File not sent', kind: 'notice', body: m === 'file_too_big' ? 'Files can be up to 15 MB.' : m === 'file_type' ? 'SKY sends PDFs, text, and Office or OpenDocument files. That file isn’t one of them (or isn’t what its name says).' : 'It couldn’t be uploaded. Check your connection and try again.' });
    } finally { setPhotoBusy(false); }
  };

  const chooseFileAccess = () => sheet.sheet({
    title: 'Send a file',
    render: (close) => (
      <View style={{ gap: 10 }}>
        <T v="small" muted>Opens your phone’s file picker: SKY gets only the file you choose, with no storage permission. It’s encrypted on this phone with its own key before upload. PDFs, text, Office and OpenDocument files, up to 15 MB.</T>
        <Row label="Open once" detail="Gone from SKY after they open it one time" onPress={() => { close(); setTimeout(() => sendFile(true), 350); }} />
        <Row label="Until it expires" detail={`Can be opened until the chat timer (${ttlLabel(chat.ttlMs)}) runs out`} onPress={() => { close(); setTimeout(() => sendFile(false), 350); }} />
        <T v="small" muted>You can take it back with “Delete for everyone”. But once they open it, their phone (or another app) may keep a copy SKY can’t remove.</T>
      </View>
    ),
  });

  const sendVideo = async (once: boolean) => {
    try {
      const v = await pickVideo();
      if (!v) return;
      setPhotoBusy(true);
      await msgr.sendVideo(id, v, once);
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      sheet.show({ title: 'Video not sent', kind: 'notice', body: m === 'video_too_big' ? 'Videos can be up to 15 MB. Trim it in your gallery app and try again.' : m === 'video_unsupported' ? 'SKY sends MP4 videos as phone cameras record them (H.264, HEVC, VP9 or AV1). This one is in another format.' : 'It couldn’t be uploaded. Check your connection and try again.' });
    } finally { setPhotoBusy(false); }
  };

  const chooseVideoAccess = () => sheet.sheet({
    title: 'Send a video',
    render: (close) => (
      <View style={{ gap: 10 }}>
        <T v="small" muted>Opens your phone’s video picker: SKY gets only the video you choose, with no storage permission. Location, device and time details are removed, then it’s encrypted on this phone with its own key. Up to 15 MB.</T>
        <Row label="Watch once" detail="Gone from SKY after they play it one time" onPress={() => { close(); setTimeout(() => sendVideo(true), 350); }} />
        <Row label="Until it expires" detail={`Can be played until the chat timer (${ttlLabel(chat.ttlMs)}) runs out`} onPress={() => { close(); setTimeout(() => sendVideo(false), 350); }} />
        <T v="small" muted>You can take it back with “Delete for everyone”. SKY can’t stop someone filming their screen.</T>
      </View>
    ),
  });

  async function playVideo(m: Extract<Message, { kind: 'video' }>) {
    const bytes = await msgr.loadVideo(m);
    setPlaying(videoFile(m.id, bytes));
  }

  function openVideo(m: Extract<Message, { kind: 'video' }>): Promise<void> {
    if (m.from !== 'me' && m.maxViews === 1) {
      return new Promise((resolve) => sheet.sheet({
        title: 'Watch once?',
        render: (close) => (
          <View style={{ gap: 12 }}>
            <T muted>This video can be played one time. After that it’s gone from SKY.</T>
            <Button label="Play now" full onPress={() => { close(); playVideo(m).then(resolve, () => resolve()); }} />
          </View>
        ),
      }));
    }
    return playVideo(m);
  }

  async function showFile(m: Extract<Message, { kind: 'file' }>) {
    const bytes = await msgr.loadFile(m);
    if (isTextMime(m.mime)) {
      sheet.sheet({ title: m.name, render: () => (
        <ScrollView style={{ maxHeight: 460 }}><T selectable={false} style={{ fontFamily: fonts.body, fontSize: 14 }}>{strFromU8(bytes).slice(0, 200_000)}</T></ScrollView>
      ) });
      return;
    }
    await openDocument(bytes, m.name, m.mime);
  }

  function openFile(m: Extract<Message, { kind: 'file' }>): Promise<void> {
    if (m.from !== 'me' && m.maxViews === 1) {
      return new Promise((resolve) => sheet.sheet({
        title: 'Open once?',
        render: (close) => (
          <View style={{ gap: 12 }}>
            <T muted>“{m.name}” can be opened one time. After that it’s gone from SKY.{isTextMime(m.mime) ? '' : ' It opens in your phone’s viewer, which may keep its own copy.'}</T>
            <Button label="Open now" full onPress={() => { close(); showFile(m).then(resolve, () => resolve()); }} />
          </View>
        ),
      }));
    }
    return showFile(m);
  }

  const pickAttachment = (k: (typeof ATTACHMENTS)[number]['id']) => {
    if (k === 'gif') return setTray('gifs');
    if (k === 'poll') { setTray('none'); return openPoll(); }
    if (k === 'vibe') { setTray('none'); return router.push(`/vibe/${id}`); }
    attach(k);
  };

  return (
    <View style={{ flex: 1 }}>
      <StatusBar style={p.dark ? 'light' : 'dark'} />
      {burst ? <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 50 }} pointerEvents="none"><EffectBurst kind={burst.kind} seed={burst.id} onDone={endBurst} /></View> : null}
      <Backdrop p={p} wallpaper={chat.wallpaper} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* header */}
        <View style={{ paddingTop: insets.top + 6, paddingHorizontal: 8, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: p.bg + 'EE', borderBottomWidth: 1, borderColor: p.meta + '22' }}>
          <IconButton name="back" label="Back" color={p.dark ? '#FFFFFF' : '#0B0D17'} onPress={() => (router.canGoBack() ? router.back() : router.replace('/chats'))} />
          {isGroup ? <GroupAvatar avatars={chat.members.map((m) => state.contacts[m]?.avatar).filter((x): x is NonNullable<typeof x> => !!x)} size={40} /> : contact ? <ContactAvatar avatar={contact.avatar} picture={contact.picture} size={40} bg={p.theirs} /> : null}
          <Press onPress={openMenu} style={{ flex: 1 }} scaleTo={0.98} accessibilityLabel={`${title}. Chat options`}>
            <T v="h3" color={p.dark ? '#FFFFFF' : '#0B0D17'} numberOfLines={1}>{title}</T>
            <T v="small" color={p.meta} numberOfLines={1}>{subtitle}</T>
          </Press>
          <Press onPress={openTimer} accessibilityLabel={`Disappearing timer ${ttlLabel(chat.ttlMs)}. Change`}
            hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 34, borderRadius: 10, borderWidth: 1.5, borderColor: p.meta + '66' }}>
            <Icon name="timer" size={15} color={p.accentText} />
            <T v="mono" color={p.dark ? '#FFFFFF' : '#0B0D17'} style={{ fontSize: 12 }}>{ttlLabel(chat.ttlMs)}</T>
          </Press>
          <IconButton name="more" label="Chat options" color={p.dark ? '#FFFFFF' : '#0B0D17'} onPress={openMenu} />
        </View>

        <FlatList
          inverted
          data={reversed}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ paddingVertical: 12 }}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={peerTyping ? <TypingBubble p={p} names={typers} motion={!reduceMotion} /> : undefined}
          ListFooterComponent={
            <View style={{ alignItems: 'center', paddingHorizontal: 30, paddingVertical: 20, gap: 8 }}>
              <View style={{ borderWidth: 1, borderStyle: 'dashed', borderColor: p.meta, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 }}>
                <T v="label" color={p.meta}>{!real ? 'Prototype' : realGroup ? 'MLS · end-to-end' : msgr.e2ee === 'unavailable' ? 'Needs the SKY app' : 'Signal protocol · end-to-end'}</T>
              </View>
              <T v="small" color={p.meta} align="center">{realGroup
                ? 'Messages are encrypted on each member’s phone with MLS (RFC 9420, OpenMLS) before they leave it. SKY’s server can’t read them, or the group’s name. People who leave or are removed can’t read anything sent after; new members can’t read what came before. No read receipts or typing in groups.'
                : !real
                ? 'This is a demo chat. Messages here live only in this phone’s memory and aren’t sent anywhere. Real chats start from People.'
                : msgr.e2ee === 'unavailable'
                  ? 'This preview can’t send or read real messages: end-to-end encryption runs only in the installed SKY app.'
                  : 'Messages are encrypted on your phone with the Signal protocol (post-quantum PQXDH and the Double Ratchet) before they leave it. SKY’s server can’t read them. Check the safety number in chat options to be sure no one is in the middle. On this phone they’re kept in an encrypted database until their timer runs out.'}</T>
              <T v="small" color={p.meta} align="center">Disappearing messages can still be screenshotted or photographed before they go.</T>
            </View>
          }
          ListEmptyComponent={
            <View style={{ paddingHorizontal: 24 }}>
              <EmptyState scene="faded" title="Clean slate." body="Nothing here right now. Whatever you say next starts its own clock."
                colors={{ a: contrast(p.mine, p.bg) >= 2 ? p.mine : p.accentText, b: p.accentText, shadow: p.dark ? '#000000' : '#0B0D17', text: p.onField, muted: p.meta }} />
            </View>
          }
          renderItem={({ item, index }) => {
            const older = reversed[index + 1];
            const firstInRun = !older || older.from !== item.from || item.sentAt - older.sentAt > 5 * MINUTE;
            return <ChatRow m={item} ctx={ctx} firstInRun={firstInRun} quoted={quotedOf(item)} effect={chat.effect} arrivals={arrivals} lifted={menu?.id === item.id} />;
          }}
        />

        {/* composer */}
        <View style={{ paddingBottom: insets.bottom + 8, paddingTop: 8, paddingHorizontal: 10, backgroundColor: p.bg + 'F2', borderTopWidth: 1, borderColor: p.meta + '22', gap: 8 }}>
          {replyTo || editing ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8 }}>
              <View style={{ width: 3, alignSelf: 'stretch', backgroundColor: p.accent, borderRadius: 2 }} />
              <View style={{ flex: 1 }}>
                <T v="label" color={p.accentText}>{editing ? 'Editing' : `Replying to ${replyTo!.from === 'me' ? 'yourself' : nameOf(replyTo!.from)}`}</T>
                <T v="small" color={p.meta} numberOfLines={1}>{(editing ?? replyTo)!.kind === 'text' ? ((editing ?? replyTo) as Extract<Message, { kind: 'text' }>).text : (editing ?? replyTo)!.kind}</T>
              </View>
              <IconButton name="close" label="Cancel" size={34} color={p.meta} onPress={() => { setReplyTo(null); if (editing) setText(''); setEditing(null); }} />
            </View>
          ) : null}

          {tray === 'attach' ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 12, paddingTop: 6, paddingBottom: 4 }}>
              {ATTACHMENTS.filter((x) => (x.id === 'gif' ? real : x.id === 'vibe' ? !isGroup : true)).map((x, i) => {
                const vibe = x.id === 'vibe';
                return (
                  <Animated.View key={x.id} entering={arrive(!reduceMotion, i)} style={{ width: '25%', alignItems: 'center' }}>
                    <Press onPress={() => pickAttachment(x.id)} accessibilityLabel={x.label} scaleTo={0.92} style={{ alignItems: 'center', gap: 6, minWidth: 64 }}>
                      <View style={{ width: 52, height: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: vibe ? p.accent : p.field, transform: [{ rotate: `${[-3, 2, -1.5, 3][i % 4]}deg` }] }}>
                        {x.icon ? <Icon name={x.icon} size={23} color={vibe ? p.onAccent : p.onField} /> : <T v="h3" color={p.onField} style={{ fontSize: 16 }}>GIF</T>}
                      </View>
                      <T v="small" color={p.dark ? '#FFFFFF' : '#0B0D17'} style={{ fontSize: 12 }}>{x.label}</T>
                    </Press>
                  </Animated.View>
                );
              })}
            </View>
          ) : null}

          {tray === 'stickers' ? (
            <StickerTray me={state.me.avatar} ink={p.meta} lib={state.stickerLib}
              duoWith={real && contact?.duo?.mine && contact.duo.theirs ? contact.avatar : undefined}
              onToggleFav={a.toggleFavSticker}
              onSend={(body, ref) => { if (real) msgr.sendBody(id, body); else a.send(id, body as Parameters<typeof a.send>[1]); if (ref) a.usedSticker(ref); setTray('none'); }} />
          ) : null}

          {tray === 'gifs' ? (
            <GifPicker ink={p.dark ? '#FFFFFF' : '#0B0D17'} muted={p.meta} animate={!reduceMotion}
              onPick={(g) => { setTray('none'); setPhotoBusy(true); msgr.sendGif(id, g).catch(() => sheet.show({ title: 'GIF not sent', kind: 'notice', body: 'It couldn’t be fetched or uploaded. Try again.' })).finally(() => setPhotoBusy(false)); }} />
          ) : null}
          {photoBusy ? <T v="small" color={p.meta} style={{ marginLeft: 8 }}>Encrypting and sending…</T> : null}
          {recording ? (
            <Press onPress={() => setListenOnce((x) => !x)} accessibilityRole="switch" accessibilityState={{ checked: listenOnce }} accessibilityLabel="Listen once"
              style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 32, borderRadius: 16, backgroundColor: listenOnce ? p.accent : p.field }}>
              <Icon name="timer" size={15} color={listenOnce ? p.onAccent : p.onField} />
              <T v="mono" color={listenOnce ? p.onAccent : p.onField}>{listenOnce ? 'Listen once · on' : 'Listen once · off'}</T>
            </Press>
          ) : null}
          {closed ? (
            <T v="small" color={p.meta} align="center" style={{ paddingVertical: 10 }}>
              {chat.group!.left ? 'You’re not in this group any more.' : 'Waiting for an admin’s phone to add you to the group’s encryption. You can send once it does.'}
            </T>
          ) : recording ? (
            <VoiceRecorder ink={p.onField} meta={p.quietField} bg={p.field} accent={p.accent}
              onCancel={() => setRecording(false)}
              onDenied={() => { setRecording(false); sheet.show({ title: 'Microphone is off', kind: 'notice', body: 'SKY needs the microphone only to record voice notes. You can allow it in your phone’s settings; everything else works without it.' }); }}
              onDone={(audio, ms, ext) => { setRecording(false); msgr.sendVoice(id, audio, ms, ext, listenOnce).catch(() => sheet.show({ title: 'Voice note not sent', kind: 'notice', body: 'It couldn’t be uploaded. Check your connection and try again.' })); }} />
          ) : (
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 6 }}>
            <IconButton name={tray === 'attach' ? 'close' : 'plus'} label={tray === 'attach' ? 'Close attachments' : 'Attach'} color={p.onField} bg={p.field} onPress={() => setTray(tray === 'attach' ? 'none' : 'attach')} />
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'flex-end', backgroundColor: p.field, borderRadius: 22, paddingLeft: 16, paddingRight: 4, minHeight: 44 }}>
              <TextInput ref={input} value={text} onChangeText={(v) => { setText(v); if (real) msgr.setTyping(id, v.trim().length > 0); }} placeholder={editing ? 'Edit message' : 'Say it before it fades'} placeholderTextColor={p.quietField} selectionColor={p.quietField}
                multiline {...(Platform.OS === 'web' ? { rows: 1 } : null)} maxLength={4000} accessibilityLabel="Message"
                style={{ flex: 1, color: p.onField, fontFamily: cursive ? CURSIVE_INPUT.fontFamily : fonts.body, fontSize: 16 * textScale * (cursive ? CURSIVE_INPUT.scale : 1), paddingVertical: 9, maxHeight: 120 }} />
              <IconButton name="sticker" label={tray === 'stickers' ? 'Close stickers' : 'Stickers'} size={40} color={tray === 'stickers' ? p.onField : p.quietField} onPress={() => setTray(tray === 'stickers' ? 'none' : 'stickers')} />
            </View>
            {text.trim() || editing ? (
              <Press onPress={send} onLongPress={real && !editing ? sendWithEffect : undefined} delayLongPress={400} accessibilityLabel={editing ? 'Save edit' : 'Send'} accessibilityHint={real && !editing ? 'Long press to send with an effect' : undefined} hitSlop={8} scaleTo={0.86}
                style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: p.accent }}>
                <Icon name={editing ? 'check' : 'send'} color={p.onAccent} />
              </Press>
            ) : (
              <IconButton name="mic" label="Record a voice note" color={p.onField} bg={p.field} onPress={() => attach('voice')} />
            )}
          </View>
          )}
        </View>
      </KeyboardAvoidingView>
      {playing ? <VideoViewer uri={playing.uri} onClose={() => setPlaying(null)} /> : null}
      {menu && menuMsg ? (
        <MessageActions p={p} anchorY={menu.y} mine={menuMsg.from === 'me'} mineReaction={reactionOf(menuMsg.reactions, 'me')} motion={!reduceMotion}
          preview={<MessageBubble m={menuMsg} ctx={ctx} firstInRun={false} quoted={quotedOf(menuMsg)} still />}
          actions={menuActions(menuMsg)}
          onAction={(k) => runAction(k, menuMsg)}
          note={real ? 'Copying and forwarding are off in disappearing chats. Edits and deletes reach their phone too, but they may already have seen the original.' : 'Demo chat: nothing here is sent.'}
          onReact={(e) => { react(menuMsg, e); setMenu(null); }}
          onMore={() => { setMenu(null); setTimeout(() => openPicker(menuMsg), 200); }}
          onClose={() => setMenu(null)} />
      ) : null}
    </View>
  );
}

function TimerPicker({ current, onPick }: { current: number; onPick: (ms: number) => void }) {
  const { t } = useTheme();
  const [mins, setMins] = useState('');
  return (
    <View style={{ gap: 14 }}>
      <T v="small" muted>Counts from when each message is sent. Reading it never resets the clock. Applies to new messages.</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {EXPIRY_PRESETS.map((o) => {
          const on = o.ms === current;
          return (
            <Press key={o.ms} onPress={() => onPick(o.ms)} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={o.label}
              style={{ paddingHorizontal: 16, height: 44, justifyContent: 'center', borderRadius: 22, backgroundColor: on ? t.accent : t.surfaceAlt }}>
              <T v="h3" color={on ? t.onAccent : t.text} style={{ fontSize: 16 }}>{o.label}</T>
            </Press>
          );
        })}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Field value={mins} onChangeText={(v) => setMins(v.replace(/[^0-9]/g, ''))} placeholder="Custom, in minutes" keyboardType="number-pad" style={{ flex: 1 }} accessibilityLabel="Custom timer in minutes" />
        <Button label="Set" size="m" variant="ink" disabled={!mins} onPress={() => onPick(clampCustomTtl(Number(mins) * MINUTE))} />
      </View>
      <T v="small" muted>Custom: 5 seconds to {Math.round(CUSTOM_TTL_MAX_MS / 86_400_000)} days.</T>
    </View>
  );
}

function AliasEditor({ initial, username, onSave }: { initial: string; username: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <View style={{ gap: 12 }}>
      <T v="small" muted>Only you see this. @{username} isn’t told and their profile doesn’t change.</T>
      <Field value={v} onChangeText={setV} placeholder={`e.g. chaos, mystery…`} autoFocus maxLength={24} accessibilityLabel="Alias" />
      <Button label={v.trim() ? 'Save alias' : 'Remove alias'} variant="accent" full onPress={() => onSave(v)} />
    </View>
  );
}
