import React, { useMemo } from 'react';
import Svg, { Path, Rect } from 'react-native-svg';
import QRCode from 'qrcode';

/** Renders a real, scannable QR code (byte mode, EC level M) with react-native-svg. */
export function QR({ value, size = 220, color = '#0B0D17', bg = '#C8FF2E' }: { value: string; size?: number; color?: string; bg?: string }) {
  const { d, n } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    let path = '';
    for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) {
      if (qr.modules.get(x, y)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
    }
    return { d: path, n: count + 8 };
  }, [value]);
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${n} ${n}`} accessibilityLabel="Your SKY QR code">
      <Rect width={n} height={n} fill={bg} rx={2} />
      <Path d={d} fill={color} />
    </Svg>
  );
}
