/**
 * The emoji offered by the reaction picker, grouped, each with a few search words.
 * Plain system emoji (the phone's own font): no image packs, nothing downloaded.
 */
export type EmojiGroup = { id: string; label: string; icon: string; items: [emoji: string, words: string][] };

export const EMOJI_GROUPS: EmojiGroup[] = [
  {
    id: 'smileys', label: 'Smileys', icon: '😀', items: [
      ['😀', 'grin smile happy'], ['😃', 'smile happy'], ['😄', 'laugh smile'], ['😁', 'grin teeth'], ['😆', 'laugh lol'],
      ['😅', 'sweat nervous laugh'], ['🤣', 'rofl laugh floor'], ['😂', 'joy tears laugh lol'], ['🙂', 'slight smile'], ['🙃', 'upside down'],
      ['😉', 'wink'], ['😊', 'blush smile'], ['😇', 'angel innocent'], ['🥰', 'love hearts adore'], ['😍', 'heart eyes love'],
      ['🤩', 'star struck wow'], ['😘', 'kiss'], ['😚', 'kiss closed eyes'], ['😋', 'yum tasty'], ['😛', 'tongue'],
      ['😜', 'wink tongue crazy'], ['🤪', 'zany crazy'], ['😝', 'tongue squint'], ['🤑', 'money rich'], ['🤗', 'hug'],
      ['🤭', 'oops giggle'], ['🤫', 'shh quiet secret'], ['🤔', 'thinking hmm'], ['🤐', 'zip mouth secret'], ['🤨', 'raised eyebrow sus'],
      ['😐', 'neutral meh'], ['😑', 'expressionless'], ['😶', 'no mouth speechless'], ['😏', 'smirk'], ['😒', 'unamused'],
      ['🙄', 'eye roll'], ['😬', 'grimace awkward'], ['😮‍💨', 'exhale relief'], ['🤥', 'lie pinocchio'], ['😌', 'relieved calm'],
      ['😔', 'pensive sad'], ['😪', 'sleepy'], ['🤤', 'drool'], ['😴', 'sleep zzz'], ['😷', 'mask sick'],
      ['🤒', 'fever sick'], ['🤕', 'hurt bandage'], ['🤢', 'nauseous gross'], ['🤮', 'vomit gross'], ['🥵', 'hot'],
      ['🥶', 'cold freezing'], ['🥴', 'woozy drunk'], ['😵', 'dizzy'], ['🤯', 'mind blown'], ['🤠', 'cowboy'],
      ['🥳', 'party celebrate'], ['🥸', 'disguise'], ['😎', 'cool sunglasses'], ['🤓', 'nerd'], ['🧐', 'monocle'],
      ['😕', 'confused'], ['😟', 'worried'], ['🙁', 'frown'], ['😮', 'wow surprised open mouth'], ['😯', 'hushed'],
      ['😲', 'astonished shocked'], ['😳', 'flushed embarrassed'], ['🥺', 'pleading puppy eyes'], ['🥹', 'holding back tears'], ['😦', 'frown open'],
      ['😧', 'anguished'], ['😨', 'fearful scared'], ['😰', 'anxious sweat'], ['😥', 'sad relieved'], ['😢', 'cry sad tear'],
      ['😭', 'sob crying'], ['😱', 'scream fear'], ['😖', 'confounded'], ['😣', 'persevere'], ['😞', 'disappointed'],
      ['😓', 'downcast sweat'], ['😩', 'weary'], ['😫', 'tired'], ['🥱', 'yawn bored'], ['😤', 'triumph huff'],
      ['😡', 'angry mad rage'], ['😠', 'angry'], ['🤬', 'swearing cursing'], ['😈', 'devil smiling'], ['💀', 'skull dead lol'],
      ['☠️', 'skull crossbones'], ['💩', 'poop'], ['🤡', 'clown'], ['👻', 'ghost'], ['👽', 'alien'],
      ['🤖', 'robot'], ['😺', 'cat smile'], ['😹', 'cat joy'], ['😻', 'cat heart eyes'], ['🙈', 'see no evil monkey'],
    ],
  },
  {
    id: 'hearts', label: 'Hearts', icon: '❤️', items: [
      ['❤️', 'red heart love'], ['🩷', 'pink heart'], ['🧡', 'orange heart'], ['💛', 'yellow heart'], ['💚', 'green heart'],
      ['💙', 'blue heart'], ['🩵', 'light blue heart'], ['💜', 'purple heart'], ['🖤', 'black heart'], ['🩶', 'grey heart'],
      ['🤍', 'white heart'], ['🤎', 'brown heart'], ['💔', 'broken heart'], ['❤️‍🔥', 'heart fire'], ['❤️‍🩹', 'mending heart'],
      ['💕', 'two hearts'], ['💞', 'revolving hearts'], ['💓', 'beating heart'], ['💗', 'growing heart'], ['💖', 'sparkling heart'],
      ['💘', 'cupid arrow heart'], ['💝', 'heart gift'], ['💟', 'heart decoration'], ['💋', 'kiss lips'], ['💯', 'hundred perfect'],
      ['💢', 'anger'], ['💥', 'boom collision'], ['💫', 'dizzy star'], ['💦', 'sweat drops'], ['💨', 'dash'],
    ],
  },
  {
    id: 'people', label: 'Gestures', icon: '👍', items: [
      ['👍', 'thumbs up yes like ok'], ['👎', 'thumbs down no dislike'], ['👏', 'clap applause'], ['🙌', 'raised hands yay'], ['🫶', 'heart hands'],
      ['👐', 'open hands'], ['🤲', 'palms up'], ['🤝', 'handshake deal'], ['🙏', 'pray please thanks'], ['✌️', 'peace victory'],
      ['🤞', 'fingers crossed luck'], ['🤟', 'love you'], ['🤘', 'rock on'], ['👌', 'ok perfect'], ['🤌', 'pinched fingers'],
      ['🤏', 'pinch little'], ['👈', 'point left'], ['👉', 'point right'], ['👆', 'point up'], ['👇', 'point down'],
      ['☝️', 'index up'], ['✋', 'raised hand stop'], ['🖐️', 'hand fingers'], ['👋', 'wave hi bye'], ['🤙', 'call me'],
      ['💪', 'muscle strong flex'], ['🫡', 'salute'], ['🫠', 'melting'], ['🫣', 'peek'], ['🤷', 'shrug idk'],
      ['🤦', 'facepalm'], ['🙋', 'raising hand'], ['🙇', 'bow'], ['💃', 'dance'], ['🕺', 'dance man'],
      ['👀', 'eyes look'], ['👁️', 'eye'], ['🧠', 'brain smart'], ['🫀', 'heart organ'], ['👅', 'tongue'],
    ],
  },
  {
    id: 'animals', label: 'Animals', icon: '🐱', items: [
      ['🐶', 'dog puppy'], ['🐱', 'cat kitty'], ['🐭', 'mouse'], ['🐹', 'hamster'], ['🐰', 'bunny rabbit'],
      ['🦊', 'fox'], ['🐻', 'bear'], ['🐼', 'panda'], ['🐨', 'koala'], ['🐯', 'tiger'],
      ['🦁', 'lion'], ['🐮', 'cow'], ['🐷', 'pig'], ['🐸', 'frog'], ['🐵', 'monkey'],
      ['🐔', 'chicken'], ['🐧', 'penguin'], ['🐦', 'bird'], ['🦆', 'duck'], ['🦉', 'owl'],
      ['🦄', 'unicorn'], ['🐝', 'bee'], ['🦋', 'butterfly'], ['🐌', 'snail'], ['🐢', 'turtle'],
      ['🐍', 'snake'], ['🐙', 'octopus'], ['🦈', 'shark'], ['🐬', 'dolphin'], ['🐳', 'whale'],
      ['🌸', 'blossom flower'], ['🌹', 'rose'], ['🌻', 'sunflower'], ['🌷', 'tulip'], ['🌱', 'seedling plant'],
      ['🌵', 'cactus'], ['🍀', 'clover luck'], ['🍁', 'maple leaf'], ['🌙', 'moon night'], ['⭐', 'star'],
      ['🌟', 'glowing star'], ['✨', 'sparkles'], ['⚡', 'lightning zap'], ['🔥', 'fire lit hot'], ['🌈', 'rainbow'],
      ['☀️', 'sun'], ['☁️', 'cloud'], ['❄️', 'snow'], ['🌊', 'wave ocean'], ['💧', 'drop water'],
    ],
  },
  {
    id: 'food', label: 'Food', icon: '🍕', items: [
      ['🍎', 'apple'], ['🍊', 'orange'], ['🍋', 'lemon'], ['🍌', 'banana'], ['🍉', 'watermelon'],
      ['🍇', 'grapes'], ['🍓', 'strawberry'], ['🍒', 'cherries'], ['🍑', 'peach'], ['🥭', 'mango'],
      ['🍍', 'pineapple'], ['🥑', 'avocado'], ['🌶️', 'chili spicy'], ['🌽', 'corn'], ['🥕', 'carrot'],
      ['🍞', 'bread'], ['🧀', 'cheese'], ['🍳', 'egg cooking'], ['🍔', 'burger'], ['🍟', 'fries'],
      ['🍕', 'pizza'], ['🌭', 'hot dog'], ['🌮', 'taco'], ['🌯', 'burrito'], ['🍜', 'noodles ramen'],
      ['🍝', 'pasta spaghetti'], ['🍣', 'sushi'], ['🍛', 'curry'], ['🍚', 'rice'], ['🥟', 'dumpling'],
      ['🍦', 'ice cream'], ['🍩', 'donut'], ['🍪', 'cookie'], ['🎂', 'birthday cake'], ['🍰', 'cake'],
      ['🍫', 'chocolate'], ['🍿', 'popcorn'], ['☕', 'coffee tea'], ['🧋', 'bubble tea boba'], ['🍵', 'tea'],
      ['🥤', 'drink soda'], ['🍺', 'beer'], ['🍻', 'cheers beers'], ['🥂', 'cheers toast'], ['🍷', 'wine'],
    ],
  },
  {
    id: 'activity', label: 'Activities', icon: '⚽', items: [
      ['⚽', 'soccer football'], ['🏀', 'basketball'], ['🏈', 'american football'], ['⚾', 'baseball'], ['🎾', 'tennis'],
      ['🏐', 'volleyball'], ['🏏', 'cricket'], ['🏓', 'ping pong'], ['🏸', 'badminton'], ['🥊', 'boxing'],
      ['🏆', 'trophy win'], ['🥇', 'gold medal first'], ['🥈', 'silver second'], ['🥉', 'bronze third'], ['🏅', 'medal'],
      ['🎮', 'game controller gaming'], ['🕹️', 'joystick'], ['🎲', 'dice'], ['♟️', 'chess'], ['🎯', 'target bullseye'],
      ['🎳', 'bowling'], ['🎸', 'guitar'], ['🎹', 'piano'], ['🥁', 'drum'], ['🎤', 'mic karaoke sing'],
      ['🎧', 'headphones music'], ['🎬', 'movie film'], ['🎨', 'art paint'], ['📸', 'camera photo'], ['🎉', 'party popper tada'],
      ['🎊', 'confetti'], ['🎈', 'balloon'], ['🎁', 'gift present'], ['🎄', 'christmas tree'], ['🎃', 'pumpkin halloween'],
      ['🪅', 'pinata'], ['🪩', 'disco ball'], ['🧩', 'puzzle'], ['🧸', 'teddy bear'], ['🛹', 'skateboard'],
    ],
  },
  {
    id: 'travel', label: 'Travel', icon: '✈️', items: [
      ['🚗', 'car'], ['🚕', 'taxi'], ['🚌', 'bus'], ['🚓', 'police car'], ['🚑', 'ambulance'],
      ['🏎️', 'race car'], ['🏍️', 'motorbike'], ['🚲', 'bicycle'], ['🛴', 'scooter'], ['🚂', 'train'],
      ['✈️', 'plane flight travel'], ['🚀', 'rocket launch'], ['🛸', 'ufo'], ['🚁', 'helicopter'], ['⛵', 'sailboat'],
      ['🗺️', 'map'], ['🧭', 'compass'], ['🏔️', 'mountain snow'], ['🏖️', 'beach'], ['🏝️', 'island'],
      ['🏠', 'house home'], ['🏙️', 'city'], ['🌃', 'night city'], ['🌆', 'sunset city'], ['🎡', 'ferris wheel'],
      ['🎢', 'roller coaster'], ['⛺', 'camping tent'], ['🗽', 'statue'], ['🕌', 'mosque'], ['🛕', 'temple'],
    ],
  },
  {
    id: 'objects', label: 'Objects', icon: '💡', items: [
      ['📱', 'phone mobile'], ['💻', 'laptop computer'], ['⌚', 'watch'], ['📷', 'camera'], ['💡', 'idea bulb'],
      ['🔦', 'flashlight'], ['📚', 'books study'], ['📖', 'book read'], ['✏️', 'pencil'], ['📝', 'memo note'],
      ['📌', 'pin'], ['📎', 'paperclip'], ['✂️', 'scissors'], ['🔒', 'lock secure'], ['🔑', 'key'],
      ['🔨', 'hammer'], ['🛠️', 'tools'], ['💊', 'pill'], ['🩹', 'bandage'], ['💸', 'money flying'],
      ['💰', 'money bag'], ['💎', 'gem diamond'], ['🎓', 'graduation'], ['👑', 'crown king queen'], ['💍', 'ring'],
      ['🕶️', 'sunglasses'], ['👟', 'sneaker'], ['👗', 'dress'], ['🛍️', 'shopping'], ['⏰', 'alarm clock'],
      ['⏳', 'hourglass wait'], ['📅', 'calendar'], ['🔔', 'bell'], ['📢', 'loudspeaker'], ['💬', 'speech bubble'],
      ['💭', 'thought bubble'], ['🗯️', 'anger bubble'], ['💤', 'zzz sleep'], ['🧿', 'nazar evil eye'], ['🪄', 'magic wand'],
    ],
  },
  {
    id: 'symbols', label: 'Symbols', icon: '✅', items: [
      ['✅', 'check yes done'], ['❌', 'cross no wrong'], ['❓', 'question'], ['❗', 'exclamation'], ['‼️', 'double exclamation'],
      ['⁉️', 'interrobang'], ['⚠️', 'warning'], ['🚫', 'prohibited no'], ['⛔', 'no entry'], ['🆗', 'ok button'],
      ['🆒', 'cool button'], ['🆕', 'new'], ['🆘', 'sos help'], ['🔝', 'top'], ['🔜', 'soon'],
      ['♻️', 'recycle'], ['☮️', 'peace'], ['☯️', 'yin yang'], ['♾️', 'infinity forever'], ['🔴', 'red circle'],
      ['🟠', 'orange circle'], ['🟡', 'yellow circle'], ['🟢', 'green circle'], ['🔵', 'blue circle'], ['🟣', 'purple circle'],
      ['⚫', 'black circle'], ['⚪', 'white circle'], ['🔶', 'orange diamond'], ['🔷', 'blue diamond'], ['💠', 'diamond dot'],
      ['➕', 'plus'], ['➖', 'minus'], ['✖️', 'multiply'], ['➗', 'divide'], ['🔁', 'repeat'],
      ['1️⃣', 'one'], ['2️⃣', 'two'], ['3️⃣', 'three'], ['🔟', 'ten'], ['#️⃣', 'hash'],
    ],
  },
  {
    id: 'flags', label: 'Flags', icon: '🏳️', items: [
      ['🏳️', 'white flag'], ['🏴', 'black flag'], ['🏁', 'checkered finish'], ['🚩', 'red flag'], ['🏳️‍🌈', 'rainbow pride'],
      ['🏳️‍⚧️', 'transgender'], ['🇮🇳', 'india'], ['🇺🇸', 'usa united states'], ['🇬🇧', 'uk britain'], ['🇪🇺', 'eu europe'],
      ['🇩🇪', 'germany'], ['🇫🇷', 'france'], ['🇪🇸', 'spain'], ['🇮🇹', 'italy'], ['🇧🇷', 'brazil'],
      ['🇯🇵', 'japan'], ['🇰🇷', 'korea'], ['🇨🇦', 'canada'], ['🇦🇺', 'australia'], ['🇲🇽', 'mexico'],
      ['🇳🇬', 'nigeria'], ['🇿🇦', 'south africa'], ['🇦🇪', 'uae emirates'], ['🇸🇦', 'saudi arabia'], ['🇵🇰', 'pakistan'],
      ['🇧🇩', 'bangladesh'], ['🇮🇩', 'indonesia'], ['🇵🇭', 'philippines'], ['🇹🇷', 'turkey'], ['🇺🇦', 'ukraine'],
    ],
  },
];

/** Every emoji whose search words start with one of the words typed. */
export function searchEmoji(q: string): string[] {
  const terms = q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const out: string[] = [];
  for (const g of EMOJI_GROUPS) {
    for (const [e, words] of g.items) {
      const ws = words.split(' ');
      if (terms.every((t) => ws.some((w) => w.startsWith(t))) && !out.includes(e)) out.push(e);
    }
  }
  return out;
}
