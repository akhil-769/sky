import { encode } from 'jpeg-js';
import { HAIR_COLORS, SKIN_TONES } from '@/features/avatar/config';
import { FACE_REGION, HAIR_REGION, nearest, suggestFromJpeg, suggestFromPixels } from '@/features/avatar/selfieAssist';

const W = 96, H = 128;
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function picture(bg: string, face: string, hair: string) {
  const px = new Uint8Array(W * H * 4);
  const inR = (x: number, y: number, r: readonly number[]) => x >= r[0]! * W && x < r[2]! * W && y >= r[1]! * H && y < r[3]! * H;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = hex(inR(x, y, FACE_REGION) ? face : inR(x, y, HAIR_REGION) ? hair : bg);
    px.set([c[0]!, c[1]!, c[2]!, 255], (y * W + x) * 4);
  }
  return px;
}

describe('selfie assist (colours only, on the phone)', () => {
  it('suggests the matching skin tone and hair colour', () => {
    const s = suggestFromPixels(picture('#4488CC', SKIN_TONES[7]!, HAIR_COLORS[0]!), W, H);
    expect(s).toEqual({ skin: 7, hairColor: 0 });
  });

  it('suggests no hair colour when the hair region looks like skin (shaved head, no hair)', () => {
    expect(suggestFromPixels(picture('#4488CC', SKIN_TONES[3]!, SKIN_TONES[3]!), W, H)).toEqual({ skin: 3, hairColor: null });
  });

  it('still suggests dark hair over dark skin (no systematic miss for darker skin tones)', () => {
    for (const skin of [8, 9, 10, 11]) {
      for (const hair of [0, 1, 2]) {
        expect(suggestFromPixels(picture('#4488CC', SKIN_TONES[skin]!, HAIR_COLORS[hair]!), W, H)).toEqual({ skin, hairColor: hair });
      }
    }
  });

  it('every skin tone is recognised as itself', () => {
    SKIN_TONES.forEach((tone, i) => expect(suggestFromPixels(picture('#4488CC', tone, HAIR_COLORS[0]!), W, H).skin).toBe(i));
  });

  it('suggests nothing from a photo with no usable face colour', () => {
    expect(suggestFromPixels(picture('#000000', '#FFFFFF', '#000000'), W, H)).toEqual({ skin: null, hairColor: null });
    expect(suggestFromPixels(picture('#4488CC', '#00FF00', '#0000FF'), W, H).skin).toBeNull(); // green "skin"
  });

  it('works from a real JPEG', () => {
    const data = picture('#88AA55', SKIN_TONES[10]!, HAIR_COLORS[1]!);
    const jpeg = encode({ data, width: W, height: H }, 90).data;
    const s = suggestFromJpeg(new Uint8Array(jpeg));
    expect(s.skin).not.toBeNull();
    expect(Math.abs(s.skin! - 10)).toBeLessThanOrEqual(1);
    expect(s.hairColor).not.toBeNull();
  });

  it('nearest uses perceptual distance', () => {
    expect(nearest(hex(SKIN_TONES[0]!) as [number, number, number], SKIN_TONES).index).toBe(0);
  });
});
